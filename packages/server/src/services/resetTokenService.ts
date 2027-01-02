// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-01, D-05..D-08) — resetTokenService.
 *
 * Single-use password-reset token lifecycle (OWASP Forgot Password Cheat
 * Sheet aligned):
 * - Token = crypto.randomBytes(32) → 64 hex chars in the URL; ONLY the
 *   sha256 hash is stored at rest (a DB dump must never yield live links).
 * - Expiry ~1h (roadmap-locked), latest-wins invalidation (a new request
 *   marks all prior pending rows used in the same transaction).
 * - Consume-on-read = ATOMIC conditional updateMany (usedAt null-guard +
 *   expiry check) — two concurrent clicks cannot both succeed.
 * - ONE uniform invalid verdict for expired/used/unknown (D-08) and a
 *   timing-equalized miss path (dummy hash + constant-time compare, the
 *   authService T-DRD-04 idiom).
 */

import crypto from "crypto";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // ~1h (roadmap-locked)

const TOKEN_BYTES = 32; // 256 bits ≥ OWASP 128-bit minimum

// T-DRD-04 idiom (authService): a fixed throwaway token hashed once and
// compared on the miss path so hit and miss perform equivalent work.
let dummyTokenHash: string | null = null;
function getDummyTokenHash(): string {
  if (!dummyTokenHash) {
    dummyTokenHash = sha256("timing-equalization-throwaway-reset-token-constant");
  }
  return dummyTokenHash;
}

export function sha256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

/** Constant-time equality (timingSafeEqual throws on unequal lengths). */
function timingSafeStringEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) {
    return false;
  }
  return crypto.timingSafeEqual(ab, bb);
}

export interface ResetRequestResult {
  token: string; // RAW token — returned ONCE, embedded in the link; never stored
  expiresAt: Date;
}

/**
 * D-05/D-06: generate a single-use token for the user. One transaction:
 * (1) invalidate ALL prior pending tokens (latest-wins), (2) insert the new
 * sha256 hash with the 1h expiry. The raw token exists ONLY in the return
 * value — callers embed it in the link and hand it to mailService.
 */
export async function requestReset(userId: string): Promise<ResetRequestResult> {
  const token = crypto.randomBytes(TOKEN_BYTES).toString("hex");
  const tokenHash = sha256(token);
  const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);
  await prisma.$transaction(async (tx) => {
    // D-06: latest-wins — mark every prior pending row used.
    await tx.passwordResetToken.updateMany({
      where: { userId, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.passwordResetToken.create({
      data: { userId, tokenHash, expiresAt },
    });
  });
  return { token, expiresAt };
}

export interface ConsumeResult {
  valid: boolean;
  userId?: string;
}

/**
 * D-06/D-08: atomic consume-on-read. A single conditional updateMany —
 * usedAt null-guard + expiry bound — so two concurrent clicks cannot both
 * succeed. count === 1 → consumed (returns userId); count === 0 → ONE
 * uniform invalid verdict for expired/used/unknown.
 */
export async function consumeToken(token: string): Promise<ConsumeResult> {
  const tokenHash = sha256(token);
  const now = new Date();
  const result = await prisma.passwordResetToken.updateMany({
    where: { tokenHash, usedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (result.count !== 1) {
    equalizeMissTiming();
    return { valid: false };
  }
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
  if (!row) {
    return { valid: false };
  }
  return { valid: true, userId: row.userId };
}

export interface ValidateResult {
  valid: boolean;
  expired: boolean;
}

/**
 * Preview WITHOUT consuming (Plan 04 UI state): the reset page validates
 * the token, then the submit arm consumes it. Same uniform verdicts; the
 * miss path performs the dummy-compare timing work (T-DRD-04 idiom).
 */
export async function validateToken(token: string): Promise<ValidateResult> {
  const tokenHash = sha256(token);
  const now = new Date();
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
  if (!row) {
    equalizeMissTiming();
    return { valid: false, expired: false };
  }
  if (row.usedAt) {
    equalizeMissTiming();
    return { valid: false, expired: false };
  }
  if (row.expiresAt.getTime() <= now.getTime()) {
    return { valid: false, expired: true };
  }
  return { valid: true, expired: false };
}

/**
 * D-08 timing equalization: the miss arm hashes a dummy token and performs
 * an equivalent constant-time compare so hit/miss do the same SHA-256 +
 * compare work (the authService T-DRD-04 pattern, sha256 tier — indexed
 * lookups are symmetric; the compare closes the observable gap).
 */
function equalizeMissTiming(): void {
  const dummy = getDummyTokenHash();
  timingSafeStringEquals(dummy, dummy);
}
// Exported miss-timing work (Plan 208-02): the forgot-password miss arm
// performs the same dummy hash+compare so hit/miss do equivalent work (the
// authService T-DRD-04 idiom, sha256 tier). It also mirrors requestReset's
// token generation (randomBytes + sha256) so the CPU work matches the hit arm.
export function performDummyTimingWork(): void {
  const dummyToken = crypto.randomBytes(TOKEN_BYTES).toString("hex");
  sha256(dummyToken);
  equalizeMissTiming();
}

// Non-existent user id for the miss-arm no-op transaction: the FK is never
// touched because updateMany matches zero rows.
const DUMMY_RESET_USER_ID = "00000000-0000-4000-8000-000000000000";

/**
 * D-08 timing equalization, DB tier: the hit arm awaits requestReset() (one
 * $transaction: updateMany + create). The miss arm runs a throwaway
 * transaction on the same table with two keyed no-op writes, so the awaited
 * database work keeps the same shape (BEGIN/COMMIT + two statements) without
 * creating a row (an INSERT would need a real user row for the FK).
 */
export async function performDummyResetTransaction(): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.passwordResetToken.updateMany({
      where: { userId: DUMMY_RESET_USER_ID, usedAt: null },
      data: { usedAt: new Date() },
    });
    await tx.passwordResetToken.updateMany({
      where: { tokenHash: getDummyTokenHash(), usedAt: null },
      data: { usedAt: new Date() },
    });
  });
}
