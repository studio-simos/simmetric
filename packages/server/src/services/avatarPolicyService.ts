// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 259 (PROF-01) — profile-image size-cap service.
 *
 * Reads `AVATAR_MAX_SIZE_KB` through the generic DB > ENV > default tier and
 * hands the raw string to the shared fail-open resolver, so the effective cap
 * the server enforces is byte-for-byte the one the settings panel previews.
 * The read is resolved per request (no module cache): a DB/ENV change takes
 * effect without a restart.
 */

import {
  DEFAULT_AVATAR_MAX_SIZE_KB,
  avatarMaxBytesFromKb,
  clampAvatarMaxSizeKb,
  resolveAvatarMaxSizeKb,
} from "@simmetric-chat/shared";
import {
  getSetting,
  invalidateGlobalConfigCache,
  upsertSystemConfigRow,
} from "./systemConfigService";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

/**
 * Resolve the effective byte cap from the config cascade. Module-private:
 * `safeGetAvatarMaxBytes` is its only caller, and knip reports exports
 * consumed only inside their defining file as dead.
 */
async function getAvatarMaxBytes(): Promise<number> {
  const entry = await getSetting("AVATAR_MAX_SIZE_KB");
  return avatarMaxBytesFromKb(resolveAvatarMaxSizeKb(entry.value));
}

/**
 * Fail-open wrapper for the public seam: an unreadable config must still serve
 * `auth-config` and must never block an upload. A read failure logs a warning
 * and resolves to the 512 KB default — the payload never reads undefined.
 */
export async function safeGetAvatarMaxBytes(): Promise<number> {
  try {
    return await getAvatarMaxBytes();
  } catch (err: unknown) {
    logger.warn("[config] avatar cap unreadable — serving default", {
      error: err instanceof Error ? err.message : String(err),
    });
    return avatarMaxBytesFromKb(DEFAULT_AVATAR_MAX_SIZE_KB);
  }
}

/**
 * Phase 259 (PROF-01) — write the WHOLE instance avatar cap through the
 * dedicated admin contract (PUT /api/system/settings/avatar-cap).
 *
 * `null` is the reset convention: the empty sentinel is written (a row is
 * never deleted), so the next read falls through DB → ENV → the 512 KB
 * default. A number is clamped into `[64, 5120]` KB BEFORE persistence, so an
 * unclamped value can never reach the table (the echo reports the stored
 * bound, not the submitted one).
 *
 * The global config cache is invalidated after every write — clamped or reset
 * — so the next request in the same process resolves the new value without a
 * restart (T-259-09). On a clamped write the stored KB already yields the
 * effective bytes, so no extra read is needed; on a reset the effective cap is
 * re-resolved AFTER the invalidation so the echo reflects ENV or the default.
 */
export async function setAvatarCap(
  maxSizeKb: number | null,
): Promise<{ maxSizeKb: number | null; maxAvatarBytes: number }> {
  const stored = maxSizeKb === null ? "" : String(clampAvatarMaxSizeKb(maxSizeKb));
  await upsertSystemConfigRow(prisma, { key: "AVATAR_MAX_SIZE_KB", value: stored });
  await invalidateGlobalConfigCache("AVATAR_MAX_SIZE_KB");
  const effectiveBytes =
    stored === ""
      ? await safeGetAvatarMaxBytes()
      : avatarMaxBytesFromKb(Number(stored));
  return {
    maxSizeKb: stored === "" ? null : Number(stored),
    maxAvatarBytes: effectiveBytes,
  };
}
