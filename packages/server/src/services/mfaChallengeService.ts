// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-01, SEC-02; D-05/D-07/D-08/D-09/D-12/D-13/D-14) — core
 * login TOTP challenge orchestration.
 *
 * - Challenge id: 32 random bytes hex, returned ONCE; only sha256(idHash) is
 *   persisted. TTL 5 minutes; single use enforced by an atomic updateMany on
 *   `consumedAt: null`.
 * - Lockout is shared with re-authentication (re-exported primitives from
 *   mfaService.ts) and checked BEFORE any code parsing.
 * - TOTP validation reuses `validateTotpCodeForUser` (conditional replay guard
 *   on `lastTotpCounter`) and recovery consumption reuses `consumeRecoveryCode`
 *   (conditional `usedAt: null` update).
 * - Plaintext challenge ids, codes and secrets never reach logs.
 */

import crypto from "node:crypto";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { sha256 } from "./resetTokenService";
import {
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  checkLockoutBeforeCode,
  claimAttempt,
  resetFailures,
  validateTotpCodeForUser,
  consumeRecoveryCode,
  verifyReauth,
  type TotpCredentialRecord,
} from "./mfaService";

export {
  /** @public — lockout primitive re-export pinned by mfaChallenge tests. */
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  checkLockoutBeforeCode,
  claimAttempt,
  resetFailures,
};

/** @public — shared re-auth primitive re-export pinned by mfaChallenge tests. */
export { verifyReauth };

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const TOTP_CODE_PATTERN = /^\d{6}$/;

/** @public — challenge row shape pinned by mfaChallenge tests. */
export interface TotpChallengeRecord {
  id?: string;
  userId: string;
  idHash: string;
  expiresAt: Date;
  attempts: number;
  consumedAt: Date | null;
  createdAt?: Date;
}

export type CreateChallengeResult =
  | { ok: true; challengeId: string; expiresAt: string }
  | { ok: false; code: "invalid_code" }
  | { ok: false; code: "mfa_locked"; retryAfterSeconds: number };

/** @public — refusal code union pinned by mfaChallenge/mfaRoutes tests. */
export type VerifyChallengeFailureCode =
  | "invalid_challenge"
  | "challenge_used"
  | "challenge_expired"
  | "invalid_code"
  | "invalid_recovery"
  | "mfa_unavailable";

export type VerifyChallengeResult =
  | { ok: true; userId: string }
  | { ok: false; code: VerifyChallengeFailureCode }
  | { ok: false; code: "mfa_locked"; retryAfterSeconds: number };

function retryAfterSeconds(until: Date, now: Date): number {
  return Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
}

/**
 * Best-effort removal of expired challenge rows. Never throws and never logs
 * challenge ids or codes — a cleanup failure must not affect login.
 */
