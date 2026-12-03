// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Cached origin union for the widget CORS middleware (CONCERNS perf finding).
 *
 * `widgetCors` only needs the boolean "is this Origin in the union of every
 * active widget's allowedOrigins" — not per-widget rows. That union is read
 * once and memoized here instead of running a full-table
 * `prisma.widget.findMany` + one JSON.parse per row on every request
 * (preflights included).
 *
 * Freshness:
 *  - synchronous invalidation on every widget write (create/update/soft-delete
 *    call `invalidateWidgetOriginCache()`) clears this process's union and
 *    publishes a `widget-origins` topic on the `cache:invalidate` bus; peers
 *    clear on receipt, so a removed origin stops being allowed immediately
 *    when Redis is configured;
 *  - a 60s TTL as the outer bound for a missed message (and the whole
 *    mechanism in a single-instance deployment: without Redis the in-process
 *    TTL is unchanged, mirroring dlpPatternService).
 *
 * Failure semantics: a DB error rejects — it is NEVER cached, so the next
 * request retries — and the caller (widgetCors) fails closed as before.
 *
 * Parsing: `allowedOrigins` is parsed by `widgetOriginMatch.parseAllowedOrigins`
 * — the SAME parser the per-widget enforcement point uses — so the union and
 * the per-widget check can never disagree on normalization.
 *
 * A malformed blob on one row is skipped (`kind: "malformed"` contributes
 * nothing to the union) so it cannot hide the origins of every other row. The
 * session-path consequence of a malformed blob is enforced by `decideOrigin`
 * at the per-widget enforcement point, never by this union: `widgetCors` only
 * answers "is this origin allowed by ANY active widget", which is a different
 * question from "may this widget serve this request".
 */

import prisma from "../utils/prisma";
import { parseAllowedOrigins } from "./widgetOriginMatch";
import {
  ensureCacheInvalidationSubscriber,
  onCacheInvalidation,
  publishCacheInvalidation,
} from "./cacheInvalidationBus";

/** Safety-net TTL. Invalidation on write is the primary freshness path. */
const ORIGIN_CACHE_TTL_MS = 60_000;

/** Wire topic for the cross-instance invalidation bus (topic name only). */
const WIDGET_ORIGIN_CACHE_TOPIC = "widget-origins";

type OriginCacheEntry = {
  origins: ReadonlySet<string>;
  loadedAt: number;
};

let cache: OriginCacheEntry | null = null;
/** Single-flight slot: concurrent misses share one DB read (no stampede). */
let inFlight: Promise<ReadonlySet<string>> | null = null;
/** Bumped on invalidation so an in-flight read started before a write cannot
 *  repopulate the cache with a pre-write union. */
let generation = 0;

async function loadOriginUnion(): Promise<ReadonlySet<string>> {
  const widgets = await prisma.widget.findMany({
    where: { deletedAt: null, isActive: true },
    select: { allowedOrigins: true },
  });

  const union = new Set<string>();
  for (const widget of widgets) {
    // A malformed allowedOrigins blob on one widget must not hide the origins
    // of every other widget (same per-row tolerance as before): the shared
    // parser returns a discriminated result and never throws. Only a
    // "configured" row contributes; "unconfigured" and "malformed" are skipped.
    const parsed = parseAllowedOrigins(widget.allowedOrigins);
    if (parsed.kind !== "configured") continue;
    for (const origin of parsed.origins) union.add(origin);
  }
  return union;
}

/** The union of allowedOrigins across active, non-deleted widgets. */
export async function getAllowedWidgetOrigins(): Promise<ReadonlySet<string>> {
  if (cache && Date.now() - cache.loadedAt < ORIGIN_CACHE_TTL_MS) {
    return cache.origins;
  }

  // The cache can only be warm after a read, so install the subscriber before
  // the first population (mirrors registerActiveRun). Idempotent; a no-op
  // without Redis.
  ensureCacheInvalidationSubscriber();

  if (inFlight) return inFlight;

  const startedAtGeneration = generation;
  const flight: Promise<ReadonlySet<string>> = (async () => {
    const origins = await loadOriginUnion();
    // Invalidated while this read was in flight → do not repopulate with a
    // union that may predate the write. The awaiting requests still get the
    // (possibly pre-write) result, which is no staler than their own start.
    if (startedAtGeneration === generation) {
      cache = { origins, loadedAt: Date.now() };
    }
    return origins;
  })();

  inFlight = flight;
  const clear = (): void => {
    // Identity check: a newer flight started after an invalidation must not
    // be cleared by this one settling late.
    if (inFlight === flight) inFlight = null;
  };
  flight.then(clear, clear);

  return flight;
}

/**
 * Drop the cached union — local only.
 *
 * This is the handler registered on the invalidation bus, so it MUST NOT
 * publish: a received message would republish and the replicas would loop
 * forever. The exported `invalidateWidgetOriginCache()` is the writer-facing
 * entry point.
 */
function clearLocalOriginCache(): void {
  cache = null;
  inFlight = null;
  generation += 1;
}

/**
 * Drop the cached union. Called synchronously after every widget write
 * (create/update/soft-delete) so an origin change takes effect immediately
 * in this process; the publish then tells peers to drop theirs.
 *
 * The local clear runs FIRST so a Redis problem can never block or delay the
 * write. Without Redis, the local clear is the whole mechanism, byte-identical
 * to the single-instance behaviour it replaces.
 */
export function invalidateWidgetOriginCache(): void {
  clearLocalOriginCache();
  publishCacheInvalidation(WIDGET_ORIGIN_CACHE_TOPIC);
}

// A topic becomes valid exactly when a handler is registered for it. The
// registered handler MUST be the private clearer — registering the exported
// invalidator would republish on every received message (infinite loop).
onCacheInvalidation(WIDGET_ORIGIN_CACHE_TOPIC, clearLocalOriginCache);
