// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * How full a quota is, as a band the UI can colour. `none` means there is no
 * ceiling to compare against (unset or unlimited), NOT that the ceiling is
 * zero: a zero ceiling is a ceiling, and any usage at all is over it.
 */
export type QuotaBand = "success" | "warning" | "destructive" | "none";

/**
 * The band of `used` against `limit`.
 *
 * A `null` or non-positive limit has no ratio to show (`none`). Above 100%
 * the person is over the ceiling; at 80-100% they are close to it. The
 * thresholds are the reference implementation's contract and the tests pin
 * both edges (79 vs 80, 100 vs 101).
 */
export function quotaBand(used: number, limit: number | null): QuotaBand {
  if (limit === null || limit <= 0) return "none";
  const ratio = used / limit;
  if (ratio > 1) return "destructive";
  if (ratio >= 0.8) return "warning";
  return "success";
}

/**
 * The text colour each band wears. The new app carries no `--success-*` /
 * `--warning-*` CSS variables (the old tree did), so this maps onto the
 * theme's semantic utilities instead: a healthy band is plain muted text, a
 * close-to-limit band is amber, an over-limit band is destructive.
 */
export const QUOTA_BAND_CLASS: Record<QuotaBand, string> = {
  success: "text-muted-foreground",
  none: "text-muted-foreground",
  warning: "text-amber-600 dark:text-amber-400",
  destructive: "text-destructive",
};
