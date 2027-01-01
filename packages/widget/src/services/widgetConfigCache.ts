// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// 20261014-wrl — widget config cache: single source of truth for the
// `widget:config:{widgetId}` Redis key + the node-local in-memory layer.
//
// PROBLEM this module closes: the widget rate limiters
// (middleware/rateLimit.ts) resolved their per-widget max from the Redis
// config cache ONLY — on cache miss/absence they silently fell back to the
// hardcoded global defaults (5 messages/day + 30 req/min in production) EVEN
// when the DB stored the "no limits" tri-state (sessionLimitPerDay=0 /
// rateLimitPerMinute=0). That key is populated ONLY by /api/config/:widgetId
// page loads and DELETED by every PUT-driven cache-bust, so after an admin
// changed the limits the enforcement kept running against the defaults until
// the next iframe reload — and the 24h rate counters (rl:widget:{id}:{ip})
// accumulated against the stale value regardless.
//
// Consumers:
//   - routes/config.ts — public GET + authenticated cache-bust POST.
//   - middleware/session.ts — warms both cache layers on every validated chat
//     request (it already fetched the config live; now the fetch also feeds
//     the cache, so a bust heals on the FIRST message without a reload).
//   - middleware/rateLimit.ts — limiter max(): Redis → memory → fresh
//     upstream fetch (negative-cached 30s on failure) → global default last.

import { getWidgetConfig } from "./widgetApi";
import { getRedis } from "./redisService";
import { logger } from "../utils/logger";

/** 5 minutes — mirrors the historical routes/config.ts CACHE_TTL_SECONDS;
 * rateLimit.redis.test.ts test 9 pins setex(key, 300, …) — do NOT change
 * without updating that pin. */
const CONFIG_CACHE_TTL_SECONDS = 300;

/** Upstream-failure negative-cache TTL — while the internal server API is
 * failing (404/5xx/network), the limiter retries the fetch at most once per
 * 30s instead of once per request. Redis-off mode cannot persist the marker
 * (documented: single-instance dev mode; the session middleware already
 * performs an upstream fetch per chat request in that mode anyway). */
const NEGATIVE_CACHE_TTL_SECONDS = 30;

/** In-memory layer TTL (node-local — mirrors the old config.ts 5-min map). */
const MEM_TTL_MS = 5 * 60 * 1000;

interface MemoryEntry {
  data: any;
  expiresAt: number;
}

const memCache = new Map<string, MemoryEntry>();

function configRedisKey(widgetId: string): string {
  return `widget:config:${widgetId}`;
}

function negativeRedisKey(widgetId: string): string {
  return `widget:config:nf:${widgetId}`;
}

/** Redis-only GET — never touches the upstream API. Returns undefined on
 * miss, parse failure, or when Redis is unavailable (graceful degradation
 * per redisService D-02). */
export async function peekCachedConfig(widgetId: string): Promise<any | undefined> {
  const redis = getRedis();
  if (!redis) return undefined;
  try {
    const cached = await redis.get(configRedisKey(widgetId));
    return cached ? JSON.parse(cached) : undefined;
  } catch {
    return undefined;
  }
}

/** Node-local memory peek. Self-cleaning: an expired entry is dropped. */
export function peekMemoryConfig(widgetId: string): any | undefined {
  const entry = memCache.get(widgetId);
  if (entry && entry.expiresAt > Date.now()) return entry.data;
  if (entry) memCache.delete(widgetId);
  return undefined;
}

function forgetMemoryConfig(widgetId: string): void {
  memCache.delete(widgetId);
}

/** Persist an already-fetched config payload to BOTH cache layers (Redis
 * setex + node-local memory). Strictly best-effort: a cache-write failure
 * must never fail the caller's request path. */
export async function cacheConfig(widgetId: string, config: any): Promise<void> {
  if (!config) return;
  memCache.set(widgetId, { data: config, expiresAt: Date.now() + MEM_TTL_MS });
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.setex(configRedisKey(widgetId), CONFIG_CACHE_TTL_SECONDS, JSON.stringify(config));
  } catch {
    // Redis write failed — the memory layer stays warm for this node
  }
}

