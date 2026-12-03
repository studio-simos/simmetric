// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 257 (PROV-01/PROV-02, D-02) — preset verification staleness.
 *
 * Pure module, same doctrine as `dlpChecksum.ts`: no prisma, no logger, no
 * `process.env`, no I/O. The clock is a parameter with a default so the
 * boundary cases are testable without faking time.
 *
 * `verification` lives in the shared constant (D-01), never in a Prisma
 * column; the GET joins it to the DB rows by slug and calls this function.
 * The threshold is imported from shared so the client never re-derives it.
 */
import {
  PROVIDER_VERIFICATION_MAX_AGE_DAYS,
  type ProviderPresetVerification,
} from "@simmetric-chat/shared";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * True when the verification date is older than the shared threshold.
 * The comparison is strictly greater: exactly 90 days is still fresh.
 * An unparseable date is treated as stale — an unreadable date is not a
 * verification (D-05: never invent a plausible date).
 */
export function isVerificationStale(date: string, now: Date = new Date()): boolean {
  const parsed = Date.parse(date);
  if (Number.isNaN(parsed)) return true;
  return (now.getTime() - parsed) / DAY_MS > PROVIDER_VERIFICATION_MAX_AGE_DAYS;
}

// Production consumers: `routes/providerPresets.ts` (isVerificationStale) and
// `services/seedService.ts` (stalePresetIds) — the @public tag was retired with
// 257-03's seam (todo 2026-11-29 — 257 IN-04).
//
// Ids of the presets whose verification exists and has aged out. A preset
// without verification is not "stale": it is unverified, which is a different
// state the catalog renders as its own row.
export function stalePresetIds(
  presets: ReadonlyArray<{ id: string; verification: ProviderPresetVerification | null }>,
  now: Date = new Date(),
): string[] {
  return presets
    .filter((preset) => preset.verification !== null && isVerificationStale(preset.verification.date, now))
    .map((preset) => preset.id);
}
