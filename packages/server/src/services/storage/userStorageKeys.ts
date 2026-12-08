// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 210 (FILEORG-01, D-01/D-05) — central, provider-agnostic key builder
 * for the per-user storage layout v2.
 *
 * Every NEW generated file of this phase's write seams lands under:
 *
 *   {organizationId}/users/{sanitizedUsername}-{code6}/{purpose}/{filename}
 *
 * - The folder segment is `{username}-{code6}` where code6 = the first 6
 *   chars of User.id (uuid), lowercased — the collision-proof suffix (D-01).
 *   The folder is DERIVED per write and never stored (D-02 freeze: a later
 *   username rename does NOT move files; folder identity is cosmetic —
 *   DB-row attribution is keyed by userId, never the folder).
 * - Keys are plain strings — LocalFS and S3 receive the SAME key (184
 *   D-05/SAAS-03 provider-agnostic doctrine); no fs access, no path
 *   resolution, no provider awareness in this module.
 * - The ALWAYS-appended `-{code6}` suffix is the structural guarantee that
 *   no v2 key can contain the substring "storage/" — the legacy-arm
 *   detector at localFsProvider.ts:60 (`key.includes("storage/")`) cannot
 *   misfire even for a username literally named "storage" (D-06; pinned by
 *   the hostile-input matrix in __tests__/userStorageKeys.test.ts).
 */

import prisma from "../../utils/prisma";
import { logger } from "../../utils/logger";

/**
 * Reserved purpose taxonomy (D-03). `uploads` is the only purpose with a
 * writer this phase (its family carries the drafts/avatars/ocr-sources
 * sub-structure inside the caller-supplied filename leaf); documents/ +
 * logs/ + exports/ are RESERVED constants with no current call site —
 * their first writer is a one-line purpose constant away. No empty
 * folders are minted.
 */
// Phase 263 (IMG-05, D-05): `images` is appended for generated-image bytes.
export const USER_STORAGE_PURPOSES = [
  "uploads",
  "documents",
  "logs",
  "exports",
  "images",
] as const;

export type UserStoragePurpose = (typeof USER_STORAGE_PURPOSES)[number];

/** One info-level fallback log per process (D-05 — the avatar
 * resolveUserOrgId fail-soft-with-log precedent, info level per RESEARCH
 * Open Q4: the write proceeds normally, so it is not a warn-grade event). */
let hasLoggedUnknownFallback = false;

/**
 * Username → path-safe folder slug (D-01). Applies the sanitizeFileName
 * base-shape branch (packages/shared/src/utils/fileName.ts — the repo's
 * single sanitization doctrine): `[\\/]→"."`, invalid→"-", collapse
 * dot/dash runs, strip leading/trailing `[.-]+`. The extension branch does
 * NOT apply — usernames carry no extension; input is lowercased first so
 * the folder is deterministic across case changes.
 *
 * A fully-stripped or dot/dash-only input ("..", "-.-", "…") has no
 * [a-z0-9] character left and falls back to the literal "user" so the
 * segment stays non-empty, deterministic and traversal-proof
 * (RESEARCH Pitfall 8). The `-{code6}` suffix appended by the caller keeps
 * the folder outside every hostile-shape contract: never a "storage/"
 * substring, never absolute, never a ".." segment.
 */
function sanitizeUsernameSlug(username: string): string {
  const slug = String(username ?? "")
    .toLowerCase()
    .replace(/[\\/]/g, ".")
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/\.+/g, ".")
    .replace(/^[.-]+/, "")
    .replace(/[.-]+$/, "");
  return /[a-z0-9]/.test(slug) ? slug : "user";
}

/**
 * Derive the per-user folder segment: `{slug}-{code6}` (D-01).
 *
 * The row read is fail-soft (D-05, mirrors avatarService.resolveUserOrgId):
 * a missing/deleted User row — or a prisma error — resolves to the
 * deterministic `unknown-{code6}` fallback and the write NEVER blocks;
 * ONE info-level log is emitted per process (module-level latch).
 *
 * Exported (Phase 210 Plan 03): the avatar delete path already knows the
 * userId from the filename basename and needs the folder without going
 * through buildUserStorageKey's filename argument.
 */
export async function resolveUserFolder(userId: string): Promise<string> {
  const code6 = userId.slice(0, 6).toLowerCase();
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true },
    });
    if (user?.username) {
      return `${sanitizeUsernameSlug(user.username)}-${code6}`;
    }
  } catch {
    // Same treatment as a missing row — fall through to the unknown arm.
  }
  if (!hasLoggedUnknownFallback) {
    hasLoggedUnknownFallback = true;
    logger.info("[userStorageKeys] user row missing — falling back to unknown folder", {
      userId,
      code6,
    });
  }
  return `unknown-${code6}`;
}

/**
 * Build the v2 storage key for a per-user write (D-05 — the single
 * chokepoint; no inline key templates at write sites):
 *
 *   {organizationId}/users/{folder}/{purpose}/{filename}
 *
 * The `filename` leaf is CALLER-SUPPLIED and carries any sub-structure
 * (e.g. `drafts/{uuid}-{safeName}` for draft staging — which keeps the
 * trailing `/uploads/drafts/` substring isDraftStorageKey's v2 arm keys
 * on, `avatars/{size}/…`, `ocr-sources/…`): the builder knows only the
 * purpose; the caller owns the sub-structure (PATTERNS §F3).
 */
export async function buildUserStorageKey(args: {
  organizationId: string;
  userId: string;
  purpose: UserStoragePurpose;
  filename: string;
}): Promise<string> {
  const folder = await resolveUserFolder(args.userId);
  return `${args.organizationId}/users/${folder}/${args.purpose}/${args.filename}`;
}