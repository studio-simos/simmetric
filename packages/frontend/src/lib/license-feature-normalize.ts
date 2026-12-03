// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * `GET /license/info` is public and carries the resolved feature flags. A flag
 * this client cannot read is `null` — "I do not know" — never `false`: turning
 * an unreadable body into "the licence is off" would make the UI refuse a
 * write the server would accept.
 */
export function readLicenseFeature(raw: unknown, flag: string): boolean | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const features = (raw as Record<string, unknown>)["features"];
  if (typeof features !== "object" || features === null || Array.isArray(features)) return null;
  const value = (features as Record<string, unknown>)[flag];
  return typeof value === "boolean" ? value : null;
}

/**
 * The installation tier from the same public `GET /license/info` body. A
 * value this client does not recognise is `null` — "I do not know" — never
 * `"community"`: an unreadable body must not put an Enterprise card behind a
 * lock it never asked for.
 */
export function readLicenseTier(raw: unknown): "community" | "enterprise" | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const tier = (raw as Record<string, unknown>)["tier"];
  if (tier === "community" || tier === "enterprise") return tier;
  return null;
}
