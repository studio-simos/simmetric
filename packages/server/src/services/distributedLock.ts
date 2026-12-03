// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Distributed lock service (TEC-03d, D-04) — redlock-based replacement for the
 * Phase 104-03 hand-rolled SET NX EX + Lua lock, extracted from
 * backupSchedulerService.ts.
 *
 * Phase 180 dead-code sweep: the backup-mutex half of this module
 * (acquireBackupMutex / releaseBackupMutex / acquireRedisLock /
 * releaseRedisLock) was REMOVED — its importers moved to the enterprise
 * plugin with the Phase 146 backup extraction, and the enterprise package
 * carries its own createBackupMutex implementation. Only
 * withDistributedLock survives (used by the wiki page lock, the connector
 * session lock and the MCP OAuth refresh lock; exercised directly by
 * scripts/smoke-multi-instance.ts and the unit tests) plus the getRedlock()
 * singleton it depends on. The reapers are pg-boss cron jobs and hold no
 * distributed lock.
 *
 * Heartbeat (OQ3 / T-121-06):
 *  - Real callers use withDistributedLock → redlock.using() auto-extension.
 *
 * T-121-07 (Pitfall 6): with retryCount 0, ResourceLockedError is EXPECTED on
 * every contended acquire — the redlock "error" listener ignores it and logs
 * only non-busy errors, so no warning storm.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import Redlock, { ResourceLockedError, ExecutionError } from "redlock";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { getInstanceId } from "../utils/instanceId";
import { getRedis } from "./redisService";

/**
 * Redlock 5.0.0-beta.2 surfaces a CONTENDED acquire (retryCount 0) as an
 * `ExecutionError` whose per-attempt stats' `votesAgainst` carry the
 * underlying `ResourceLockedError` — the classic error type is only thrown
 * inside `_attemptOperationOnClient` and then aggregated into the
 * ExecutionError. A ResourceLockedError vote means the operation was applied
 * to 0 resources because ANOTHER instance holds the lock — the skip contract.
 * A connection failure surfaces as a different error class and MUST rethrow.
 * (Phase 124-01 smoke-multi-instance A3 uncovered the gap: the Phase 121 unit
 * tests mocked redlock and never exercised the real ExecutionError path.)
 */
async function isResourceLocked(err: unknown): Promise<boolean> {
  if (err instanceof ResourceLockedError) return true;
  if (err instanceof ExecutionError && Array.isArray(err.attempts) && err.attempts.length > 0) {
    const stats = await Promise.all(err.attempts);
    return (
      stats.length > 0 &&
      stats.every(
        (st) =>
          st.votesAgainst.size > 0 &&
          [...st.votesAgainst.values()].every((e) => e instanceof ResourceLockedError),
      )
    );
  }
  return false;
}

// ─── Redlock singleton ───────────────────────────────────────────────────────

let redlockInstance: Redlock | null = null;
let redlockInitAttempted = false;

/**
 * Lazy singleton Redlock over the shared getRedis() connection. Returns null
 * when Redis is absent (graceful degradation — callers fall back to
 * in-process/PG behavior). retryCount 0 = skip-on-busy, no queueing (D-04).
 * Intentionally not exported — internal dependency of withDistributedLock
 * (Phase 180 sweep).
 */
function getRedlock(): Redlock | null {
  if (redlockInitAttempted) return redlockInstance;
  redlockInitAttempted = true;

  const redis = getRedis();
  if (!redis) return null;

  const instance = new Redlock([redis], {
    driftFactor: 0.01,
    retryCount: 0,
    retryDelay: 200,
    retryJitter: 200,
    automaticExtensionThreshold: 500,
  });

  // T-121-07 (Pitfall 6): ResourceLockedError is EXPECTED with retryCount 0
  // and must not be logged as a warning storm; everything else is logged.
  instance.on("error", (err: Error) => {
    if (err instanceof ResourceLockedError) return;
    logger.warn("[distributed-lock] redlock error", { error: err.message });
  });

  redlockInstance = instance;
  return redlockInstance;
}

/**
 * The DECLARATIVE truth about Redis (D-02): `getRedis() === null` conflates
 * "REDIS_URL absent" with "the client could not be constructed"
 * (`redisService.ts:36-39` vs `:66-71`), so it cannot distinguish a
 * single-instance deployment from a configured-but-unusable one. `REDIS_URL`
 * is the single source for that distinction. Read lazily — `getEnv()` is a
 * cached parse and is safe in every suite (the global Jest `setupEnv` runs
 * first).
 */
