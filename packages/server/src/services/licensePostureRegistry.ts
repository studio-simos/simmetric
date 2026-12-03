// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 18 (HARDEN-01, D-09) — the licence-posture leaf registry.
 *
 * The cost-enforcement seam must distinguish a legitimate Community install
 * (unlimited enforcement IS correct) from a commercial deployment running
 * without an enforcement provider (a fail-open defect). That truth already
 * lives in `licenseService`'s module-private `cachedLicense`; this leaf exists
 * so the seam can read the posture WITHOUT importing `licenseService` (which
 * would drag `getEnv()` and the whole env schema into the Postgres- and
 * env-free seam battery).
 *
 * Direction (no cycle): `licenseService → licensePostureRegistry`;
 * `costEnforcementSeam → licensePostureRegistry`. `licenseService` never
 * imports the seam. `licenseService` (`initLicense` / `rebuildLicenseFromEnv`
 * / `setCachedLicense` / `getLicenseInfo`) owns the truth and writes the
 * boolean at ALL four `cachedLicense` mutation points; the seam only reads it.
 *
 * A module-private boolean, one setter and one getter — the same leaf shape as
 * `billingProviderRegistry.ts`. The test-only reset exists because the slot is
 * process-wide and suites must start from a known Community posture.
 */

let commercial = false;

/** Called by `licenseService` at every `cachedLicense` mutation point. */
export function setCommercialLicense(active: boolean): void {
  commercial = active;
}

/** The seam's read-only view of the licence posture. */
export function isCommercialLicense(): boolean {
  return commercial;
}

/** Test-only reset: restore the default Community posture. */
export function resetLicensePostureForTests(): void {
  commercial = false;
}
