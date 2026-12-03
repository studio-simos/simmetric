// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * @fileoverview OAuth state + PKCE service (Phase 195, MCPO-01 D-07/D-08).
 *
 * - signOAuthState: HMAC-signed (HS256) single-use state via jsonwebtoken
 *   keyed by JWT_SECRET, 10-min exp, payload { connectionId, nonce } (+
 *   iat/exp auto-claims). The PKCE code_verifier NEVER enters the JWT payload
 *   (D-08 — an attacker-readable state would defeat PKCE): it lives in a
 *   module-level process-memory Map keyed by the state's nonce with a TTL ≤
 *   the state exp. Single-server v1 assumption is acceptable; Redis is
 *   optional and never a dependency here (D-08).
 * - consumeVerifier: single-use Map consumption — get + delete-if-expired.
 * - signOAuthState reclaims expired entries opportunistically on write and
 *   refuses (throws) once the documented cap is full of LIVE pairings — see
 *   the MEMORY BOUND block above the store (security fix, CONCERNS).
 * - verifyOAuthState: jwt.verify in try/catch, fail-closed (null on ANY
 *   failure: bad signature OR expiry OR garbage input, D-10).
 */

import crypto from "crypto";
import jwt from "jsonwebtoken";
import { getEnv } from "../config/env";

/** Process-memory PKCE verifier store (D-08) — never persisted. WR-01: keyed
 * by the state's `nonce` (not connectionId) so two concurrent oauth/start
 * calls for the same connection cannot poison the first pairing — each tab's
 * state carries its own nonce, binding it to its own verifier.
 *
 * MEMORY BOUND (security fix, CONCERNS): the store is written once per
 * oauth/start and its entries are otherwise deleted only by the matching
 * callback (consumeVerifier). An abandoned flow never presents that callback,
 * so without a write-side reclaim the Map grows for the lifetime of the
 * process. It is capped at PKCE_VERIFIER_MAX_ENTRIES. Expiry is the only
 * eviction trigger: each nonce is minted once and appended at the tail, so
 * Map iteration order is insertion order = increasing `exp`, and expired
 * entries form an ordered frontier at the HEAD. That makes the reclaim O(1)
 * when the head is still live (no full-map scan per request, no timer, no
 * Redis — the in-process degrade doctrine is unchanged):
 *   - a bounded sweep (PKCE_VERIFIER_SWEEP_SLICE) runs every
 *     PKCE_VERIFIER_SWEEP_EVERY_WRITES writes, so entries whose TTL elapsed
 *     are reclaimed even if their flow is never resumed;
 *   - at the cap, the same bounded head sweep runs before the write.
 * TRADE-OFF (fail closed): if the cap is reached and no expired entry can be
 * reclaimed (i.e. every stored pairing is still inside its TTL), the new
 * flow is REFUSED with a thrown error instead of evicting a live pairing —
 * an abandoned flow must never break an active one. The oauth/start handlers
 * catch handler errors and map the typed refusals to retryable statuses (503
 * for the global store, 429 for a per-connection quota) without redirecting
 * the user to an IdP for a flow that cannot complete. A backward wall-clock
 * jump can only DELAY reclamation (never evict a live entry). Single-server
 * v1 assumption (D-08) is unchanged.
 *
 * PER-CONNECTION QUOTA (security fix, deferred review): the global cap alone
 * lets ONE connectionId exhaust the shared Map and deny every other principal
 * an OAuth start. Each connection therefore has its own quota
 * (PKCE_VERIFIER_MAX_PER_CONNECTION). It is the caller's OWN resource, so
 * exhaustion is self-inflicted and cannot be used to deny others; the global
 * cap stays as the last-resort process-memory bound. The accounting is an
 * exact index (pendingVerifiersByConnection) decremented on EVERY deletion
 * path — consumeVerifier, expiry reclaim and the test clear — otherwise the
 * index drifts upward and a connection would refuse starts while holding no
 * entries. Abandoned entries older than the TTL are reclaimed before a
 * per-connection refusal, so an expired entry never pins the quota.
 *
 * Refusals are typed (PkceVerifierStoreSaturatedError vs
 * PkceVerifierQuotaExceededError) so the route layer can answer 503 vs 429
 * with a Retry-After; all other errors keep the generic 500 path.
 */
const pkceVerifiers = new Map<
  string,
  { verifier: string; exp: number; connectionId: string }
>();

/** Exact outstanding-verifier count per connectionId (see PER-CONNECTION
 * QUOTA above). Key deleted at zero so the index does not retain ids. */
const pendingVerifiersByConnection = new Map<string, number>();

/** Hard cap on stored verifiers (see the MEMORY BOUND block). 10,000 entries
 * is the same bound as the sibling forgot-password window (routes/auth.ts)
 * and stays in the low-megabyte range worst case. */
export const PKCE_VERIFIER_MAX_ENTRIES = 10_000;

/** Per-connection outstanding-verifier quota (see PER-CONNECTION QUOTA).
 * Starts are manual admin clicks, normally consumed by the callback within
 * seconds; 5 concurrent pairings leaves room for several retries inside the
 * 10-minute TTL while making it impossible for one connection to approach
 * the global cap (5 × 2,000 connections would be needed to saturate it). */