function redisConfigured(): boolean {
  return Boolean(getEnv().REDIS_URL);
}

/** Retry cadence for `withExclusiveLock` (redlock's own retry loop). */
const EXCLUSIVE_RETRY_DELAY_MS = 150;
const EXCLUSIVE_RETRY_JITTER_MS = 50;

/** How many redlock retries approximate `waitMs` of waiting. */
function retriesFor(waitMs: number): number {
  const perAttempt = EXCLUSIVE_RETRY_DELAY_MS + EXCLUSIVE_RETRY_JITTER_MS / 2;
  return Math.max(1, Math.ceil(waitMs / perAttempt));
}

/**
 * Marker around a routine failure. `redlock.using()` rejects for BOTH "could
 * not acquire" and "the routine threw", and those two must never be confused:
 * the acquire failure falls back to a local run, while a routine failure has to
 * propagate. Without the marker the fallback would execute the protected write
 * a SECOND time — the exact double-commit the lock exists to prevent.
 */
class LockedRoutineError extends Error {
  readonly original: unknown;

  constructor(original: unknown) {
    super("the locked routine failed");
    this.name = "LockedRoutineError";
    this.original = original;
  }
}

/**
 * The namespace part of a lock resource ("connector:session", "wiki:repo"), for
 * logs. The resource's trailing segments identify the row being worked on — a
 * platform user id can be personally identifying — so they never reach a log
 * line; the caller already knows which subsystem it is in.
 */
function resourceNamespace(resource: string): string {
  return resource.split(":").slice(0, 2).join(":");
}

// ─── Acquisition-order assertion (LOCK-06 / D-12) ────────────────────────────
//
// D-12 asks for a documented lock order asserted ONLY outside production.
// The literal D-12 sequence "wiki → MCP refresh → session" describes a
// CONCEPTUAL risk hierarchy, not the acquisition order: the only nestable
// production pair is
//
//   `connector:session` (outer, messageRouter's `withSessionLock`)
//     ⊃ `mcp:refresh`   (inner, a connector turn's MCP tool call that hits a
//                        401 → `withConnectionLock` → `withMcpRefreshLock`)
//
// `wiki:repo` nests with neither, so it is deliberately UNRANKED and never
// participates. Encoding the literal sequence would fire on every legitimate
// connector turn that refreshes a token. Owner-ratified 2026-11-18; the
// conceptual hierarchy stays documented in `docs/SCALING.md` §2.
//
// Cost: production pays ONE boolean check per acquisition and allocates no
// tracking state — `heldLockNamespaces.run` is never reached and no Set is
// built (D-12).

const LOCK_NAMESPACE_RANK: Readonly<Record<string, number>> = {
  "connector:session": 0,
  "mcp:refresh": 1,
};

/** The acquisition context inherited by nested lock acquisitions. */
const heldLockNamespaces = new AsyncLocalStorage<ReadonlySet<string>>();

/** Shared empty context — never mutated (every acquisition copies it). */
const EMPTY_HELD_NAMESPACES: ReadonlySet<string> = new Set<string>();

/** Production never pays for the order assertion (D-12). */
export function isLockOrderEnabled(nodeEnv: string): boolean {
  return nodeEnv !== "production";
}

/**
 * The `held → next` pair when acquiring `next` inside `held` inverts (or
 * repeats) the documented order, otherwise null. An UNRANKED namespace on
 * either side — notably `wiki:repo` — never participates. An EQUAL rank is a
 * violation because redlock is not reentrant: nesting the same namespace would
 * self-deadlock.
 */
export function findLockOrderViolation(held: ReadonlySet<string>, next: string): string | null {
  const nextRank = LOCK_NAMESPACE_RANK[next];
  if (nextRank === undefined) return null;
  for (const namespace of held) {
    const heldRank = LOCK_NAMESPACE_RANK[namespace];
    if (heldRank !== undefined && heldRank >= nextRank) {
      return `${namespace} → ${next}`;
    }
  }
  return null;
}

/**
 * Run `routine` inside the tracking context. Reached ONLY when
 * `isLockOrderEnabled` — in production this function never executes.
 */
