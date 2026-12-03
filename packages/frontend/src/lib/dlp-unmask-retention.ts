// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  DLP_UNMASK_RETENTION_DEFAULT_DAYS,
  DLP_UNMASK_RETENTION_MAX_DAYS,
  DLP_UNMASK_RETENTION_MIN_DAYS,
  parseCanonicalRetentionDays,
  parseUnmaskRetentionDays,
} from "@simmetric-chat/shared/constants/dlp";

/**
 * Which normalization rule explains a stored value that differs from what the
 * operator typed. `null` means the server stored exactly what was submitted.
 */
export type RetentionWarning = "fallback" | "clamped" | null;

export interface RetentionSubmission {
  /** The value the panel sends. The server still has the last word (D-20). */
  value: string;
  /** The warning to show IF the server stores a different (normalized) value. */
  expected: RetentionWarning;
}

/**
 * What the panel sends for the value currently in the field. Mirrors the
 * server's contract without pretending to be the authority:
 *   - blank or non-numeric → the 365 default (the field has no off switch);
 *   - a finite value below the 90-day floor → send it as typed; the server
 *     clamps it to 90 and echoes the stored value;
 *   - anything else → the typed number, canonical form.
 * The field never silently rewrites the operator's input before the click.
 */
export function retentionSubmission(raw: string): RetentionSubmission {
  const parsed = parseCanonicalRetentionDays(raw);
  if (parsed === null) {
    return { value: String(DLP_UNMASK_RETENTION_DEFAULT_DAYS), expected: "fallback" };
  }
  if (parsed < DLP_UNMASK_RETENTION_MIN_DAYS) {
    return { value: String(parsed), expected: "clamped" };
  }
  // Above the ceiling the panel sends the ceiling itself: the server stores
  // exactly that value, so the re-read matches and no warning fires.
  if (parsed > DLP_UNMASK_RETENTION_MAX_DAYS) {
    return { value: String(DLP_UNMASK_RETENTION_MAX_DAYS), expected: null };
  }
  return { value: String(parsed), expected: null };
}

/**
 * The warning to show once the server has echoed what it stored. The expected
 * arm only fires when the stored value is the value that rule produces: a
 * mismatch for any other reason is not this panel's story to tell.
 */
export function retentionWarningFor(submittedRaw: string, stored: string): RetentionWarning {
  const { expected } = retentionSubmission(submittedRaw);
  const storedValue = stored.trim();
  if (expected === "fallback") {
    return storedValue === String(DLP_UNMASK_RETENTION_DEFAULT_DAYS) ? "fallback" : null;
  }
  if (expected === "clamped") {
    return storedValue === String(DLP_UNMASK_RETENTION_MIN_DAYS) ? "clamped" : null;
  }
  return null;
}

/**
 * The seeded `""` row means "no saved value", not "zero days" (D-18). Junk in
 * the row is just as unset as far as the panel is concerned.
 */
export function retentionIsUnset(raw: string): boolean {
  return parseCanonicalRetentionDays(raw) === null;
}

/**
 * The horizon the server will actually apply, as the panel may display it: an
 * unset/junk row reads as the 365 default, a legacy row below the floor reads
 * as the 90 the resolver clamps to, and a row above the ceiling reads as the
 * 3650 the resolver clamps to — never a window the job would not honour.
 */
export function storedRetentionDays(raw: string): number {
  // One source with the server: the shared parser already owns the
  // default/floor/ceiling rule, so a future change cannot drift in the panel.
  return parseUnmaskRetentionDays(raw);
}
