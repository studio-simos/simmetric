// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 195 (MCPO-01 D-07/D-08/D-10): oauthStateService unit tests — sign →
 * verify roundtrip, tamper fail-closed, expiry fail-closed, single-use PKCE
 * verifier consumption, and the verifier-never-in-JWT invariant (D-08).
 * Postgres-free, no network.
 */

import "./helpers/setupEnv";
import jwt from "jsonwebtoken";
import {
  signOAuthState,
  consumeVerifier,
  verifyOAuthState,
  pendingVerifierCount,
  pendingVerifierCountForConnection,
  CONNECTOR_OAUTH_STATE_AUDIENCE,
  PKCE_VERIFIER_MAX_ENTRIES,
  PKCE_VERIFIER_MAX_PER_CONNECTION,
  PKCE_VERIFIER_RETRY_AFTER_SECONDS,
  PKCE_VERIFIER_TTL_MS,
  PkceVerifierQuotaExceededError,
  PkceVerifierStoreSaturatedError,
  __pkceVerifiersHasForTest,
  __clearPkceVerifiersForTest,
} from "../services/oauthStateService";
import { getEnv } from "../config/env";

const CONNECTION_ID = "550e8400-e29b-41d4-a716-446655440000";

// The verifier Map and its per-connection index are module-level state: start
// every test from an empty store so quota accounting from one test can never
// leak into another (the bounded-map suite already did this locally).
beforeEach(() => {
  __clearPkceVerifiersForTest();
});

describe("oauthStateService — sign → verify roundtrip (D-07)", () => {
  it("signs a state that verifies to the original connectionId within the exp window", () => {
    const { state } = signOAuthState(CONNECTION_ID);
    expect(typeof state).toBe("string");
    expect(state.split(".")).toHaveLength(3); // HS256 JWT

    const payload = verifyOAuthState(state);
    expect(payload).not.toBeNull();
    expect(payload!.connectionId).toBe(CONNECTION_ID);
  });

  it("decodes the claim set to exactly connectionId + nonce (+ iat/exp auto-claims) — no verifier key (D-08)", () => {
    const { state } = signOAuthState(CONNECTION_ID);
    const decoded = jwt.decode(state) as Record<string, unknown>;
    const claimKeys = Object.keys(decoded).sort();
    // WR-03: purpose-separation aud claim added (mcp-oauth-state).
    expect(claimKeys).toEqual(["aud", "connectionId", "exp", "iat", "nonce"]);
    expect(typeof decoded.nonce).toBe("string");
    expect(decoded.aud).toBe("mcp-oauth-state");
    expect(decoded.connectionId).toBe(CONNECTION_ID);
    // 10-minute expiry:
    expect((decoded.exp as number) - (decoded.iat as number)).toBe(600);
  });
});

describe("oauthStateService — fail-closed verification (D-10)", () => {
  it("returns null on a tampered payload (signature failure)", () => {
    const { state } = signOAuthState(CONNECTION_ID);
    const [header, , signature] = state.split(".");
    const payload = Buffer.from(JSON.stringify({ connectionId: "evil", nonce: "n", aud: "mcp-oauth-state" })).toString("base64url");
    const tampered = `${header}.${payload}.${signature}`;
    expect(verifyOAuthState(tampered)).toBeNull();
  });

  it("returns null on an expired state (negative expiresIn)", () => {
    const expired = jwt.sign(
      { connectionId: CONNECTION_ID, nonce: "n", aud: "mcp-oauth-state" },
      getEnv().JWT_SECRET,
      { expiresIn: "-1s" },
    );
    expect(verifyOAuthState(expired)).toBeNull();
  });

  it("returns null for garbage input without throwing", () => {
    expect(verifyOAuthState("not-a-jwt")).toBeNull();
    expect(verifyOAuthState("")).toBeNull();
    expect(verifyOAuthState("a.b.c")).toBeNull();
  });

  it("is null-safe for non-string inputs (public callback hardening)", () => {
    expect(verifyOAuthState(undefined as unknown as string)).toBeNull();
    expect(verifyOAuthState(null as unknown as string)).toBeNull();
  });

  // ─── Phase 200 (Option A audience seam — WR-03 cross-audience pins) ───

  it("signs with the CONNECTOR audience when the audience param is passed (Phase 200 Option A)", () => {
    const { state } = signOAuthState(CONNECTION_ID, CONNECTOR_OAUTH_STATE_AUDIENCE);
    const decoded = jwt.decode(state) as Record<string, unknown>;
    expect(decoded.aud).toBe("connector-oauth-state");
    // The connector audience verifies through the explicit audience param:
    const payload = verifyOAuthState(state, CONNECTOR_OAUTH_STATE_AUDIENCE);
    expect(payload).not.toBeNull();
    expect(payload!.connectionId).toBe(CONNECTION_ID);
  });

  it("REJECTS a connector-audience state at the MCP default (cross-audience, WR-03)", () => {
    const { state } = signOAuthState(CONNECTION_ID, CONNECTOR_OAUTH_STATE_AUDIENCE);
    expect(verifyOAuthState(state)).toBeNull();
  });

  it("REJECTS an MCP-audience state at the connector audience (cross-audience, WR-03)", () => {
    const { state } = signOAuthState(CONNECTION_ID); // default mcp audience
    expect(verifyOAuthState(state, CONNECTOR_OAUTH_STATE_AUDIENCE)).toBeNull();
  });

  it("keeps the PKCE pairing working across audiences (the verifier Map is audience-agnostic, keyed by nonce)", () => {
    const { state, verifier } = signOAuthState(CONNECTION_ID, CONNECTOR_OAUTH_STATE_AUDIENCE);
    const nonce = (jwt.decode(state) as { nonce: string }).nonce;
    expect(consumeVerifier(nonce)).toBe(verifier);
    expect(consumeVerifier(nonce)).toBeNull();
  });
});

