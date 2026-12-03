// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 259 (PROF-01) — profile-image size-cap vocabulary.
 *
 * `AVATAR_MAX_SIZE_KB` resolves DB > ENV > 512 KB through `getSetting`; the
 * effective value is normalized here, so the server wall (multer's
 * `fileSize`), the public `auth-config` payload and the settings panel all
 * read one source and can never disagree.
 *
 * A signed ENV value clamps to the floor rather than silently becoming the
 * default: a deploy that sets `AVATAR_MAX_SIZE_KB=-5` gets the 64 KB floor,
 * never the 512 KB fallback — only a genuinely unparseable value falls back.
 */

/**
 * Default cap (512 KB): the pre-259 hardcoded wall. Also the resolve target
 * for empty, non-canonical and unsafe-integer raw values.
 */
export const DEFAULT_AVATAR_MAX_SIZE_KB = 512;
/**
 * Lowest accepted cap (64 KB). Anything below it — including `0` and
 * negatives — clamps UP to this floor, so the cap is never a silent off switch.
 */
export const AVATAR_MAX_SIZE_FLOOR_KB = 64;
/**
 * Highest accepted cap (5 MiB = 5120 KB). Anything above it clamps DOWN, so a
 * typo or a hostile setting can never turn an avatar upload into an
 * unbounded request-body sink.
 */
export const AVATAR_MAX_SIZE_CEILING_KB = 5 * 1024;

/**
 * Canonical decimal integers only (no `512abc`, no exponents, no trailing
 * prose). Returns `null` for empty, non-canonical or unsafe input — the one
 * parser both the server and the panel use, so they cannot disagree. The
 * sign is deliberately accepted so a negative value clamps to the floor
 * instead of resolving to the default.
 */
export function parseAvatarMaxSizeKb(raw: string): number | null {
  const trimmed = (raw ?? "").trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Clamp an already-parsed KB value into the inclusive `[floor, ceiling]`
 * window. A value equal to either bound is kept unchanged.
 */
export function clampAvatarMaxSizeKb(kb: number): number {
  if (kb < AVATAR_MAX_SIZE_FLOOR_KB) return AVATAR_MAX_SIZE_FLOOR_KB;
  if (kb > AVATAR_MAX_SIZE_CEILING_KB) return AVATAR_MAX_SIZE_CEILING_KB;
  return kb;
}

/**
 * The effective cap: an empty or non-canonical value resolves to the 512 KB
 * default, anything below the floor (including negatives) clamps to 64 KB,
 * and anything above the ceiling clamps to 5120 KB.
 */
export function resolveAvatarMaxSizeKb(raw: string): number {
  const parsed = parseAvatarMaxSizeKb(raw);
  if (parsed === null) return DEFAULT_AVATAR_MAX_SIZE_KB;
  return clampAvatarMaxSizeKb(parsed);
}

/**
 * Convert a KB cap to the byte count multer and the public payload use. The
 * `* 1024` lives here so no caller re-derives it.
 */
export function avatarMaxBytesFromKb(kb: number): number {
  return kb * 1024;
}