export const PKCE_VERIFIER_MAX_PER_CONNECTION = 5;

/** Bounded opportunistic sweep: both values keep per-write work amortized
 * O(1). The slice caps how many expired head entries one write may delete. */
const PKCE_VERIFIER_SWEEP_EVERY_WRITES = 256;
const PKCE_VERIFIER_SWEEP_SLICE = 128;

let pkceVerifiersSinceSweep = 0;

/** TTL for Map entries — matches the 10-min state JWT expiry (D-08). */
export const PKCE_VERIFIER_TTL_MS = 10 * 60_000;

/** Retry-After advertised with a capacity refusal: an upper bound, because
 * every outstanding verifier expires within one TTL and the refusal path
 * reclaims expired entries first. Exposed so the route mapping and the
 * tests pin the same value. */
export const PKCE_VERIFIER_RETRY_AFTER_SECONDS = Math.ceil(
  PKCE_VERIFIER_TTL_MS / 1000,
);

/** The global store is full of LIVE pairings — retryable (503). */
export class PkceVerifierStoreSaturatedError extends Error {
  readonly retryAfterSeconds = PKCE_VERIFIER_RETRY_AFTER_SECONDS;
  constructor() {
    super(
      "oauth_state_store_saturated: PKCE verifier store at capacity with no expired entries to reclaim",
    );
    this.name = "PkceVerifierStoreSaturatedError";
  }
}

/** THIS connection already holds its maximum outstanding pairings — retryable
 * (429), and attributable to the caller's own resource. */
export class PkceVerifierQuotaExceededError extends Error {
  readonly retryAfterSeconds = PKCE_VERIFIER_RETRY_AFTER_SECONDS;
  constructor() {
    super(
      "oauth_state_connection_quota_exceeded: too many outstanding PKCE verifiers for this connection",
    );
    this.name = "PkceVerifierQuotaExceededError";
  }
}

/**
 * Deletes one entry and its per-connection accounting in lockstep — the ONE
 * mutation path for the store, so the index cannot drift from the Map.
 */
function forgetVerifier(nonce: string): boolean {
  const entry = pkceVerifiers.get(nonce);
  if (!entry) return false;
  pkceVerifiers.delete(nonce);
  const remaining = (pendingVerifiersByConnection.get(entry.connectionId) ?? 0) - 1;
  if (remaining > 0) {
    pendingVerifiersByConnection.set(entry.connectionId, remaining);
  } else {
    pendingVerifiersByConnection.delete(entry.connectionId);
  }
  return true;
}

/**
 * Deletes up to `maxEntries` expired entries from the head of the map.
 * Entries are appended at the tail on sign and never re-inserted (each nonce
 * is minted once), so the head is the oldest `exp`; once it is still live no
 * later entry can have expired — the loop stops immediately. Returns the
 * number of entries removed.
 */
function reclaimExpiredVerifiers(now: number, maxEntries: number): number {
  let reclaimed = 0;
  for (const [nonce, entry] of pkceVerifiers) {
    if (entry.exp > now) break;
    forgetVerifier(nonce);
    reclaimed += 1;
    if (reclaimed >= maxEntries) break;
  }
  return reclaimed;
}

/** Purpose-separation `aud` claim (WR-03): the state JWT shares the HS256
 * secret with user session tokens; the audience pin prevents claim-namespace
 * cross-use (licenseService algorithms-pin precedent). Default = the MCP
 * audience — every MCP caller stays byte-identical (Phase 200 Option A kept
 * the seam additive: the connector flow passes its own audience explicitly). */
const STATE_AUDIENCE = "mcp-oauth-state";

/** Phase 200 (ECCO-06, Option A): the CONNECTOR-flow state audience. A
 * connector-minted state is rejected by the MCP callback (which verifies with
 * the mcp-oauth-state default) and an MCP state is rejected by the connector
 * callback (WR-03 cross-audience pin in connectorOAuthCallback.test.ts). */
export const CONNECTOR_OAUTH_STATE_AUDIENCE = "connector-oauth-state";

/**
 * Mint a signed OAuth state + PKCE verifier pair for a connection.
 * state = jwt.sign({ connectionId, nonce, aud }, JWT_SECRET,
 * { expiresIn: "10m" }); verifier = crypto.randomBytes(32).toString("base64url")
 * stored ONLY in the process-memory Map keyed by nonce (D-08 + WR-01).
 * `audience` is optional (Phase 200 Option A) and defaults to the MCP
 * audience — existing MCP callers are byte-identical. `now` is an explicit
 * clock seam for the bounded-map unit test (same pattern as
 * registerForgotAttempt in routes/auth.ts); production callers omit it.
 *
 * THROWS when THIS connection already holds its quota
 * (PkceVerifierQuotaExceededError → 429) or when the global verifier store is
 * at its cap and no expired entry can be reclaimed
 * (PkceVerifierStoreSaturatedError → 503) — fail closed, see the MEMORY BOUND
 * and PER-CONNECTION QUOTA blocks.
 */
