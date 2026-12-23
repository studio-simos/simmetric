// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-01, D-01..D-03/D-10..D-13/D-21) — core-owned TOTP MFA service.
 *
 * Owns the TOTP parameters, secret/URI generation, the encrypted enrollment
 * state machine (pending → active), recovery-code mechanics and the shared
 * lockout/re-authentication primitives. Plaintext secrets, otpauth URIs,
 * recovery codes, passwords and TOTP codes never reach logs or persistence.
 */

import crypto from "node:crypto";
import * as OTPAuth from "otpauth";
import bcrypt from "bcryptjs";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { encrypt, decrypt } from "./encryptionService";
import { sha256 } from "./resetTokenService";

// ===== D-11: fixed RFC 6238 parameters =====

export const TOTP_ISSUER = "Simmetric Chat";
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_DIGITS = 6;
export const TOTP_ALGORITHM = "SHA1";
export const TOTP_SECRET_BYTES = 20;
export const TOTP_WINDOW = 1;
export const ENROLLMENT_TTL_MS = 5 * 60 * 1000;
export const RECOVERY_CODE_COUNT = 10;
export const LOCKOUT_MAX_ATTEMPTS = 5;
export const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;

// ===== D-12: recovery-code alphabet/format =====

const RECOVERY_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const RECOVERY_CODE_LENGTH = 10;
const RECOVERY_CODE_HYPHEN_AT = 5;
const RECOVERY_CODE_PATTERN = /^\d{6}$/;

/** Narrow structural view of a TotpCredential row (Prisma-compatible). */
export interface TotpCredentialRecord {
  id?: string;
  userId: string;
  secretEncrypted: string | null;
  pendingSecretEncrypted: string | null;
  setupExpiresAt: Date | null;
  enabledAt: Date | null;
  lastTotpCounter: number | null;
  failedAttempts: number;
  windowStartedAt: Date | null;
  lockoutUntil: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export function buildTotp(secretBase32: string, label: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: TOTP_ISSUER,
    label,
    algorithm: TOTP_ALGORITHM,
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

export function generateTotpSecret(): OTPAuth.Secret {
  return new OTPAuth.Secret({ size: TOTP_SECRET_BYTES });
}

/**
 * Generate exactly 10 unique Base32 recovery codes formatted XXXXX-XXXXX.
 * One random byte per character (256 % 32 === 0 → uniform) and a Set for
 * uniqueness; the loop guarantees the exact count.
 */
export function generateRecoveryCodes(): string[] {
  const codes = new Set<string>();
  while (codes.size < RECOVERY_CODE_COUNT) {
    const bytes = crypto.randomBytes(RECOVERY_CODE_LENGTH);
    let raw = "";
    for (let i = 0; i < RECOVERY_CODE_LENGTH; i++) {
      const index = bytes[i]! % RECOVERY_CODE_ALPHABET.length;
      raw += RECOVERY_CODE_ALPHABET.charAt(index);
    }
    const code = `${raw.slice(0, RECOVERY_CODE_HYPHEN_AT)}-${raw.slice(RECOVERY_CODE_HYPHEN_AT)}`;
    codes.add(code);
  }
  return Array.from(codes);
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashRecoveryCode(raw: string): string {
  return sha256(normalizeRecoveryCode(raw));
}

// ===== helpers =====

function retryAfterSeconds(until: Date, now: Date): number {
  return Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000));
}

async function resolveTotpLabel(userId: string): Promise<string> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true },
  });
  return user?.username || userId;
}

// ===== status =====

export interface MfaStatus {
  enabled: boolean;
  enabledAt: string | null;
  pendingEnrollment: boolean;
  recoveryCodesRemaining: number;
  lockedUntil: string | null;
}

