// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The ONE cross-instance invalidation bus for per-process caches.
 *
 * A cache owner declares a topic and registers a private clearer with
 * `onCacheInvalidation(topic, clear)`. A write path clears its own cache and
 * calls `publishCacheInvalidation(topic)`: the payload carries the topic NAME
 * only, never data — a peer that receives it drops its cache and the next
 * read reloads from Postgres, so the caches can never disagree on content,
 * only on when they last read it.
 *
 * Fire-and-forget: pub/sub delivery is not guaranteed. A message published
 * while a subscriber is reconnecting (or before a replica has served its first
 * cached read) is lost, so the per-cache TTL remains the fallback.
 *
 * Without `REDIS_URL` nothing changes: `getRedis()` returns null, the publish
 * is a no-op and the local clear is the whole mechanism — the single-instance
 * behaviour is byte-identical to the one this bus adds to.
 *
 * Subscriber lifecycle mirrors `activeRunRegistry.ts`: a `duplicate()`
 * connection (ioredis enters subscriber mode and cannot issue regular
 * commands on it), created lazily and at most once per process, no `.unref()`,
 * no `shutdownSequence` teardown (because `gracefulShutdown` ends with
 * `process.exit(0)`), and a test-only reset that disconnects.
 */

import type Redis from "ioredis";

import { logger } from "../utils/logger";
import { getRedis } from "./redisService";

/** One shared channel; the topic discriminates which cache to drop. */
export const CACHE_INVALIDATION_CHANNEL = "cache:invalidate";

/** Drops the caller's local cache. It MUST NOT publish. */
export type CacheInvalidationHandler = () => void;

/**
 * Topic -> handlers. A topic becomes valid exactly when a handler is
 * registered for it: an unknown topic is a silent no-op, so an unrelated
 * publisher cannot reach an arbitrary code path.
 */
const handlers = new Map<string, Set<CacheInvalidationHandler>>();

let subscriber: Redis | null = null;
let subscriberAttempted = false;

/**
 * Reads `{ topic }` defensively: a malformed or foreign payload must not
 * throw, and only a non-empty string topic is dispatched.
 */
function parseCacheInvalidationMessage(message: string): string | null {
  try {
    const parsed: unknown = JSON.parse(message);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const topic = (parsed as Record<string, unknown>)["topic"];
    return typeof topic === "string" && topic !== "" ? topic : null;
  } catch {
    return null;
  }
}

/**
 * Runs every handler for the topic inside its own try/catch: a handler
 * exception must never escape into the ioredis event emitter.
 */
function dispatchCacheInvalidation(topic: string): void {
  const registered = handlers.get(topic);
  if (!registered) return;
  for (const handler of registered) {
    try {
      handler();
    } catch (err: unknown) {
      logger.warn("[cacheInvalidationBus] handler failed", {
        topic,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Registers a local clearer for a topic. Pure in-memory: importing this
 * module never opens a connection, and the registration survives the test
 * reset (it happens at module load).
 */
export function onCacheInvalidation(topic: string, handler: CacheInvalidationHandler): void {
  const registered = handlers.get(topic);
  if (registered) {
    registered.add(handler);
    return;
  }
  handlers.set(topic, new Set([handler]));
}

/**
 * Creates the process-wide subscriber, once.
 *
 * It is called from the cache-read miss path (a cache can only be warm after
 * a read, so listening must be in place before the first population) and from
 * the publish path (a replica that only receives writes must listen too).
 */
export function ensureCacheInvalidationSubscriber(): void {
  if (subscriberAttempted) return;
  subscriberAttempted = true;

  const redis = getRedis();
  // `duplicate` is checked because several test harnesses mock this service
  // with a command-only shape; an incomplete mock must degrade, not throw.
  if (!redis || typeof redis.duplicate !== "function") return;

  try {
    const created = redis.duplicate();
    created.on("message", (channel: string, message: string) => {
      if (channel !== CACHE_INVALIDATION_CHANNEL) return;
      const topic = parseCacheInvalidationMessage(message);
      if (topic === null) return;
      dispatchCacheInvalidation(topic);
    });
    created.on("error", (err: Error) => {
      logger.error("[cacheInvalidationBus] subscriber error", { error: err.message });
    });
    // Fire-and-forget like the SSE relay and the abort bus: a failed subscribe
    // leaves the local path intact and is bounded by the per-cache TTL.
    void created.subscribe(CACHE_INVALIDATION_CHANNEL).catch((err: unknown) => {
      logger.warn("[cacheInvalidationBus] subscriber subscribe failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    subscriber = created;
  } catch (err: unknown) {
    logger.error("[cacheInvalidationBus] subscriber creation failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Publishes one topic-only invalidation. Returns `void` by design: an admin
 * write must never fail or wait because Redis is absent, slow or unreachable.
 * The caller clears its local cache FIRST, so the publish is purely additive.
 */
export function publishCacheInvalidation(topic: string): void {
  ensureCacheInvalidationSubscriber();

  const redis = getRedis();
  if (!redis) return;

  void redis
    .publish(CACHE_INVALIDATION_CHANNEL, JSON.stringify({ topic }))
    .catch((err: unknown) => {
      logger.warn("[cacheInvalidationBus] publish failed", {
        topic,
        error: err instanceof Error ? err.message : String(err),
      });
    });
}

/**
 * TEST ONLY. Drops the subscriber so a stubbed client can be installed.
 * The handler map is deliberately NOT cleared: registrations happen at module
 * load and must survive a per-test reset.
 */
export function __resetCacheInvalidationBusForTest(): void {
  subscriber?.disconnect();
  subscriber = null;
  subscriberAttempted = false;
}