export function signOAuthState(
  connectionId: string,
  audience: string = STATE_AUDIENCE,
  now: number = Date.now(),
): { state: string; verifier: string } {
  // PER-CONNECTION QUOTA: an expired entry must not pin a connection at its
  // quota until the next periodic sweep, so reclaim the expired head first —
  // then refuse only if the connection still holds live pairings of its own.
  if ((pendingVerifiersByConnection.get(connectionId) ?? 0) >= PKCE_VERIFIER_MAX_PER_CONNECTION) {
    reclaimExpiredVerifiers(now, Number.POSITIVE_INFINITY);
    if ((pendingVerifiersByConnection.get(connectionId) ?? 0) >= PKCE_VERIFIER_MAX_PER_CONNECTION) {
      throw new PkceVerifierQuotaExceededError();
    }
  }

  // MEMORY BOUND: reclaim abandoned flows before deciding whether a new one
  // fits. A live entry is never evicted to make room.
  if (pkceVerifiers.size >= PKCE_VERIFIER_MAX_ENTRIES) {
    reclaimExpiredVerifiers(now, PKCE_VERIFIER_SWEEP_SLICE);
    if (pkceVerifiers.size >= PKCE_VERIFIER_MAX_ENTRIES) {
      throw new PkceVerifierStoreSaturatedError();
    }
  }

  const verifier = crypto.randomBytes(32).toString("base64url");
  const nonce = crypto.randomUUID();
  const state = jwt.sign({ connectionId, nonce, aud: audience }, getEnv().JWT_SECRET, {
    expiresIn: "10m",
  });
  pkceVerifiers.set(nonce, { verifier, exp: now + PKCE_VERIFIER_TTL_MS, connectionId });
  pendingVerifiersByConnection.set(
    connectionId,
    (pendingVerifiersByConnection.get(connectionId) ?? 0) + 1,
  );

  pkceVerifiersSinceSweep += 1;
  if (pkceVerifiersSinceSweep >= PKCE_VERIFIER_SWEEP_EVERY_WRITES) {
    pkceVerifiersSinceSweep = 0;
    reclaimExpiredVerifiers(now, PKCE_VERIFIER_SWEEP_SLICE);
  }
  return { state, verifier };
}

/**
 * Single-use PKCE verifier consumption (WR-01): keyed by the state's nonce —
 * the callback passes the nonce it verified out of the signed state, so the
 * verifier pairing is bound to THAT state (a second start issues a new nonce
 * and never invalidates the first pairing). Deletes on read (single-use);
 * expired entries are deleted on read too — this is the resume path's own
 * TTL check, while the write side reclaims ABANDONED entries (see the
 * MEMORY BOUND block). The read semantics are unchanged by that reclaim.
 */
export function consumeVerifier(nonce: string): string | null {
  const entry = pkceVerifiers.get(nonce);
  if (!entry) return null;
  forgetVerifier(nonce); // single-use: delete on first read (index included)
  if (entry.exp <= Date.now()) return null; // expired — fail-closed
  return entry.verifier;
}

/** Test/utility accessor: number of pending verifier entries. */
export function pendingVerifierCount(): number {
  return pkceVerifiers.size;
}

/** Test/utility accessor: outstanding verifier count for ONE connection
 * (the per-connection quota's exact index value). */
export function pendingVerifierCountForConnection(connectionId: string): number {
  return pendingVerifiersByConnection.get(connectionId) ?? 0;
}

// TEST ONLY — observability for the bounded-map unit test (no HTTP needed).
export function __pkceVerifiersHasForTest(nonce: string): boolean {
  return pkceVerifiers.has(nonce);
}
export function __clearPkceVerifiersForTest(): void {
  pkceVerifiers.clear();
  pendingVerifiersByConnection.clear();
  pkceVerifiersSinceSweep = 0;
}

/**
 * Verify a signed OAuth state (fail-closed, D-10): null on ANY failure —
 * bad signature, expired, malformed, or absent. Never throws for invalid
 * state values (a garbage state is an expected input on a public callback).
 * WR-03: algorithms + audience pinned (alg-confusion guard — the license
 * service's RS256-pin precedent, applied to the shared-secret HS256 surface).
 */
export function verifyOAuthState(
  state: string,
  audience: string = STATE_AUDIENCE,
): { connectionId: string; nonce: string } | null {
  try {
    if (typeof state !== "string" || state.length === 0) return null;
    const payload = jwt.verify(state, getEnv().JWT_SECRET, {
      algorithms: ["HS256"],
      audience,
    }) as {
      connectionId?: unknown;
      nonce?: unknown;
    };
    if (typeof payload.connectionId !== "string" || payload.connectionId.length === 0) {
      return null;
    }
    if (typeof payload.nonce !== "string" || payload.nonce.length === 0) {
      return null;
    }
    return { connectionId: payload.connectionId, nonce: payload.nonce };
  } catch {
    // Fail-closed (D-10): bad signature OR exp OR malformed → null.
    return null;
  }
}