export async function cleanupExpiredChallenges(now: Date = new Date()): Promise<void> {
  try {
    await prisma.totpChallenge.deleteMany({ where: { expiresAt: { lte: now } } });
  } catch (err: unknown) {
    logger.warn("[mfa] expired challenge cleanup failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * D-08/D-13: mint a single-use challenge for an enrolled user. A locked
 * account gets `mfa_locked` (with retryAfterSeconds) and NO challenge row.
 */
export async function createChallenge(
  userId: string,
  now: Date = new Date(),
): Promise<CreateChallengeResult> {
  const credential = (await prisma.totpCredential.findUnique({
    where: { userId },
  })) as TotpCredentialRecord | null | undefined;
  if (!credential || credential.enabledAt == null) {
    return { ok: false, code: "invalid_code" };
  }

  const locked = await checkLockoutBeforeCode(userId, now);
  if (locked) {
    return { ok: false, code: "mfa_locked", retryAfterSeconds: locked.retryAfterSeconds };
  }

  const challengeId = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
  await prisma.totpChallenge.create({
    data: { userId, idHash: sha256(challengeId), expiresAt },
  });

  // Fire-and-forget: never awaits the cleanup.
  void cleanupExpiredChallenges(now);

  return { ok: true, challengeId, expiresAt: expiresAt.toISOString() };
}

async function lockAccountResult(
  userId: string,
  windowStartedAt: Date,
  now: Date,
): Promise<VerifyCodeResult> {
  const lockoutUntil = new Date(windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
  await prisma.totpCredential.updateMany({
    where: { userId },
    data: { lockoutUntil },
  });
  const seconds = retryAfterSeconds(lockoutUntil, now);
  logger.warn("[mfa] login challenge locked", { userId, retryAfterSeconds: seconds });
  return { ok: false, code: "mfa_locked", retryAfterSeconds: seconds };
}

/** @public — verify result union pinned by mfaChallenge tests. */
export type VerifyCodeResult =
  | { ok: true }
  | { ok: false; code: "invalid_code" | "invalid_recovery" }
  | { ok: false; code: "mfa_locked"; retryAfterSeconds: number };

/**
 * D-09/D-12/D-13/D-14: shared code-verification orchestration used by login
 * challenge verification and re-authentication. Exact order: lockout BEFORE
 * code parsing → atomic attempt claim → TOTP (6 digits) or recovery code →
 * reset counters on success, persist the 5th-failure lockout otherwise.
 *
 * @public — shared lockout primitive pinned by mfaChallenge/mfaRoutes tests.
 */
export async function verifyCodeWithLockout(
  userId: string,
  code: string,
  now: Date = new Date(),
): Promise<VerifyCodeResult> {
  const locked = await checkLockoutBeforeCode(userId, now);
  if (locked) {
    return { ok: false, code: "mfa_locked", retryAfterSeconds: locked.retryAfterSeconds };
  }

  const attempt = await claimAttempt(userId, now);
  if (attempt.attemptNumber > LOCKOUT_MAX_ATTEMPTS) {
    return lockAccountResult(userId, attempt.windowStartedAt, now);
  }

  const trimmedCode = code.trim();
  let failure: "invalid_code" | "invalid_recovery" | null = null;
  if (TOTP_CODE_PATTERN.test(trimmedCode)) {
    const totp = await validateTotpCodeForUser(userId, trimmedCode, now);
    if (!totp.ok) failure = "invalid_code";
  } else {
    const recovery = await consumeRecoveryCode(userId, trimmedCode, now);
    if (!recovery.ok) failure = "invalid_recovery";
  }

  if (failure === null) {
    await resetFailures(userId);
    return { ok: true };
  }

  if (attempt.attemptNumber >= LOCKOUT_MAX_ATTEMPTS) {
    return lockAccountResult(userId, attempt.windowStartedAt, now);
  }
  return { ok: false, code: failure };
}

async function finishSuccess(
  challenge: TotpChallengeRecord,
  now: Date,
): Promise<VerifyChallengeResult> {
  const consumed = await prisma.totpChallenge.updateMany({
    where: { idHash: challenge.idHash, consumedAt: null },
    data: { consumedAt: now },
  });
  if (consumed.count !== 1) {
    return { ok: false, code: "challenge_used" };
  }
  return { ok: true, userId: challenge.userId };
}

/**
 * D-09/D-12/D-13/D-14: verify a login challenge. Exact order:
 * challenge lookup → consumed/expired → credential load → shared
 * verifyCodeWithLockout (lockout BEFORE code parsing → attempt claim → code
 * validation) → atomic consume.
 */
export async function verifyChallenge(
  input: { challengeId: string; code: string },
  now: Date = new Date(),
): Promise<VerifyChallengeResult> {
  try {
    const idHash = sha256(input.challengeId);
    const challenge = (await prisma.totpChallenge.findUnique({
      where: { idHash },
    })) as TotpChallengeRecord | null | undefined;
    if (!challenge) {
      return { ok: false, code: "invalid_challenge" };
    }
    if (challenge.consumedAt !== null && challenge.consumedAt !== undefined) {
      return { ok: false, code: "challenge_used" };
    }
    if (challenge.expiresAt.getTime() <= now.getTime()) {
      return { ok: false, code: "challenge_expired" };
    }

    const credential = (await prisma.totpCredential.findUnique({
      where: { userId: challenge.userId },
    })) as TotpCredentialRecord | null | undefined;
    if (!credential || credential.enabledAt == null) {
      return { ok: false, code: "invalid_code" };
    }

    const verified = await verifyCodeWithLockout(challenge.userId, input.code, now);
    if (!verified.ok) {
      if (verified.code === "invalid_code" || verified.code === "invalid_recovery") {
        await prisma.totpChallenge
          .updateMany({
            where: { idHash: challenge.idHash },
            data: { attempts: { increment: 1 } },
          })
          .catch(() => undefined);
      }
      return verified;
    }
    return finishSuccess(challenge, now);
  } catch (err: unknown) {
    logger.warn("[mfa] challenge verification unavailable", {
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, code: "mfa_unavailable" };
  }
}
