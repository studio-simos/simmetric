// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Scaffolding secrets (Phase 252 — SEC-06 / S-251-09).
 *
 * These are the defaults the compose files interpolate for the two secrets
 * this phase guards and `.env.example` ships as a scaffold. They are NOT
 * credentials: shipping one into production forges JWTs (JWT_SECRET) or opens
 * the collector boundary (COLLECTOR_SECRET). The boot schemas reject them
 * unless the explicit development override is active.
 *
 * This registry is deliberately scoped to the two secrets the finding names;
 * it is NOT a catalogue of every compose default (WIDGET_API_KEY and the
 * plugin secrets are out of scope for S-251-09).
 *
 * ONE SOURCE: both the server and the collector import this module; neither
 * re-declares the set (D-09 forbids convenience copies).
 *
 * Browser-safe by design: no Node imports.
 */

export const PLACEHOLDER_SECRETS = [
  // docker/docker-compose*.yml — `${JWT_SECRET:-change-me-in-production}`
  "change-me-in-production",
  // .env.example — `JWT_SECRET=<sostituire-con-valore-generato>`
  "<sostituire-con-valore-generato>",
] as const;

/**
 * True when `value` is one of the shipped scaffolding secrets. Surrounding
 * whitespace is ignored so a hand-edited line cannot slip past the guard.
 */
export function isPlaceholderSecret(value: string): boolean {
  return (PLACEHOLDER_SECRETS as readonly string[]).includes(value.trim());
}

/**
 * The explicit development override, fail-closed: it is honoured ONLY when
 * NODE_ENV is explicitly `development` or `test`. A missing or non-canonical
 * NODE_ENV never enables it (a production container that forgets to set
 * NODE_ENV cannot accidentally accept a placeholder).
 *
 * Pure, browser-safe: the caller passes the two environment values.
 */
export function allowsPlaceholderSecrets(
  nodeEnv: string | undefined,
  allowFlag: string | undefined,
): boolean {
  return (
    allowFlag === "1" && (nodeEnv === "development" || nodeEnv === "test")
  );
}
