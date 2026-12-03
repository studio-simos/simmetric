// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * How the SERVER reads the stored value: `""` means OFF; any finite positive
 * number is a window (the reaper accepts fractional days too, even though the
 * write route refuses them). A legacy out-of-band `"1.5"` must not be shown as
 * "no automatic deletion" while the reaper is deleting.
 */
export function parseStoredRetention(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

/**
 * What the write route accepts: a positive whole number of days. Fractions,
 * zero, negatives and prose are not a value the panel may send.
 */
export function parseRetentionDays(raw: string): number | null {
  const parsed = parseStoredRetention(raw);
  return parsed !== null && Number.isInteger(parsed) ? parsed : null;
}

/**
 * True when the change schedules MORE deletion than the saved value: turning
 * retention on, or shortening a window. Turning it off or lengthening the
 * window deletes no additional messages.
 */
export function retentionIsShorter(current: number | null, next: number | null): boolean {
  if (next === null) return false;
  if (current === null) return true;
  return next < current;
}
