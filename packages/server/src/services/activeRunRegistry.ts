// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 10 fix — registry of streaming runs, keyed by chatId.
 *
 * The chat stream creates an AbortController and aborts it on `req.close`.
 * Behind nginx that close does not reach the server until it writes, so a
 * stop pressed during token generation never fires. The frontend now calls an
 * explicit stop route; this registry is what that route aborts.
 *
 * The map itself stays in-process (it holds live controllers, which cannot
 * leave the process). Scaling step 1 of the multi-instance plan adds a Redis
 * bus on top: the replica that receives the stop publishes `run:abort:<chatId>`
 * and the replica that OWNS the run aborts it when its subscriber relays the
 * message. Without `REDIS_URL` nothing changes — `getRedis()` returns null, no
 * subscriber exists and the local map is the whole mechanism, byte-identical
 * to the single-instance behaviour it replaces.
 *
 * A stale entry is harmless — aborting an already-finished controller is a
 * no-op, and the next run for the same chat overwrites it.
 */

import type Redis from "ioredis";

import { logger } from "../utils/logger";
import { getRedis } from "./redisService";

/** Channel family: one channel per chat, the payload carries the owner. */
const ABORT_CHANNEL_PREFIX = "run:abort:";

/** What a stop request achieved. */
type AbortOutcome =
  /** This replica held the run and aborted it. */
  | "aborted"
  /** The stop was published for the replica that may hold the run. */
  | "relayed"
  /** No local run and no bus: nobody can be holding it. */
  | "none";

interface ActiveRun {
  controller: AbortController;
  /** The run's owner; a stop from another user must not abort it. */
  userId: string;
}

const runs = new Map<string, ActiveRun>();

/* ------------------------------------------------------------------ */
/*  Cross-instance abort bus                                          */
/* ------------------------------------------------------------------ */

let abortSubscriber: Redis | null = null;
let abortSubscriberAttempted = false;

/**
 * The owner check is the security boundary in both paths: a message naming a
 * different user is ignored exactly as a local stop from a different user is.
 */
function abortLocalRun(chatId: string, userId: string): boolean {
  const current = runs.get(chatId);
  if (!current) return false;
  if (current.userId !== userId) return false;
  current.controller.abort();
  return true;
}

/** Reads `{ userId }` defensively: an unrelated publisher must not throw. */
function parseAbortMessage(message: string): string | null {
  try {
    const parsed: unknown = JSON.parse(message);
    if (typeof parsed !== "object" || parsed === null) return null;
    const userId = (parsed as Record<string, unknown>)["userId"];
    return typeof userId === "string" && userId !== "" ? userId : null;
  } catch {
    return null;
  }
}

/**
 * Creates the process-wide pattern subscriber, once.
 *
 * It is called from `registerActiveRun`, not from the first stop: a replica
 * can only be asked to stop a run it is already running, so listening must be
 * in place before the run exists. The duplicate connection is mandatory —
 * ioredis enters subscriber mode on `psubscribe()` and cannot issue regular
 * commands on that connection (same constraint as the SSE relay).
 */
function ensureAbortSubscriber(): void {
  if (abortSubscriberAttempted) return;
  abortSubscriberAttempted = true;

  const redis = getRedis();
  // `duplicate` is checked because several test harnesses mock this service
  // with a command-only shape; an incomplete mock must degrade, not throw.
  if (!redis || typeof redis.duplicate !== "function") return;

  try {
    const subscriber = redis.duplicate();
    subscriber.on("pmessage", (_pattern: string, channel: string, message: string) => {
      if (!channel.startsWith(ABORT_CHANNEL_PREFIX)) return;
      const chatId = channel.slice(ABORT_CHANNEL_PREFIX.length);
      const userId = parseAbortMessage(message);
      if (userId === null) return;
      if (!abortLocalRun(chatId, userId)) return;
      logger.info("[activeRunRegistry] run aborted by another instance's stop", { chatId });
    });
    subscriber.on("error", (err: Error) => {
      logger.error("[activeRunRegistry] abort subscriber error", { error: err.message });
    });
    // Fire-and-forget like the SSE relay: a failed subscribe leaves the local
    // path intact and is bounded by the next process start.
    void subscriber.psubscribe(`${ABORT_CHANNEL_PREFIX}*`).catch((err: unknown) => {
      logger.warn("[activeRunRegistry] abort subscriber subscribe failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
    abortSubscriber = subscriber;
  } catch (err: unknown) {
    logger.error("[activeRunRegistry] abort subscriber creation failed", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Publishes a stop for the replica that holds the run. Returns whether a bus
 * was available; whether ANY replica actually held the run is unknowable
 * through pub/sub, which is why the caller treats "relayed" as accepted, not
 * as "aborted".
 */
function publishAbort(chatId: string, userId: string): boolean {
  const redis = getRedis();
  if (!redis) return false;

  // The publisher must be listening too: a stop routed to the owning replica
  // is answered locally, but this replica may be the owner of a different run
  // and a subscriber already created here keeps the pattern warm.
  ensureAbortSubscriber();

  // The publisher's own subscriber receives its own message; `abortLocalRun`
  // finds nothing (this path is only reached after a local miss) so the echo
  // is a no-op rather than a double abort.
  void redis
    .publish(`${ABORT_CHANNEL_PREFIX}${chatId}`, JSON.stringify({ userId }))
    .catch((err: Error) => {
      logger.warn("[activeRunRegistry] abort publish failed", {
        error: err.message,
        chatId,
      });
    });
  return true;
}

/* ------------------------------------------------------------------ */
/*  Public API                                                        */
/* ------------------------------------------------------------------ */

export function registerActiveRun(
  chatId: string,
  userId: string,
  controller: AbortController,
): void {
  runs.set(chatId, { controller, userId });
  ensureAbortSubscriber();
}

export function unregisterActiveRun(
  chatId: string,
  controller: AbortController,
): void {
  const current = runs.get(chatId);
  if (current && current.controller === controller) runs.delete(chatId);
}

/** Local only: aborts the run held by THIS process. */
export function abortActiveRun(chatId: string, userId: string): boolean {
  return abortLocalRun(chatId, userId);
}

/**
 * The stop route's entry point: local abort first (fast path, and the only
 * path without Redis), then the bus so the replica that actually holds the run
 * is reached.
 */
export function requestActiveRunAbort(chatId: string, userId: string): AbortOutcome {
  if (abortActiveRun(chatId, userId)) return "aborted";
  return publishAbort(chatId, userId) ? "relayed" : "none";
}

/** TEST ONLY. Also drops the subscriber so a stubbed client can be installed. */
export function __clearActiveRunsForTest(): void {
  runs.clear();
  abortSubscriber?.disconnect();
  abortSubscriber = null;
  abortSubscriberAttempted = false;
}
