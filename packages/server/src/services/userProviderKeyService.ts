// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (COSTS-01, D-05..D-08) — per-user per-provider API keys.
 *
 * Three-touch discipline (208 D-02 doctrine extended by 209 D-07):
 *   encrypt-at-write  — `encrypt` (AES-256-GCM) before any persistence
 *   decrypt-per-call  — `decrypt` ONLY inside the use-time resolution scope
 *   masked-on-read    — API disclosures carry `maskApiKey` output, never the
 *                       plaintext or the ciphertext
 * Cross-user reads are structurally impossible: every query is scoped by
 * userId (another user's row resolves to not-found, 206 D-04 idiom). Keys
 * NEVER appear in logs, lastError, or error payloads — the failure arms log
 * the provider id only.
 *
 * quick 261116-oxn — inheritance at USE time, one level only. A user with no
 * own row for a provider USES the active sponsor's key for that SAME
 * provider (a sub-user can never sponsor, so one hop is exhaustive). A
 * sub-user can USE the sponsor's key but can NEVER READ it: list, verify and
 * every /api/me/provider-keys route stay own-only, and no route discloses
 * the sponsor's plaintext, ciphertext or masked value. Every failure warn
 * names the provider only.
 */

import prisma from "../utils/prisma";
import { encrypt, decrypt, maskApiKey } from "./encryptionService";
import { logger } from "../utils/logger";
import { logEvent } from "./eventLogService";

/** Save (upsert) the caller's own API key for one provider. Audited WITHOUT key material. */
export async function setUserProviderKey(userId: string, providerId: string, plainKey: string): Promise<void> {
  const apiKeyEncrypted = encrypt(plainKey);
  await prisma.userProviderKey.upsert({
    where: { userId_providerId: { userId, providerId } },
    update: { apiKeyEncrypted },
    create: { userId, providerId, apiKeyEncrypted },
  });
  await logEvent("user", userId, "user.apiKey.updated", userId, { providerId });
}

/** Delete the caller's own API key for one provider (idempotent). Audited without key material. */
export async function deleteUserProviderKey(userId: string, providerId: string): Promise<void> {
  await prisma.userProviderKey.deleteMany({ where: { userId, providerId } });
  await logEvent("user", userId, "user.apiKey.deleted", userId, { providerId });
}

/**
 * Phase 252 plan 15 (S-251-07, T-252-34): wipe EVERY user's personal key for a
 * provider whose endpoint is being changed. Called BEFORE the provider row is
 * updated (delete-first), so no personal key can be resolved against the new
 * host even for a moment. `actorId` is the admin who triggered the change
 * (null for a system-initiated sweep).
 *
 * Audit parity (review finding): every deleted row gets its own
 * `user.apiKey.deleted` event, emitted HERE at delete time — the record must
 * not depend on the provider update that follows. Key material (plaintext or
 * ciphertext) never leaves this function; the events carry the provider id and
 * a fixed reason only. `count` is the row total; the provider route also logs
 * the aggregate `provider.endpoint_changed`.
 */
export async function revokeUserProviderKeysForProvider(
  providerId: string,
  actorId: string | null = null,
): Promise<number> {
  // Select first so the per-user audit covers exactly what is about to go.
  const rows = await prisma.userProviderKey.findMany({
    where: { providerId },
    select: { userId: true },
  });
  if (rows.length === 0) return 0;

  const { count } = await prisma.userProviderKey.deleteMany({ where: { providerId } });

  // One event per distinct user. A row written between the statements can make
  // `count` exceed this set; the aggregate event carries that total.
  for (const userId of new Set(rows.map((row) => row.userId))) {
    await logEvent("user", userId, "user.apiKey.deleted", actorId, {
      providerId,
      reason: "provider.endpoint_changed",
    });
  }
  return count;
}

/** Masked-only disclosure (D-07): decrypt-per-call + maskApiKey, plaintext never returned. */
export async function listUserProviderKeys(
  userId: string,
): Promise<Array<{ providerId: string; maskedKey: string | null; updatedAt: Date }>> {
  const rows = await prisma.userProviderKey.findMany({
    where: { userId },
    select: { providerId: true, apiKeyEncrypted: true, updatedAt: true },
    orderBy: { providerId: "asc" },
  });
  return rows.map((r) => {
    let maskedKey: string | null = null;
    try {
      maskedKey = maskApiKey(decrypt(r.apiKeyEncrypted));
    } catch {
      maskedKey = null; // corrupt row → mask to null; NEVER surface the error detail
    }
    return { providerId: r.providerId, maskedKey, updatedAt: r.updatedAt };
  });
}

/**
 * THE own-only arm: the caller's OWN key for this provider, decrypted PER
 * CALL. Returns null when the user has no own row or the ciphertext cannot be
 * decrypted (the warn names the PROVIDER only).
 *
 * quick 261116-oxn: this is the helper behind the verify probe and the
 * own-only read semantics. A sub-user's probe must never exercise the
 * sponsor's key, and `listUserProviderKeys` keeps listing own rows only.
 */
export async function resolveOwnUserProviderKey(
  userId: string,
  providerId: string,
): Promise<string | null> {
  const row = await prisma.userProviderKey.findUnique({
    where: { userId_providerId: { userId, providerId } },
    select: { apiKeyEncrypted: true },
  });
  if (!row) return null;
  try {
    return decrypt(row.apiKeyEncrypted);
  } catch {
    logger.warn(
      `[userProviderKey] decrypt failed for provider ${providerId} — continuing without this key source`,
    );
    return null;
  }
}

/**
 * THE generation-seam resolution: the own key first, then — when the user has
 * no own key for this provider — the active sponsor's key for the SAME
 * provider, then null (the caller falls back to the org provider key).
 *
 * quick 261116-oxn: depth is structurally 1 (a sub-user can never sponsor —
 * `agencyUserService.createSubUser` refuses sub-users as sponsors), so one
 * hop is exhaustive and no recursion exists. The ascending `createdAt` order
 * is REQUIRED: the pair-scoped partial unique does not forbid one sub-user
 * having two active sponsors, so the choice must be deterministic.
 */
export async function resolveUserProviderKey(userId: string, providerId: string): Promise<string | null> {
  const ownKey = await resolveOwnUserProviderKey(userId, providerId);
  if (ownKey) return ownKey;

  const link = await prisma.userSponsorship.findFirst({
    where: { subUserId: userId, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: { sponsorId: true },
  });
  if (!link) return null;

  const sponsorRow = await prisma.userProviderKey.findUnique({
    where: { userId_providerId: { userId: link.sponsorId, providerId } },
    select: { apiKeyEncrypted: true },
  });
  if (!sponsorRow) return null;
  try {
    return decrypt(sponsorRow.apiKeyEncrypted);
  } catch {
    logger.warn(
      `[userProviderKey] decrypt failed for provider ${providerId} — continuing without this key source`,
    );
    return null;
  }
}