function runWithOrderTracking<T>(resource: string, routine: () => Promise<T>): Promise<T> {
  const namespace = resourceNamespace(resource);
  const held = heldLockNamespaces.getStore() ?? EMPTY_HELD_NAMESPACES;
  const order = findLockOrderViolation(held, namespace);
  if (order) logger.error("[distributed-lock] lock order violated", { order });
  const nextHeld = new Set(held);
  nextHeld.add(namespace);
  return heldLockNamespaces.run(nextHeld, () => routine());
}

/**
 * The mutually exclusive ways one `withExclusiveLock` call can end (D-08).
 * Exactly one is emitted per call, as a structured log line — the LOCK-04
 * "metric": no registry, no HTTP surface, no EventLog row.
 */
export type LockOutcome =
  | "acquired"
  | "local-single-instance"
  | "contended-local"
  | "contended-fail"
  | "unavailable-local"
  | "unavailable-fail"
  | "lease-lost"
  | "routine-failed";

/**
 * Emit the one LOCK-04 log line for this call: the five fixed fields `lock`
 * (namespace only), `posture`, `outcome`, `waitMs`, `instanceId`. Info for the
 * healthy outcomes, warn for every degradation or failure. The resource's
 * trailing segments can identify a row (a platform user id is personally
 * identifying), so only the namespace is ever logged (T-249-06).
 */
function recordLockOutcome(
  resource: string,
  posture: LockPosture,
  outcome: LockOutcome,
  waitMs: number,
): void {
  const meta = {
    lock: resourceNamespace(resource),
    posture,
    outcome,
    waitMs,
    instanceId: getInstanceId(),
  };
  const message = `[distributed-lock] ${outcome}`;
  if (outcome === "acquired" || outcome === "local-single-instance") {
    logger.info(message, meta);
  } else {
    logger.warn(message, meta);
  }
}

/**
 * Thrown when the lease could not be RELEASED after the locked routine already
 * ran (LOCK-02 / D-13). `redlock.using()` releases in a `finally` AFTER the
 * routine returned, so the release error is indistinguishable by type from a
 * failed acquire — only the `routineStarted` marker separates them. The
 * protected write has happened: this error means the exclusion was lost, never
 * that the routine can be retried here. Carries the resource NAMESPACE only,
 * like every other lock log line.
 */
export class LockLeaseLostError extends Error {
  readonly lock: string;

  constructor(namespace: string) {
    super("the lock lease was lost after the routine ran");
    this.name = "LockLeaseLostError";
    this.lock = namespace;
  }
}

/**
 * What the caller does when a peer DEMONSTRABLY holds the lock (contention
 * proven by `isResourceLocked`). Only the caller knows whether two concurrent
 * executions merely duplicate work or destroy state.
 */
export type LockPosture = "fail-closed" | "run-local";

/**
 * What the caller does when Redis is CONFIGURED but no lease could be built —
 * the client/lease is absent or the call failed before any peer was proven to
 * be active. Orthogonal to `posture`: this axis never decides contention.
 */
export type UnavailablePolicy = "run" | "fail";

/** D-05: whole seconds, floor 1, ceiling 30, derived from the call site's wait. */
function retryAfterSecondsFor(waitMs: number): number {
  return Math.min(30, Math.max(1, Math.ceil(waitMs / 1000)));
}

/**
 * Thrown instead of running the routine when the caller declared
 * `posture: "fail-closed"` and a PEER replica is proven to hold the lock.
 * Reserved for operations whose concurrent execution destroys state rather
 * than merely duplicating work — a refresh that rotates a credential is the
 * case this exists for. `retryAfterSeconds` is the D-05 hint the HTTP layer
 * forwards as `Retry-After`.
 */
export class DistributedLockBusyError extends Error {
  readonly lock: string;
  readonly retryAfterSeconds: number;

  constructor(resource: string, waitMs: number) {
    super("another replica holds the lock");
    this.name = "DistributedLockBusyError";
    this.lock = resource;
    this.retryAfterSeconds = retryAfterSecondsFor(waitMs);
  }
}

/**
 * Thrown instead of running the routine when Redis is configured but no lease
 * was available and the caller declared `onUnavailable: "fail"` (D-02). This is
 * an ABSENCE of coordination, not proven contention: no peer is known to be
 * doing anything, which is why it is a distinct error class and not a
 * `DistributedLockBusyError`. Carries the resource NAMESPACE only (T-249-05).
 */