describe("oauthStateService — PKCE verifier Map (D-08)", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it("consumeVerifier returns the verifier once, then null (single-use) — keyed by the state NONCE (WR-01)", () => {
    const { state, verifier } = signOAuthState("660e8400-e29b-41d4-a716-446655440001");
    const nonce = (jwt.decode(state) as { nonce: string }).nonce;
    expect(consumeVerifier(nonce)).toBe(verifier);
    expect(consumeVerifier(nonce)).toBeNull();
    // A second start for the SAME connection issues a NEW nonce — its pairing
    // is independent (the old nonce's consumption can't poison it, WR-01).
    const second = signOAuthState("660e8400-e29b-41d4-a716-446655440001");
    const nonce2 = (jwt.decode(second.state) as { nonce: string }).nonce;
    expect(nonce2).not.toBe(nonce);
    expect(consumeVerifier(nonce2)).toBe(second.verifier);
  });

  it("returns null for a nonce that never signed (WR-01 keying)", () => {
    expect(consumeVerifier("nonexistent-nonce")).toBeNull();
  });

  it("drops expired entries on read (TTL cleanup)", () => {
    const { state } = signOAuthState("880e8400-e29b-41d4-a716-446655440003");
    const nonce = (jwt.decode(state) as { nonce: string }).nonce;
    const before = pendingVerifierCount();
    jest.useFakeTimers();
    jest.setSystemTime(Date.now() + 11 * 60_000); // past the 10-min TTL
    expect(consumeVerifier(nonce)).toBeNull();
    jest.useRealTimers();
    expect(pendingVerifierCount()).toBe(before - 1);
  });

  it("stores the verifier OUTSIDE the signed state (D-08 — never in the JWT payload)", () => {
    const { state, verifier } = signOAuthState("990e8400-e29b-41d4-a716-446655440004");
    // The raw verifier string must not appear in the token (even encoded):
    expect(state.includes(verifier)).toBe(false);
    const decoded = jwt.decode(state) as Record<string, unknown>;
    expect(Object.values(decoded)).not.toContain(verifier);
  });
});

/**
 * Deferred security-review fix: capacity is attributed per connectionId (the
 * caller's own resource) so one connection cannot deny OAuth starts to every
 * other principal. The global cap stays as the last-resort memory bound.
 */