export async function getMfaStatus(userId: string): Promise<MfaStatus> {
  const row = (await prisma.totpCredential.findUnique({ where: { userId } })) as
    | TotpCredentialRecord
    | null
    | undefined;
  const count = await prisma.totpRecoveryCode.count({ where: { userId, usedAt: null } });
  return {
    enabled: row !== null && row !== undefined && row.enabledAt != null,
    enabledAt: row?.enabledAt ? row.enabledAt.toISOString() : null,
    pendingEnrollment: Boolean(row?.pendingSecretEncrypted) && row?.enabledAt == null,
    recoveryCodesRemaining: typeof count === "number" ? count : 0,
    lockedUntil: row?.lockoutUntil ? row.lockoutUntil.toISOString() : null,
  };
}

// ===== enrollment =====

export interface EnrollmentStartResult {
  otpauthUri: string;
  manualKey: string;
  expiresAt: string;
}

export async function startEnrollment(
  userId: string,
  label: string,
  now: Date = new Date(),
): Promise<EnrollmentStartResult> {
  const secret = generateTotpSecret();
  const expiresAt = new Date(now.getTime() + ENROLLMENT_TTL_MS);
  const encryptedPending = encrypt(secret.base32);
  await prisma.totpCredential.upsert({
    where: { userId },
    create: {
      userId,
      pendingSecretEncrypted: encryptedPending,
      setupExpiresAt: expiresAt,
    },
    update: {
      pendingSecretEncrypted: encryptedPending,
      setupExpiresAt: expiresAt,
    },
  });
  return {
    otpauthUri: buildTotp(secret.base32, label).toString(),
    manualKey: secret.base32,
    expiresAt: expiresAt.toISOString(),
  };
}

export type ConfirmEnrollmentResult =
  | { ok: true; recoveryCodes: string[] }
  | { ok: false; code: "setup_expired" | "invalid_code" }
  | { ok: false; code: "mfa_locked"; retryAfterSeconds: number };

