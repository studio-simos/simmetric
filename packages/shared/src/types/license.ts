// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// ===== License Types =====

/**
 * Phase 221 (INSTLIC) — the instance-license slot (no-.env enterprise paste).
 * The pasted JWT lives in SystemConfig (key "INSTANCE_LICENSE") as AES-256-GCM
 * ciphertext; these types contract the STATUS surface only — the JWT and its
 * ciphertext NEVER ride any response.
 */

/**
 * Where the ACTIVE instance license comes from. Precedence (boot + runtime
 * parity): slot → verified plugin row → ENV LICENSE_KEY → Community.
 */
export const LICENSE_SOURCES = ["slot", "plugin", "env", "community"] as const;
export type InstanceLicenseSource = (typeof LICENSE_SOURCES)[number];

export type LicenseTier = "community" | "enterprise";

/**
 * Why a stored pasted key did not take. `missing` means "nothing pasted", not
 * "something is broken" — the two must not read the same on screen.
 *
 * Closed-enum reject reasons of the slot verify (P-8 fold — crypto arms fold
 * into "invalid"); "plugin_bound"/"community_tier" are the slot-contract arms.
 */
export const LICENSE_REJECT_REASONS = [
  "missing",
  "invalid",
  "expired",
  "plugin_bound",
  "community_tier",
] as const;
export type InstanceLicenseRejectReason = (typeof LICENSE_REJECT_REASONS)[number];

export type LicenseReason = InstanceLicenseRejectReason | "ok";

/**
 * GET /api/license/instance response (admin-only). Metadata only: the JWT and
 * its ciphertext never ride any response, so there is nothing here to leak.
 *
 * This is the server-facing shape and deliberately carries no
 * `expiresAtUnreadable`: that flag is derived by the client normalizer and
 * lives on `NormalizedInstanceLicenseStatus` instead.
 */
export interface InstanceLicenseStatus {
  source: InstanceLicenseSource;
  tier: LicenseTier;
  licensee: string | null;
  expiresAt: string | null;
  /** "ok" only when the slot IS the active source; otherwise the slot's reject
   *  reason (or "missing") while the fallback that won labels `source`. */
  reason: LicenseReason;
  /** ENV LICENSE_KEY carries any non-empty value (even a stale/invalid one). */
  envLicenseKeyPresent: boolean;
}

/**
 * The client's normalized view: a superset of the wire status.
 *
 * `expiresAt: null` means the server sent no expiry. `expiresAtUnreadable:
 * true` means the server DID send an expiry and we could not read it. Printing
 * both as "never expires" turns a corrupt field into a promise.
 */
export interface NormalizedInstanceLicenseStatus extends InstanceLicenseStatus {
  expiresAtUnreadable: boolean;
}

/** PUT /api/license/instance successful wire body (routes/license.ts:179-185). */
export interface InstanceLicenseSaveResult {
  licenseStatus: "verified";
  tier: LicenseTier;
  licensee: string | null;
  expiresAt: string | null;
}

/** What the license panel actually renders (the UI never reads licenseStatus). */
export type LicenseSaveProjection = Pick<
  InstanceLicenseSaveResult,
  "tier" | "licensee" | "expiresAt"
>;
