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
  type AttemptClaim,
  type TotpCredentialRecord,
} from "./mfaService";

export {
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  checkLockoutBeforeCode,
  claimAttempt,
  resetFailures,
};

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const TOTP_CODE_PATTERN = /^\d{6}$/;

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

async function lockAccount(
  userId: string,
  windowStartedAt: Date,
  now: Date,
): Promise<VerifyChallengeResult> {
  const lockoutUntil = new Date(windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
  await prisma.totpCredential.updateMany({
    where: { userId },
    data: { lockoutUntil },
  });
  const seconds = retryAfterSeconds(lockoutUntil, now);
  logger.warn("[mfa] login challenge locked", { userId, retryAfterSeconds: seconds });
  return { ok: false, code: "mfa_locked", retryAfterSeconds: seconds };
}

async function finishSuccess(
  challenge: TotpChallengeRecord,
  now: Date,
): Promise<VerifyChallengeResult> {
  await resetFailures(challenge.userId);
  const consumed = await prisma.totpChallenge.updateMany({
    where: { idHash: challenge.idHash, consumedAt: null },
    data: { consumedAt: now },
  });
  if (consumed.count !== 1) {
    return { ok: false, code: "challenge_used" };
  }
  return { ok: true, userId: challenge.userId };
}

async function failAttempt(
  challenge: TotpChallengeRecord,
  attempt: AttemptClaim,
  failureCode: "invalid_code" | "invalid_recovery",
  now: Date,
): Promise<VerifyChallengeResult> {
  await prisma.totpChallenge
    .updateMany({
      where: { idHash: challenge.idHash },
      data: { attempts: { increment: 1 } },
    })
    .catch(() => undefined);

  if (attempt.attemptNumber >= LOCKOUT_MAX_ATTEMPTS) {
    return lockAccount(challenge.userId, attempt.windowStartedAt, now);
  }
  return { ok: false, code: failureCode };
}

/**
 * D-09/D-12/D-13/D-14: verify a login challenge. Exact order:
 * challenge lookup → consumed/expired → credential load → lockout BEFORE code
 * parsing → atomic attempt claim → code validation → atomic consume.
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

    const locked = await checkLockoutBeforeCode(challenge.userId, now);
    if (locked) {
      return { ok: false, code: "mfa_locked", retryAfterSeconds: locked.retryAfterSeconds };
    }

    const attempt = await claimAttempt(challenge.userId, now);
    if (attempt.attemptNumber > LOCKOUT_MAX_ATTEMPTS) {
      return lockAccount(challenge.userId, attempt.windowStartedAt, now);
    }

    const trimmedCode = input.code.trim();
    if (TOTP_CODE_PATTERN.test(trimmedCode)) {
      const totp = await validateTotpCodeForUser(challenge.userId, trimmedCode, now);
      if (!totp.ok) {
        return failAttempt(challenge, attempt, "invalid_code", now);
      }
      return finishSuccess(challenge, now);
    }

    const recovery = await consumeRecoveryCode(challenge.userId, trimmedCode, now);
    if (!recovery.ok) {
      return failAttempt(challenge, attempt, "invalid_recovery", now);
    }
    return finishSuccess(challenge, now);
  } catch (err: unknown) {
    logger.warn("[mfa] challenge verification unavailable", {
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, code: "mfa_unavailable" };
  }
}