export class LockUnavailableError extends Error {
  readonly lock: string;
  readonly retryAfterSeconds: number;

  constructor(resource: string, waitMs: number) {
    super("the distributed lock service is unavailable");
    this.name = "LockUnavailableError";
    this.lock = resourceNamespace(resource);
    this.retryAfterSeconds = retryAfterSecondsFor(waitMs);
  }
}

/**
 * True for both lock-COORDINATION failures (D-04): the route layer rethrows
 * these without duplicating the 409/503 status logic that lives in the
 * catch-all error handler.
 */
export function isLockCoordinationError(err: unknown): boolean {
  return err instanceof DistributedLockBusyError || err instanceof LockUnavailableError;
}

interface ExclusiveLockOptions {
  /**
   * Proven contention (a peer holds the lock): "fail-closed" throws
   * `DistributedLockBusyError`; "run-local" runs the routine locally.
   */
  readonly posture: LockPosture;
  /**
   * Configured-but-no-lease (no client, or the call failed before any peer was
   * proven): "fail" throws `LockUnavailableError`; "run" runs locally.
   */
  readonly onUnavailable: UnavailablePolicy;
}

/**
 * Run `routine` under a distributed lock on `resource`, WAITING for a
 * contended lock instead of skipping it.
 *
 * `withDistributedLock` answers "is anyone else doing this right now?" — the
 * right question for a reaper tick. The write-path locks (`withPageLock` on
 * wiki pages, `withSessionLock` on connector sessions) ask a different one:
 * "let me do this alone, and let the other replica finish first". Skipping
 * there would either drop a user's message or corrupt a page, so they need the
 * exclusion without the skip contract.
 *
 * Two ORTHOGONAL axes, both required at the type level (LOCK-01 / D-01):
 *   - `posture` decides PROVEN contention — a peer demonstrably holds the lock.
 *     "fail-closed" throws `DistributedLockBusyError`; "run-local" runs the
 *     routine locally and logs why.
 *   - `onUnavailable` decides the configured-but-no-lease case — Redis is
 *     declared but no client/lease could be built. "fail" throws
 *     `LockUnavailableError`; "run" runs locally.
 * `onUnavailable` never decides contention, and `posture` never decides
 * unavailability. `fail-closed` + `onUnavailable: "run"` is legal but no call
 * site uses it.
 *
 * With `REDIS_URL` unset the deployment is single-instance (D-02): the routine
 * always runs locally regardless of `onUnavailable`, because there is no peer
 * to coordinate with. Availability is preserved only for the call sites that
 * declare it — the others fail closed, so a Redis outage cannot silently
 * unsynchronize a destructive write.
 * `durationMs` bounds recovery, not the routine: redlock extends the lease
 * while the routine runs.
 */
