// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// JWT jti revocation store (TEC-03b, D-03) — Redis SET+TTL blacklist.
//
// D-01 locked decision: revocation is a `rev:jti:<jti>` key presence check on
// the shared Redis store. A token whose jti key exists is rejected at every
// enforcement site: `authMiddleware`, plus every direct `verifyToken` caller
// (the auth routes and the OCR route).
//
// The write API IS route-wired through `POST /api/auth/logout` (I61): the route
// re-verifies the caller's Bearer token and revokes that token's OWN jti with
// its REMAINING lifetime (exp - now), so the blacklist entry expires with the
// token instead of lingering for the default TTL. The Phase 180 reviewed-keep
// that left the write API unwired is RETIRED — logout is a security-relevant
// server-side action, not a client-only gesture.
//
// Non-blocking contract (D-03, mirrors invalidateAuthCache in authService.ts):
// every Redis operation is inside try/catch with a `[redis]`-prefixed warn —
// Redis failure must never break auth. When Redis is absent (single-instance
// mode) both functions degrade honestly: isTokenRevoked returns false (token
// passes) and revokeToken answers `{ revoked: false, reason: "redis-unavailable" }`
// instead of reporting a success that did not happen.
//
// Consequence, stated plainly: revocation is effective ONLY where Redis is
// configured (`REDIS_URL`). Without Redis a logged-out token stays valid
// against the API until its JWT exp — and the route's response says so.
//
// The key shape `rev:jti:<jti>` (value "1", TTL EX <ttlSeconds>, default
// SESSION_EXPIRY/1000 = 86400s) is the Phase 124 cross-instance smoke-test
// contract.

import { getRedis } from "./redisService";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";

const REVOCATION_PREFIX = "rev:jti:";

export async function isTokenRevoked(jti: string | undefined): Promise<boolean> {
  if (!jti) return false; // D-04: pre-deploy tokens without jti still verify
  const redis = getRedis();
  if (!redis) return false; // graceful degradation — single-instance mode
  try {
    return (await redis.get(`${REVOCATION_PREFIX}${jti}`)) !== null;
  } catch (err: unknown) {
    logger.warn("[redis] revocation check failed (non-blocking)", {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Honest outcome of a revocation attempt: callers must be able to tell a
 * written revocation from a degraded one. A fixed reason enum — never a Redis
 * error string or topology detail — is the only extra surface.
 */
export type TokenRevocationResult =
  | { revoked: true }
  | { revoked: false; reason: "redis-unavailable" | "redis-error" };

/**
 * @public — the TEC-03b write API, route-wired through POST /api/auth/logout
 * (I61). Writes `rev:jti:<jti>` with the caller-supplied TTL (the route passes
 * the token's remaining lifetime) and reports whether the write landed.
 */
export async function revokeToken(jti: string, ttlSeconds?: number): Promise<TokenRevocationResult> {
  const redis = getRedis();
  if (!redis) return { revoked: false, reason: "redis-unavailable" };
  // Math.max(1, …) is the authoritative clamp: the logout route already clamps
  // its remaining-TTL value, but Redis rejects `EX 0` and a direct caller
  // passing 0 — or a sub-second SESSION_EXPIRY whose Math.floor() default is 0
  // — must not degrade the write to a `redis-error`.
  const ttl = Math.max(1, ttlSeconds ?? Math.floor(getEnv().SESSION_EXPIRY / 1000)); // 86400s default
  try {
    await redis.set(`${REVOCATION_PREFIX}${jti}`, "1", "EX", ttl);
    return { revoked: true };
  } catch (err: unknown) {
    logger.warn("[redis] token revocation failed (non-blocking)", {
      error: err instanceof Error ? err.message : String(err),
    });
    return { revoked: false, reason: "redis-error" };
  }
}
