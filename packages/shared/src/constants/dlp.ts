// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 248 (CORE-02, D-18/D-20) — DLP unmask-history retention constants.
 *
 * `DLP_UNMASK_RETENTION_DAYS` resolves DB > ENV > default through `getSetting`;
 * the effective value is normalized by `resolveUnmaskRetentionDays`, which maps
 * an empty/non-numeric value to the default and clamps anything below the floor
 * (including `0` and negatives — the audit has no silent off-switch).
 *
 * Both constants live here so the server resolver and the core settings panel
 * consume one source; the panel's `min` attribute and the server clamp can then
 * never disagree.
 */
export const DLP_UNMASK_RETENTION_DEFAULT_DAYS = 365;
export const DLP_UNMASK_RETENTION_MIN_DAYS = 90;
/**
 * Upper safety bound (10 years). A value beyond it is clamped, so the audit
 * trail can never be kept "forever" through a typo or a hostile setting —
 * consistent with the no-off-switch floor.
 */
export const DLP_UNMASK_RETENTION_MAX_DAYS = 3650;

/**
 * Canonical decimal integers only (no `365abc`, no exponents, no trailing
 * prose). Returns `null` for empty, non-canonical or unsafe input — the one
 * parser both the server and the panel use, so they cannot disagree.
 */
export function parseCanonicalRetentionDays(raw: string): number | null {
  const trimmed = (raw ?? "").trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * The effective window: an empty or non-canonical value resolves to the 365
 * default, anything below the floor (including negatives) clamps to 90, and
 * anything above the ceiling clamps to 3650.
 */
export function parseUnmaskRetentionDays(raw: string): number {
  const parsed = parseCanonicalRetentionDays(raw);
  if (parsed === null) return DLP_UNMASK_RETENTION_DEFAULT_DAYS;
  if (parsed < DLP_UNMASK_RETENTION_MIN_DAYS) return DLP_UNMASK_RETENTION_MIN_DAYS;
  if (parsed > DLP_UNMASK_RETENTION_MAX_DAYS) return DLP_UNMASK_RETENTION_MAX_DAYS;
  return parsed;
}