export async function withExclusiveLock<T>(
  resource: string,
  durationMs: number,
  routine: () => Promise<T>,
  waitMs: number,
  options: ExclusiveLockOptions,
): Promise<T> {
  // Computed ONCE per acquisition: in production this is the only cost of the
  // order assertion (D-12) — no Set is allocated and `run()` is never reached.
  const orderChecking = isLockOrderEnabled(getEnv().NODE_ENV);
  const runRoutine = (): Promise<T> =>
    orderChecking ? runWithOrderTracking(resource, routine) : routine();

  const redlock = getRedlock();
  if (!redlock) {
    // Configured-but-no-client (D-02): the replicas exist and the caller asked
    // to fail, so an absent lease is an error — not a single-instance run.
    if (redisConfigured() && options.onUnavailable === "fail") {
      recordLockOutcome(resource, options.posture, "unavailable-fail", waitMs);
      throw new LockUnavailableError(resourceNamespace(resource), waitMs);
    }
    // REDIS_URL absent → single-instance deployment; `onUnavailable` does not
    // apply. Also the (test-only) configured-client-absent + "run" case.
    recordLockOutcome(resource, options.posture, "local-single-instance", waitMs);
    return runRoutine();
  }

  // Set BEFORE invoking the routine, outside redlock's callback: this is the
  // only signal that separates "could not take the lock" (safe to run
  // locally) from "the routine already ran and the lease RELEASE then failed"
  // (must never run again). The outcome is captured inside the wrapper too,
  // because redlock's `finally` release can replace the routine's own error
  // with the release error (Pitfall 3).
  let routineStarted = false;
  let routineOutcome: { ok: true; value: T } | { ok: false; err: unknown } | undefined;

  try {
    const value = await redlock.using(
      [resource],
      durationMs,
      {
        retryCount: retriesFor(waitMs),
        retryDelay: EXCLUSIVE_RETRY_DELAY_MS,
        retryJitter: EXCLUSIVE_RETRY_JITTER_MS,
      },
      async () => {
        routineStarted = true;
        try {
          const routineValue = await runRoutine();
          routineOutcome = { ok: true, value: routineValue };
          return routineValue;
        } catch (routineErr: unknown) {
          routineOutcome = { ok: false, err: routineErr };
          // Tag it: the catch below must not mistake this for "could not take
          // the lock" and re-run the write outside it.
          throw new LockedRoutineError(routineErr);
        }
      },
    );
    recordLockOutcome(resource, options.posture, "acquired", waitMs);
    return value;
  } catch (err: unknown) {
    if (err instanceof LockedRoutineError) {
      recordLockOutcome(resource, options.posture, "routine-failed", waitMs);
      throw err.original;
    }

    // The routine already started: redlock's `finally` released the lease
    // AFTER it ran, and that release is what rejected. The write has happened
    // and must never be repeated. When the routine had failed as well, the
    // release error replaced our marker — recover the routine's own error
    // from the capture instead of masking it (D-13).
    if (routineStarted) {
      if (routineOutcome && !routineOutcome.ok) {
        recordLockOutcome(resource, options.posture, "routine-failed", waitMs);
        throw routineOutcome.err;
      }
      recordLockOutcome(resource, options.posture, "lease-lost", waitMs);
      throw new LockLeaseLostError(resourceNamespace(resource));
    }

    const contended = await isResourceLocked(err);
    // Proven contention is governed by `posture` ALONE — `onUnavailable` must
    // never decide it (an outage is not evidence that a peer is mid-operation).
    if (contended) {
      if (options.posture === "fail-closed") {
        recordLockOutcome(resource, options.posture, "contended-fail", waitMs);
        throw new DistributedLockBusyError(resourceNamespace(resource), waitMs);
      }
      // "run-local": the in-process half of each caller's lock still holds
      // within this replica. The resource is logged by NAMESPACE only: its
      // trailing segments can carry a platform user id.
      recordLockOutcome(resource, options.posture, "contended-local", waitMs);
      return runRoutine();
    }

    // Not contention: no lease could be obtained (Redis unreachable, auth,
    // an unexpected failure). No peer is proven to be doing anything, so
    // `onUnavailable` decides whether the caller may degrade.
    if (options.onUnavailable === "fail") {
      recordLockOutcome(resource, options.posture, "unavailable-fail", waitMs);
      throw new LockUnavailableError(resourceNamespace(resource), waitMs);
    }

    recordLockOutcome(resource, options.posture, "unavailable-local", waitMs);
    return runRoutine();
  }
}

/**
 * Run `routine` under a distributed lock on `resource` for `durationMs`.
 * Returns null ONLY on ResourceLockedError (another instance holds the lock —
 * skip). When Redis is absent, runs the routine locally (the caller's
 * isRunning / PG fallbacks stay authoritative).
 *
 * Uses redlock.using() — auto-extension heartbeat (Pitfall 2): while the
 * routine runs, redlock extends the lock and sets the AbortSignal on
 * extension failure.
 */
export async function withDistributedLock<T>(
  resource: string,
  durationMs: number,
  routine: (signal: AbortSignal & { error?: Error }) => Promise<T>,
): Promise<T | null> {
  const redlock = getRedlock();
  if (!redlock) {
    // Local run — no distributed lock available. The caller's own guards
    // (isRunning, PG mutex) remain authoritative in single-instance mode.
    return routine({ aborted: false } as AbortSignal & { error?: Error });
  }
  try {
    return await redlock.using([resource], durationMs, { retryCount: 0 }, routine);
  } catch (err: unknown) {
    // T-121-07: retryCount 0 makes a contended acquire throw ExecutionError
    // (with the ResourceLockedError inside attempts[].stats.votesAgainst).
    // Both map to the documented "skip — another instance holds the lock"
    // null contract. Any other error rethrows.
    if (await isResourceLocked(err)) return null;
    throw err;
  }
}
