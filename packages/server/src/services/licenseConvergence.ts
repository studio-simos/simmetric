// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Scaling step 6 — instance-license convergence across replicas.
 *
 * `getLicenseInfo()`, `isFeatureEnabled()` and `getFeatureLimit()` are
 * SYNCHRONOUS and read an in-process cache, and they must stay that way: every
 * request's RBAC/limit path calls them. So the cache cannot move to Redis — only
 * its INVALIDATION can.
 *
 * The admin routes (`PUT`/`DELETE /api/license/instance`) apply the change to
 * the replica that served the request and stamp a version key. Every replica
 * probes that key on a slow timer and, when it moved, re-derives its own cache
 * with the SAME sequence the delete arm uses — `rebuildLicenseFromEnv()` then
 * `resolveInstanceLicenseFromDB()` — because a bare resolve cannot undo a
 * license that disappeared (the resolver's "nothing found" arm deliberately
 * leaves the cache untouched).
 *
 * Why a timer instead of pub/sub: the message would be instantaneous but
 * losable — a replica that reconnects after the publish stays wrong until
 * restart. One GET every 30s per replica cannot miss a change, costs nothing
 * measurable, and needs no connection lifecycle. Without `REDIS_URL` there is
 * one replica, the route already applied the change in-process, and this module
 * does nothing at all.
 */

import { randomUUID } from "node:crypto";

import { logger } from "../utils/logger";
import { getRedis } from "./redisService";
import { rebuildLicenseFromEnv } from "./licenseService";
import { resolveInstanceLicenseFromDB } from "./pluginLicenseService";

/** The invalidation signal: its VALUE changes when an admin writes a license. */
const LICENSE_VERSION_KEY = "license:instance:version";

/** Slow on purpose — a license change is a rare, human-triggered event. */
const POLL_INTERVAL_MS = 30_000;

let timer: ReturnType<typeof setInterval> | null = null;

/**
 * The version this process has already applied. Seeded by `markLicenseChanged`
 * on the writing replica so the route's own apply is not repeated by the next
 * poll.
 */
let lastSeenVersion: string | null = null;

/**
 * Records that the instance license changed. Called by the admin routes AFTER
 * they applied it locally. No-op without Redis: there is nobody to tell.
 */
export async function markLicenseChanged(): Promise<void> {
  const redis = getRedis();
  if (!redis) return;

  const version = randomUUID();
  try {
    await redis.set(LICENSE_VERSION_KEY, version);
    // Our cache already reflects this change; do not re-apply it on the next
    // poll.
    lastSeenVersion = version;
  } catch (err: unknown) {
    // The local replica is already correct; peers stay stale until the next
    // successful write. Same posture as every other optional-Redis path.
    logger.warn("[license] could not publish the license change", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Re-derives this process's cached license from storage. This is the sequence
 * a peer must run: a license REMOVED on another replica cannot be undone by
 * `resolveInstanceLicenseFromDB()` alone, which leaves the cache untouched when
 * it finds nothing.
 */
async function applyFromStorage(): Promise<void> {
  rebuildLicenseFromEnv();
  await resolveInstanceLicenseFromDB();
}

async function pollLicenseVersion(): Promise<void> {
  const redis = getRedis();
  if (!redis) return;

  try {
    const version = await redis.get(LICENSE_VERSION_KEY);
    // No key yet = no admin change has ever been published through this code
    // path; leave the boot-derived cache alone.
    if (version === null || version === lastSeenVersion) return;

    lastSeenVersion = version;
    await applyFromStorage();
    logger.info("[license] instance license re-applied — another replica changed it", {
      version,
    });
  } catch (err: unknown) {
    logger.warn("[license] license convergence poll failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Arms the convergence probe. Idempotent, and a no-op without Redis.
 * `unref()` keeps the timer from holding a shutting-down (or Jest) process
 * open.
 */
export function startLicenseConvergence(): void {
  if (timer) return;
  if (!getRedis()) {
    logger.info("[license] REDIS_URL not set — license convergence disabled (single instance)");
    return;
  }

  timer = setInterval(() => {
    void pollLicenseVersion();
  }, POLL_INTERVAL_MS);
  timer.unref?.();
  logger.info("[license] license convergence probing started", { intervalMs: POLL_INTERVAL_MS });
}

/** Stop the probe (graceful shutdown / tests). */
export function stopLicenseConvergence(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

/** TEST ONLY: forget the applied version and the timer. */
export function __resetLicenseConvergenceForTest(): void {
  stopLicenseConvergence();
  lastSeenVersion = null;
}