describe("oauthStateService — per-connection PKCE quota", () => {
  const OTHER_CONNECTION_ID = "660e8400-e29b-41d4-a716-4466554400ff";
  // Real clock: consumeVerifier keeps its own TTL-on-read check, so pairings
  // minted for the consume assertions must be live in real time.
  const t0 = Date.now();

  it("refuses only the connection at its quota; other connections still mint", () => {
    for (let i = 0; i < PKCE_VERIFIER_MAX_PER_CONNECTION; i += 1) {
      signOAuthState(CONNECTION_ID, undefined, t0);
    }
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION,
    );

    // The next start for the SAME connection is refused with the typed,
    // attributable error (route maps it to 429) — not the global 503 class.
    expect(() => signOAuthState(CONNECTION_ID, undefined, t0)).toThrow(
      PkceVerifierQuotaExceededError,
    );
    expect(() => signOAuthState(CONNECTION_ID, undefined, t0)).toThrow(
      /oauth_state_connection_quota_exceeded/,
    );
    // Refusal is side-effect free: nothing was admitted or evicted.
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION,
    );

    // A DIFFERENT connection is unaffected (the isolation the fix buys).
    const { state } = signOAuthState(OTHER_CONNECTION_ID, undefined, t0);
    expect(state.split(".")).toHaveLength(3);
    expect(pendingVerifierCountForConnection(OTHER_CONNECTION_ID)).toBe(1);
  });

  it("decrements the per-connection index exactly on consume", () => {
    const signed = Array.from({ length: PKCE_VERIFIER_MAX_PER_CONNECTION }, () =>
      signOAuthState(CONNECTION_ID, undefined, t0),
    );
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION,
    );

    const first = signed[0]!;
    const firstNonce = (jwt.decode(first.state) as { nonce: string }).nonce;
    expect(consumeVerifier(firstNonce)).toBe(first.verifier);
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION - 1,
    );

    // The freed slot admits a new start (no drift upward after a consume).
    signOAuthState(CONNECTION_ID, undefined, t0);
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION,
    );

    // Consuming a nonce that never signed cannot drive the index negative.
    expect(consumeVerifier("never-signed")).toBeNull();
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION,
    );
  });

  it("reclaims expired entries before refusing (expiry-reclaim decrements the index)", () => {
    for (let i = 0; i < PKCE_VERIFIER_MAX_PER_CONNECTION; i += 1) {
      signOAuthState(CONNECTION_ID, undefined, t0);
    }
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION,
    );

    // Past the TTL the quota path sweeps the expired head itself, so the
    // connection is NOT pinned by abandoned entries: the new start succeeds
    // and the index reflects exactly one live pairing.
    const afterWindow = t0 + PKCE_VERIFIER_TTL_MS + 1;
    expect(() => signOAuthState(CONNECTION_ID, undefined, afterWindow)).not.toThrow();
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(1);
    expect(pendingVerifierCount()).toBe(1); // the five expired entries are gone
  });

  it("clears the per-connection index in lockstep with the Map (test clear)", () => {
    signOAuthState(CONNECTION_ID, undefined, t0);
    signOAuthState(OTHER_CONNECTION_ID, undefined, t0);
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(1);

    __clearPkceVerifiersForTest();
    expect(pendingVerifierCount()).toBe(0);
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(0);
    expect(pendingVerifierCountForConnection(OTHER_CONNECTION_ID)).toBe(0);
  });

  it("advertises a Retry-After upper bound of one TTL on both typed refusals", () => {
    expect(PKCE_VERIFIER_RETRY_AFTER_SECONDS).toBe(PKCE_VERIFIER_TTL_MS / 1000);
    expect(new PkceVerifierQuotaExceededError().retryAfterSeconds).toBe(
      PKCE_VERIFIER_RETRY_AFTER_SECONDS,
    );
    expect(new PkceVerifierStoreSaturatedError().retryAfterSeconds).toBe(
      PKCE_VERIFIER_RETRY_AFTER_SECONDS,
    );
  });
});

/**
 * Security fix (CONCERNS): the verifier Map must not grow with abandoned
 * OAuth start flows. These tests drive the write path with an explicit clock
 * (no consumeVerifier call for the abandoned entries, no real waiting) and
 * pin the documented cap plus both reclamation paths.
 */
