// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 270 (CONN-02, D-03/D-04): effective OAuth status derivation shared by
 * the route sanitizers and the proactive refresh job.
 *
 * `expiring` is a WIRE-ONLY derived state: the DB column and the shared
 * oauthStatusSchema stay 4-value (none|pending|authorized|error) and never
 * persist `expiring`. It is derived only when the persisted status is
 * `authorized` and the token expires inside the same 5-minute window the
 * refresh job already scans.
 */

/** Shared 5-minute window: tokens expiring at or inside it are `expiring`. */
export const OAUTH_EXPIRING_WINDOW_MS = 5 * 60_000;

/** Audit fix: the signed OAuth state expires after 10 minutes — a `pending`
 *  row older than that belongs to an abandoned flow and is no longer pending
 *  (the callback can never complete it). Wire-only derived value. */
export const OAUTH_PENDING_TTL_MS = 10 * 60_000;

export function effectiveOauthStatus(
  row: { oauthStatus: string; tokenExpiresAt: Date | null; updatedAt?: Date | string | null },
  nowMs: number = Date.now(),
): string {
  // Audit fix: an abandoned OAuth start left the row `pending` forever —
  // treat a pending row past the state TTL as `none` (wire-only).
  if (row.oauthStatus === "pending") {
    const updatedMs =
      row.updatedAt instanceof Date
        ? row.updatedAt.getTime()
        : typeof row.updatedAt === "string"
          ? Date.parse(row.updatedAt)
          : NaN;
    if (Number.isFinite(updatedMs) && nowMs - updatedMs > OAUTH_PENDING_TTL_MS) {
      return "none";
    }
  }
  if (
    row.oauthStatus === "authorized" &&
    row.tokenExpiresAt instanceof Date &&
    row.tokenExpiresAt.getTime() <= nowMs + OAUTH_EXPIRING_WINDOW_MS
  ) {
    return "expiring";
  }
  return row.oauthStatus;
}

/**
 * True when the row is eligible for reconnect/probing: non-OAuth rows always
 * are; OAuth rows only when authorized with a non-empty encrypted blob.
 */
export function isOAuthAuthorizedRow(row: {
  authType?: string | null;
  oauthStatus?: string | null;
  credentialsEncrypted?: string | null;
}): boolean {
  if (row.authType !== "oauth") return true;
  return (
    row.oauthStatus === "authorized" &&
    typeof row.credentialsEncrypted === "string" &&
    row.credentialsEncrypted.length > 0
  );
}