/** Fetch the config from the internal server API and populate both cache
 * layers with the payload. THROWS on upstream failure — the config route
 * maps 404/402/error statuses itself; the limiter path must NOT use this
 * directly (see resolveConfigForLimiter for the catch-and-default variant).
 *
 * Quick 261117-fqz: the cache is keyed by widget ONLY, so a cache hit cannot
 * enforce the visitor origin — the uncached loader route (GET /:widgetId) is
 * the authoritative config gate. `visitorOrigin` is forwarded on the upstream
 * fetch when known; the default-null arm keeps the one-argument call sites
 * (rate limiters) byte-identical. */
export async function loadWidgetConfigCached(
  widgetId: string,
  visitorOrigin: string | null = null,
): Promise<any> {
  const config =
    visitorOrigin === null
      ? await getWidgetConfig(widgetId)
      : await getWidgetConfig(widgetId, visitorOrigin);
  await cacheConfig(widgetId, config);
  return config;
}

/** Limiter-grade resolution: Redis → memory → fresh upstream fetch (with a
 * 30s negative cache on failure) → null when nothing is resolvable. The
 * caller (rateLimit.ts) applies the tri-state translation
 * (0 = unlimited, positive int = custom, null/absent = global default). */
export async function resolveConfigForLimiter(widgetId: string): Promise<any | null> {
  const hit = (await peekCachedConfig(widgetId)) ?? peekMemoryConfig(widgetId);
  if (hit) return hit;

  const redis = getRedis();
  if (redis) {
    try {
      if (await redis.get(negativeRedisKey(widgetId))) return null;
    } catch {
      // negative-marker read failed — attempt the upstream fetch anyway
    }
  }

  try {
    const config = await loadWidgetConfigCached(widgetId);
    return config ?? null;
  } catch (err: any) {
    if (redis) {
      try {
        await redis.setex(negativeRedisKey(widgetId), NEGATIVE_CACHE_TTL_SECONDS, "1");
      } catch {
        // best-effort marker — never fail the request path
      }
    }
    logger.warn("[widget-config] cache-miss refresh failed — using global defaults for this resolution", {
      widgetId,
      status: err?.response?.status,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** Remove every express-rate-limit Redis counter key for the widget
 * (`rl:widget:{widgetId}:*` — the prefix + keyGenerator contract of
 * middleware/rateLimit.ts). Returns the number of keys removed. Used by the
 * cache-bust endpoint so a LOOSENED limit unpins visitors whose 24h counters
 * were accumulated against a stale config (al-volo semantics). Note: Redis
 * SCAN is O(keyspace) per call in the worst case — the pattern is scoped to
 * one widgetId and busts are admin-frequency, so this is acceptable. */
async function clearRateLimitCounters(widgetId: string): Promise<number> {
  const redis = getRedis();
  if (!redis) return 0;
  const pattern = `rl:widget:${widgetId}:*`;
  let removed = 0;
  try {
    // Audit fix: the per-widget burst limiter key is exactly
    // `rl:widget:<widgetId>` (chatKeyGenerator returns `widget:<id>`, no
    // trailing segment) — the wildcard pattern only matched the composite
    // per-visitor keys (`rl:widget:<id>:<ip|session>`). Delete the exact key
    // too so a loosened limit also clears the burst bucket.
    removed += Number(await redis.del(`rl:widget:${widgetId}`));
    let cursor = "0";
    do {
      const [next, batch] = (await redis.scan(cursor, "MATCH", pattern, "COUNT", 200)) as unknown as [
        string,
        string[],
      ];
      cursor = String(next);
      if (batch.length > 0) {
        removed += Number(await redis.del(...batch));
      }
    } while (cursor !== "0" && cursor !== "");
  } catch (err) {
    logger.warn("[widget-config] rate-counter clear failed", {
      widgetId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  return removed;
}

/** Cache-bust: drop the Redis config key + the failed-refresh negative
 * marker + the node-local memory entry, AND clear the widget's rate-limit
 * counters. Returns the number of counter keys removed (observability only —
 * the WID-04 response shape { busted, widgetId } is unchanged). */
export async function bustWidgetConfig(widgetId: string): Promise<number> {
  forgetMemoryConfig(widgetId);
  const redis = getRedis();
  if (redis) {
    try {
      await redis.del(configRedisKey(widgetId));
    } catch {
      // best-effort — the scan/clear below is reported independently
    }
    try {
      await redis.del(negativeRedisKey(widgetId));
    } catch {
      // best-effort
    }
  }
  return clearRateLimitCounters(widgetId);
}