describe("oauthStateService — PKCE verifier Map is memory-bounded", () => {
  const nonceOf = (state: string): string => (jwt.decode(state) as { nonce: string }).nonce;

  beforeEach(() => {
    __clearPkceVerifiersForTest();
  });

  it("reclaims abandoned entries without any consumeVerifier call", () => {
    const t0 = 1_000_000;
    // Distinct ids keep this sweep test independent of the per-connection
    // quota (10 abandoned pairings for ONE connection would hit its quota).
    const abandoned = Array.from({ length: 10 }, (_, i) =>
      signOAuthState(`abandoned-connection-${i}`, undefined, t0),
    );
    expect(pendingVerifierCount()).toBe(10);

    // Past the TTL, 256 fresh writes trigger the periodic head sweep. None of
    // the abandoned flows is ever resumed (no consumeVerifier call), yet all
    // their entries are reclaimed. The fresh writes use DISTINCT connection
    // ids so the per-connection quota does not interfere with this sweep test.
    const afterWindow = t0 + PKCE_VERIFIER_TTL_MS + 1;
    for (let i = 0; i < 256; i += 1) {
      signOAuthState(`sweep-connection-${i}`, undefined, afterWindow);
    }

    for (const signed of abandoned) {
      const nonce = nonceOf(signed.state);
      expect(__pkceVerifiersHasForTest(nonce)).toBe(false);
      // Reclaimed entries fail closed exactly like unknown nonces.
      expect(consumeVerifier(nonce)).toBeNull();
    }
    expect(pendingVerifierCount()).toBe(256); // only the fresh entries remain
    // The expiry reclaim decremented each abandoned connection's index exactly.
    expect(pendingVerifierCountForConnection("abandoned-connection-0")).toBe(0);
    expect(pendingVerifierCountForConnection("sweep-connection-0")).toBe(1);
  });

  it("never exceeds the documented cap and fails closed with the typed error when every entry is live", () => {
    const t0 = 2_000_000;
    // Distinct connection ids: the global cap is the last-resort bound; each
    // connection stays at one outstanding pairing (well under its quota).
    for (let i = 0; i < PKCE_VERIFIER_MAX_ENTRIES; i += 1) {
      signOAuthState(`cap-connection-${i}`, undefined, t0);
      expect(pendingVerifierCount()).toBeLessThanOrEqual(PKCE_VERIFIER_MAX_ENTRIES);
    }
    expect(pendingVerifierCount()).toBe(PKCE_VERIFIER_MAX_ENTRIES);

    // Full of LIVE pairings: the new flow is refused instead of evicting one,
    // and the refusal is the distinguishable global (503) class.
    expect(() => signOAuthState("cap-overflow-connection", undefined, t0)).toThrow(
      PkceVerifierStoreSaturatedError,
    );
    expect(() => signOAuthState("cap-overflow-connection", undefined, t0)).toThrow(
      /oauth_state_store_saturated/,
    );
    expect(pendingVerifierCount()).toBe(PKCE_VERIFIER_MAX_ENTRIES);
  });

  it("reclaims expired head entries at the cap before admitting a new flow", () => {
    const t0 = 3_000_000;
    for (let i = 0; i < PKCE_VERIFIER_MAX_ENTRIES; i += 1) {
      signOAuthState(`cap-expired-${i}`, undefined, t0);
    }
    expect(pendingVerifierCount()).toBe(PKCE_VERIFIER_MAX_ENTRIES);

    // One write past the TTL hits the cap path: its bounded head sweep makes
    // room, so the write SUCCEEDS and the map shrinks back under the cap.
    const afterWindow = t0 + PKCE_VERIFIER_TTL_MS + 1;
    const { state } = signOAuthState("cap-fresh-connection", undefined, afterWindow);
    expect(__pkceVerifiersHasForTest(nonceOf(state))).toBe(true);
    expect(pendingVerifierCount()).toBeLessThan(PKCE_VERIFIER_MAX_ENTRIES);
    // The reclamation decremented the expired connections' indexes in lockstep.
    expect(pendingVerifierCountForConnection("cap-expired-0")).toBe(0);
  });

  it("never evicts an ACTIVE flow while reclaiming abandoned ones", () => {
    // The injected clock drives the WRITE-side sweep only; consumeVerifier
    // keeps its real-clock TTL-on-read semantics unchanged, so the live
    // flow's exp must sit in the real future for the final assertion.
    const t0 = Date.now();
    // Stay within the per-connection quota (4 abandoned + 1 active = 5).
    const abandoned = Array.from({ length: PKCE_VERIFIER_MAX_PER_CONNECTION - 1 }, () =>
      signOAuthState(CONNECTION_ID, undefined, t0),
    );
    // This flow stays inside its TTL when the sweep runs.
    const active = signOAuthState(CONNECTION_ID, undefined, t0 + PKCE_VERIFIER_TTL_MS + 1);
    const activeNonce = nonceOf(active.state);
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(
      PKCE_VERIFIER_MAX_PER_CONNECTION,
    );

    // Past the abandoned TTL but BEFORE the active one's: 256 writes (distinct
    // ids, so the quota is not the trigger) run the periodic sweep, which must
    // stop at the live head frontier.
    const sweepAt = t0 + PKCE_VERIFIER_TTL_MS + 2;
    for (let i = 0; i < 256; i += 1) {
      signOAuthState(`active-sweep-${i}`, undefined, sweepAt);
    }

    for (const signed of abandoned) {
      expect(__pkceVerifiersHasForTest(nonceOf(signed.state))).toBe(false);
    }
    expect(__pkceVerifiersHasForTest(activeNonce)).toBe(true);
    // Only the active pairing remains for this connection — the reclaim
    // decremented the index for each abandoned entry.
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(1);
    // The active flow's exact single-use pairing is untouched.
    expect(consumeVerifier(activeNonce)).toBe(active.verifier);
    expect(consumeVerifier(activeNonce)).toBeNull();
    expect(pendingVerifierCountForConnection(CONNECTION_ID)).toBe(0);
  });
});
