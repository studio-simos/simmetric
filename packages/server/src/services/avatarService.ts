// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import sharp from "sharp";
import multer from "multer";
import fs from "fs";
import path from "path";
import { DEFAULT_ORG_ID } from "@simmetric-chat/shared";
import { logger } from "../utils/logger";
import prisma from "../utils/prisma";
import { getStorageProvider } from "./storageProvider";
// Phase 210 (FILEORG-01, D-05): central user-scoped key builder — resize
// puts and delete probes route through it (single-producer discipline).
import { buildUserStorageKey } from "./storage/userStorageKeys";

export const AVATAR_SIZES = [32, 64, 128] as const;
const AVATAR_DIR = "storage/uploads/avatars";
const AVATAR_TMP_DIR = "storage/uploads/avatars/tmp/";
const AVATAR_ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp", "image/gif"];

/**
 * Phase 259 (PROF-01): the MIME gate is an exported, standalone filter so the
 * upload factory and its unit pins share one implementation. The rejection
 * message is part of the legacy 400 contract — do not reword it.
 */
export function avatarFileFilter(
  _req: Express.Request,
  file: Express.Multer.File,
  cb: multer.FileFilterCallback,
): void {
  if (AVATAR_ALLOWED_MIME.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error(`Unsupported file type: ${file.mimetype}`));
  }
}

/**
 * Per-request multer instance (Phase 259, PROF-01). The byte limit is the
 * effective avatar cap resolved at request start by `safeGetAvatarMaxBytes`,
 * never a module-level constant: the route resolves the cap ONCE and builds
 * the parser with that exact value. Multer hands busboy `maxBytes + 1`, so a
 * file of exactly `maxBytes` passes and only a strictly larger one trips
 * `LIMIT_FILE_SIZE` during the stream (before buffering).
 */
export function createAvatarUpload(maxBytes: number) {
  return multer({
    dest: AVATAR_TMP_DIR,
    limits: { fileSize: maxBytes },
    fileFilter: avatarFileFilter,
  });
}

/**
 * Resolve the organization id that prefixes avatar provider keys (D-03 row's-org
 * rule). Users are identity-pure (Phase 182 D-01 — User carries NO organizationId
 * column), so the org resolves from the user's LIVE OrganizationMember row;
 * a user with no live membership falls back to the default org (air-gap
 * tenancy root) so existing callers keep working.
 */