export async function confirmEnrollment(
  userId: string,
  code: string,
  now: Date = new Date(),
): Promise<ConfirmEnrollmentResult> {
  const row = (await prisma.totpCredential.findUnique({ where: { userId } })) as
    | TotpCredentialRecord
    | null
    | undefined;
  if (!row || !row.pendingSecretEncrypted || !row.setupExpiresAt) {
    return { ok: false, code: "setup_expired" };
  }
  if (row.setupExpiresAt.getTime() <= now.getTime()) {
    return { ok: false, code: "setup_expired" };
  }

  // D-13: lockout is checked BEFORE any code validation (shared counters).
  const locked = await checkLockoutBeforeCode(userId, now);
  if (locked) {
    return { ok: false, code: "mfa_locked", retryAfterSeconds: locked.retryAfterSeconds };
  }
  const attempt = await claimAttempt(userId, now);
  if (attempt.attemptNumber > LOCKOUT_MAX_ATTEMPTS) {
    const lockoutUntil = new Date(attempt.windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
    await prisma.totpCredential.updateMany({ where: { userId }, data: { lockoutUntil } });
    return { ok: false, code: "mfa_locked", retryAfterSeconds: retryAfterSeconds(lockoutUntil, now) };
  }

  const secretBase32 = decrypt(row.pendingSecretEncrypted);
  const delta = buildTotp(secretBase32, userId).validate({
    token: code,
    timestamp: now.getTime(),
    window: TOTP_WINDOW,
  });
  if (delta === null) {
    if (attempt.attemptNumber >= LOCKOUT_MAX_ATTEMPTS) {
      const lockoutUntil = new Date(attempt.windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
      await prisma.totpCredential.updateMany({ where: { userId }, data: { lockoutUntil } });
      return { ok: false, code: "mfa_locked", retryAfterSeconds: retryAfterSeconds(lockoutUntil, now) };
    }
    return { ok: false, code: "invalid_code" };
  }
  const counter = Math.floor(now.getTime() / 1000 / TOTP_PERIOD_SECONDS) + delta;

  const recoveryCodes = generateRecoveryCodes();
  const codeRows = recoveryCodes.map((recoveryCode) => ({
    userId,
    codeHash: hashRecoveryCode(recoveryCode),
  }));
  const secretEncrypted = encrypt(secretBase32);

  // Conditional promotion: only the first concurrent confirm that still sees
  // this pending candidate promotes and replaces the recovery codes.
  const promoted = await prisma.$transaction(async (tx) => {
    const update = await tx.totpCredential.updateMany({
      where: { userId, pendingSecretEncrypted: row.pendingSecretEncrypted },
      data: {
        secretEncrypted,
        pendingSecretEncrypted: null,
        setupExpiresAt: null,
        enabledAt: now,
        lastTotpCounter: counter,
        failedAttempts: 0,
        windowStartedAt: null,
        lockoutUntil: null,
      },
    });
    if (update.count !== 1) return false;
    await tx.totpRecoveryCode.deleteMany({ where: { userId } });
    await tx.totpRecoveryCode.createMany({ data: codeRows });
    return true;
  });
  if (!promoted) {
    return { ok: false, code: "setup_expired" };
  }

  return { ok: true, recoveryCodes };
}

// ===== shared lockout + re-auth primitives =====

export async function verifyPassword(userId: string, password: string): Promise<boolean> {
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (!user?.passwordHash) return false;
    return await bcrypt.compare(password, user.passwordHash);
  } catch {
    return false;
  }
}

export interface LockoutBlocked {
  blocked: true;
  retryAfterSeconds: number;
}

/**
 * D-13: lockout check runs BEFORE any password/code validation.
 * Returns null when absent or unlocked (including an expired 15-min window).
 */
export async function checkLockoutBeforeCode(
  userId: string,
  now: Date = new Date(),
): Promise<LockoutBlocked | null> {
  const row = (await prisma.totpCredential.findUnique({ where: { userId } })) as
    | TotpCredentialRecord
    | null
    | undefined;
  if (!row) return null;
  if (row.lockoutUntil && row.lockoutUntil.getTime() > now.getTime()) {
    return { blocked: true, retryAfterSeconds: retryAfterSeconds(row.lockoutUntil, now) };
  }
  if (
    row.failedAttempts >= LOCKOUT_MAX_ATTEMPTS &&
    row.windowStartedAt &&
    row.windowStartedAt.getTime() + LOCKOUT_WINDOW_MS > now.getTime()
  ) {
    const lockoutUntil = new Date(row.windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
    await prisma.totpCredential.update({
      where: { userId },
      data: { lockoutUntil },
    });
    return { blocked: true, retryAfterSeconds: retryAfterSeconds(lockoutUntil, now) };
  }
  return null;
}

export interface AttemptClaim {
  attemptNumber: number;
  windowStartedAt: Date;
}

/**
 * Atomically claim one failed attempt on the shared per-account counters.
 * Creates an inert TotpCredential row on first use so password failures are
 * countable before any enrollment exists. CAS via updateMany; re-reads on a
 * concurrent update.
 */
export async function claimAttempt(
  userId: string,
  now: Date = new Date(),
): Promise<AttemptClaim> {
  const windowCutoff = new Date(now.getTime() - LOCKOUT_WINDOW_MS);
  const maxTries = 5;

  for (let attempt = 0; attempt < maxTries; attempt++) {
    const row = (await prisma.totpCredential.findUnique({ where: { userId } })) as
      | TotpCredentialRecord
      | null
      | undefined;
    if (!row) {
      try {
        await prisma.totpCredential.create({
          data: { userId, failedAttempts: 1, windowStartedAt: now },
        });
        return { attemptNumber: 1, windowStartedAt: now };
      } catch {
        // Concurrent creation — re-read and retry the CAS path.
        continue;
      }
    }

    const observedWindowStart = row.windowStartedAt;
    const windowExpired =
      !observedWindowStart || observedWindowStart.getTime() <= windowCutoff.getTime();
    if (windowExpired) {
      const result = await prisma.totpCredential.updateMany({
        where: {
          userId,
          failedAttempts: row.failedAttempts,
          OR: [{ windowStartedAt: null }, { windowStartedAt: { lte: windowCutoff } }],
        },
        data: { failedAttempts: 1, windowStartedAt: now },
      });
      if (result.count === 1) {
        return { attemptNumber: 1, windowStartedAt: now };
      }
      continue;
    }

    const nextAttempt = (row.failedAttempts ?? 0) + 1;
    const result = await prisma.totpCredential.updateMany({
      where: {
        userId,
        failedAttempts: row.failedAttempts,
        windowStartedAt: { gt: windowCutoff },
      },
      data: { failedAttempts: nextAttempt },
    });
    if (result.count === 1) {
      return { attemptNumber: nextAttempt, windowStartedAt: observedWindowStart };
    }
  }

  // Contention exhausted the CAS retries — surface the latest observed state.
  const latest = (await prisma.totpCredential.findUnique({ where: { userId } })) as
    | TotpCredentialRecord
    | null
    | undefined;
  return {
    attemptNumber: (latest?.failedAttempts ?? 0) + 1,
    windowStartedAt: latest?.windowStartedAt ?? now,
  };
}

export async function resetFailures(userId: string): Promise<void> {
  await prisma.totpCredential.updateMany({
    where: { userId },
    data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
  });
}

export type ValidateTotpResult =
  | { ok: true; counter: number }
  | { ok: false; code: "invalid_code" };

/**
 * Validate a TOTP code against the ACTIVE credential (`enabledAt` is the sole
 * activation marker) and atomically advance the replay guard.
 */
export async function validateTotpCodeForUser(
  userId: string,
  code: string,
  now: Date = new Date(),
): Promise<ValidateTotpResult> {
  const row = (await prisma.totpCredential.findUnique({ where: { userId } })) as
    | TotpCredentialRecord
    | null
    | undefined;
  if (!row || row.enabledAt == null || !row.secretEncrypted) {
    return { ok: false, code: "invalid_code" };
  }

  const secretBase32 = decrypt(row.secretEncrypted);
  const label = await resolveTotpLabel(userId);
  const delta = buildTotp(secretBase32, label).validate({
    token: code,
    timestamp: now.getTime(),
    window: TOTP_WINDOW,
  });
  if (delta === null) {
    return { ok: false, code: "invalid_code" };
  }
  const counter = Math.floor(now.getTime() / 1000 / TOTP_PERIOD_SECONDS) + delta;

  const replay = await prisma.totpCredential.updateMany({
    where: {
      userId,
      OR: [{ lastTotpCounter: null }, { lastTotpCounter: { lt: counter } }],
    },
    data: { lastTotpCounter: counter },
  });
  if (replay.count === 0) {
    return { ok: false, code: "invalid_code" };
  }
  return { ok: true, counter };
}

export type ConsumeRecoveryResult =
  | { ok: true }
  | { ok: false; code: "invalid_recovery" };

export async function consumeRecoveryCode(
  userId: string,
  code: string,
  now: Date = new Date(),
): Promise<ConsumeRecoveryResult> {
  const result = await prisma.totpRecoveryCode.updateMany({
    where: { userId, codeHash: hashRecoveryCode(code), usedAt: null },
    data: { usedAt: now },
  });
  if (result.count === 1) return { ok: true };
  return { ok: false, code: "invalid_recovery" };
}

export type ReauthResult =
  | { ok: true }
  | { ok: false; code: "mfa_locked"; retryAfterSeconds: number }
  | { ok: false; code: "invalid_password" }
  | { ok: false; code: "invalid_code" }
  | { ok: false; code: "invalid_recovery" };

export interface VerifyReauthOptions {
  requireEnabled?: boolean;
}

/**
 * D-21/D-13 re-authentication: password always; when the account is enrolled
 * (`enabledAt` set) a current 6-digit TOTP code or an unused recovery code is
 * required as well. The shared lockout check runs BEFORE any validation and
 * every failure claims an attempt; the threshold persists the lockout.
 */
export async function verifyReauth(
  userId: string,
  password: string,
  code: string | undefined,
  now: Date = new Date(),
  opts: VerifyReauthOptions = {},
): Promise<ReauthResult> {
  const locked = await checkLockoutBeforeCode(userId, now);
  if (locked) {
    return { ok: false, code: "mfa_locked", retryAfterSeconds: locked.retryAfterSeconds };
  }

  const attempt = await claimAttempt(userId, now);

  const failAttempt = async (
    failureCode: "invalid_password" | "invalid_code" | "invalid_recovery",
  ): Promise<ReauthResult> => {
    if (attempt.attemptNumber >= LOCKOUT_MAX_ATTEMPTS) {
      const lockoutUntil = new Date(attempt.windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
      await prisma.totpCredential.updateMany({
        where: { userId },
        data: { lockoutUntil },
      });
      const seconds = retryAfterSeconds(lockoutUntil, now);
      logger.warn("[mfa] re-authentication locked", { userId, retryAfterSeconds: seconds });
      return { ok: false, code: "mfa_locked", retryAfterSeconds: seconds };
    }
    return { ok: false, code: failureCode };
  };

  const passwordOk = await verifyPassword(userId, password);
  if (!passwordOk) {
    return failAttempt("invalid_password");
  }

  const row = (await prisma.totpCredential.findUnique({ where: { userId } })) as
    | TotpCredentialRecord
    | null
    | undefined;
  const enabled = row !== null && row !== undefined && row.enabledAt != null;

  if (enabled) {
    const trimmedCode = (code ?? "").trim();
    if (!trimmedCode) {
      return failAttempt("invalid_code");
    }
    if (RECOVERY_CODE_PATTERN.test(trimmedCode)) {
      const result = await validateTotpCodeForUser(userId, trimmedCode, now);
      if (!result.ok) {
        return failAttempt("invalid_code");
      }
    } else {
      const result = await consumeRecoveryCode(userId, trimmedCode, now);
      if (!result.ok) {
        return failAttempt("invalid_recovery");
      }
    }
  } else if (opts.requireEnabled) {
    return failAttempt("invalid_code");
  }

  await resetFailures(userId);
  return { ok: true };
}

// ===== management mutations (D-10/D-12) =====

/**
 * D-10/D-12: disable TOTP for a user. One transaction clears every secret,
 * activation, replay and lockout/counter column and deletes all recovery
 * codes, leaving the account in the byte-identical default state.
 */
export async function disableMfa(
  userId: string,
  now: Date = new Date(),
): Promise<{ ok: true }> {
  void now;
  await prisma.$transaction(async (tx) => {
    await tx.totpCredential.update({
      where: { userId },
      data: {
        secretEncrypted: null,
        pendingSecretEncrypted: null,
        setupExpiresAt: null,
        enabledAt: null,
        lastTotpCounter: null,
        windowStartedAt: null,
        lockoutUntil: null,
        failedAttempts: 0,
      },
    });
    await tx.totpRecoveryCode.deleteMany({ where: { userId } });
  });
  return { ok: true };
}

/**
 * D-10/D-12: replace all recovery codes with exactly 10 new hashed codes in
 * one transaction. The active secret and replay counter are untouched; old
 * codes stop working immediately and the new ones are returned once.
 */
export async function regenerateRecoveryCodes(
  userId: string,
  now: Date = new Date(),
): Promise<{ recoveryCodes: string[] }> {
  void now;
  const recoveryCodes = generateRecoveryCodes();
  const codeRows = recoveryCodes.map((recoveryCode) => ({
    userId,
    codeHash: hashRecoveryCode(recoveryCode),
  }));
  await prisma.$transaction(async (tx) => {
    await tx.totpRecoveryCode.deleteMany({ where: { userId } });
    await tx.totpRecoveryCode.createMany({ data: codeRows });
  });
  return { recoveryCodes };
}