async function resolveUserOrgId(userId: string): Promise<string> {
  try {
    const membership = await prisma.organizationMember.findFirst({
      where: { userId, deletedAt: null },
      select: { organizationId: true },
    });
    if (membership?.organizationId) return membership.organizationId;
  } catch (err) {
    logger.debug("[avatar] organization lookup failed — using default org", {
      userId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return DEFAULT_ORG_ID;
}

/**
 * Extract the userId from an avatar filename ({userId}-{timestamp}.webp
 * naming — resizeAvatar). The userId is everything BEFORE the trailing
 * timestamp segment: User ids are UUIDs (contain dashes), so splitting on
 * the first "-" would truncate the id (Rule 1 fix — the plan's literal
 * first-dash suggestion cannot address org-keyed UUID users). Returns null
 * when the name does not carry a trailing numeric timestamp (foreign/
 * legacy name shapes) — callers then skip the provider arm; the fs arm
 * still runs.
 */
/**
 * Phase 210 Plan 03: exported for the basename-parsing contract pin —
 * the leaf shape {userId}-{ts}.webp is unchanged by the v2 prefix, so
 * the URL-decoding contract must hold with the folder above it.
 */
export function extractUserIdFromFilename(filename: string): string | null {
  const match = /^(.+)-(\d+)\.webp$/.exec(filename);
  return match?.[1] ?? null;
}
/**
 * Best-effort provider delete of the three size variants. Phase 210
 * (FILEORG-01, D-02): the v2 per-user key ({orgId}/users/{folder}/uploads/
 * avatars/{size}/{filename}) is probed FIRST — the same chain the writer
 * used — then the 184-era key ({orgId}/avatars/{size}/{filename}) as a
 * SECOND best-effort delete, so replaced pre-210 avatars' provider bytes
 * are reclaimed at the existing cleanup point instead of leaking (they are
 * unreachable through the v2 arm after the prefix shift). Never throws —
 * cleanup must not mask the primary operation (reaper try/catch-warn
 * shape).
 */
async function deleteProviderAvatarKeys(orgId: string, filename: string): Promise<void> {
  let provider;
  try {
    provider = await getStorageProvider(orgId);
  } catch (err) {
    // Provider resolution failure (e.g. s3 configured but incomplete/down) —
    // cleanup is best-effort; the legacy fs arm below still runs.
    logger.debug("[avatar] provider resolution failed — provider arm skipped", {
      orgId,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  // The v2 arm needs the folder — derived from the basename userId (the
  // leaf shape {userId}-{ts}.webp is unchanged, so parsing still works).
  const userId = extractUserIdFromFilename(filename);
  for (const size of AVATAR_SIZES) {
    if (userId) {
      try {
        const v2Key = await buildUserStorageKey({
          organizationId: orgId,
          userId,
          purpose: "uploads",
          filename: `avatars/${size}/${filename}`,
        });
        await provider.delete(v2Key);
      } catch (err) {
        logger.debug(`[avatar] provider delete failed for size ${size} (v2 arm, best-effort)`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    // 184-era probe: pre-210 avatar bytes live under the flat org prefix —
    // unreachable through the v2 arm after the prefix shift.
    const legacyKey = `${orgId}/avatars/${size}/${filename}`;
    try {
      await provider.delete(legacyKey);
    } catch (err) {
      logger.debug(`[avatar] provider delete failed for size ${size} (184-arm, best-effort)`, {
        key: legacyKey,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

export async function resizeAvatar(inputPath: string, userId: string, organizationId?: string): Promise<string> {
  const timestamp = Date.now();
  const filename = `${userId}-${timestamp}`;
  let primaryPath = "";

  // D-03 row's-org rule: the key prefix comes from the caller-supplied
  // organizationId (the user row's org — callers look it up), falling back to
  // a lookup of the user's live membership, then the default org. Resolved
  // ONCE per upload, then put ×3 through the same provider.
  const orgId = organizationId ?? (await resolveUserOrgId(userId));
  const provider = await getStorageProvider(orgId);

  for (const size of AVATAR_SIZES) {
    const dest = path.join(AVATAR_DIR, String(size), `${filename}.webp`);
    // Ensure directory exists
    fs.mkdirSync(path.join(AVATAR_DIR, String(size)), { recursive: true });
    await sharp(inputPath)
      .resize(size, size, { fit: "cover" })
      .webp({ quality: 85 })
      .toFile(dest);
    // D-03: the resized webp rides the local tmp, then lands in the provider
    // under the per-user v2 layout {orgId}/users/{folder}/uploads/avatars/
    // {size}/{filename}.webp (Phase 210, FILEORG-01 — builder-minted, no
    // inline template). provider.put is overwrite-idempotent; a mid-loop
    // failure leaves prior sizes servable (user.avatar is only updated
    // after ALL puts succeed — routes/users.ts ordering invariant). The
    // PUBLIC URL below stays byte-identical — only the physical key moves.
    const key = await buildUserStorageKey({
      organizationId: orgId,
      userId,
      purpose: "uploads",
      filename: `avatars/${size}/${filename}.webp`,
    });
    await provider.put(dest, key);
    if (size === 128) {
      primaryPath = `/avatars/128/${filename}.webp`;
    }
  }

  // Clean up temp file (best-effort — ingress buffer, WR-01 shape)
  try {
    fs.unlinkSync(inputPath);
  } catch {
    // Best-effort cleanup
  }

  return primaryPath;
}

export async function deleteOldAvatars(avatarPath: string): Promise<void> {
  const filename = path.basename(avatarPath);

  // D-03: new-layout URLs resolve userId → user org → provider keys
  // ({orgId}/avatars/{size}/{filename}.webp); the fs arm below is the
  // permanent legacy fallback (pre-phase avatars + D-03 rollback aid).
  const userId = extractUserIdFromFilename(filename);
  if (userId) {
    const orgId = await resolveUserOrgId(userId);
    await deleteProviderAvatarKeys(orgId, filename);
  }

  for (const size of AVATAR_SIZES) {
    try {
      const oldFile = path.join(AVATAR_DIR, String(size), filename);
      if (fs.existsSync(oldFile)) {
        fs.unlinkSync(oldFile);
      }
    } catch (err) {
      // Best-effort per file
      logger.debug(`[avatar] Failed to delete old file for size ${size}`, { error: String(err) });
    }
  }
}

export async function removeAvatarFiles(avatarPath: string): Promise<void> {
  // Validate path starts with /avatars/ to prevent path traversal (T-19-06)
  if (!avatarPath.startsWith("/avatars/")) {
    logger.warn(`[avatar] Refusing to remove avatar with invalid path: ${avatarPath}`);
    return;
  }

  const filename = path.basename(avatarPath);

  // D-03 provider arm: same userId→org→key resolution as deleteOldAvatars.
  const userId = extractUserIdFromFilename(filename);
  if (userId) {
    const orgId = await resolveUserOrgId(userId);
    await deleteProviderAvatarKeys(orgId, filename);
  }

  // Legacy fs arm — pre-phase files (and the D-03 rollback point) keep being
  // removed exactly as before.
  for (const size of AVATAR_SIZES) {
    try {
      const filePath = path.join(AVATAR_DIR, String(size), filename);
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch (err) {
      logger.debug(`[avatar] Failed to delete avatar file for size ${size}`, { error: String(err) });
    }
  }

  logger.info(`[avatar] Removed avatar files for: ${filename}`);
}