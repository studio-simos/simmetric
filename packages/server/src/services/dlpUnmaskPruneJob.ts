// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * DLP Unmask Prune Job (Phase 248, CORE-02 / UNMASK-05, D-20).
 *
 * Gives `dlp_unmask_events` a lifetime. The audit table carries PII-adjacent
 * metadata (actorUserId, placeholder names, document ids): without retention
 * it is a growing store, so a prune is a privacy control, not an optimisation.
 *
 * Retention contract (D-20), deliberately NOT the `chat_message_retention_days`
 * posture:
 *   - one GLOBAL key: `DLP_UNMASK_RETENTION_DAYS` (DB > ENV > default);
 *   - unset / `""` (the CONFIG_DEFAULTS sentinel) / non-numeric → 365;
 *   - anything below the absolute floor 90 → 90, INCLUDING 0 and negatives.
 *
 * There is NO off switch. A `0 = never` branch would let a typo disable the
 * only privacy control on this table — the one thing this job exists to
 * prevent. Both constants come from `@simmetric-chat/shared` so the server
 * clamp and the settings panel's `min` can never disagree.
 *
 * Per-batch loop (LIMIT 1000): a huge expired backlog must never become one
 * giant `deleteMany` that holds the event loop (T-248-11). The selection is
 * always bounded by a `createdAt` lower bound — no unbounded delete exists.
 *
 * NO HISTORICAL BACKFILL (D-05): the job only deletes rows older than the
 * current window and never creates one.
 */

import { parseUnmaskRetentionDays } from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getSetting } from "./systemConfigService";
import { getBoss, createQueue, schedule } from "./jobQueue";

const BATCH_SIZE = 1000;
const MS_PER_DAY = 86_400_000;

// Phase 248 (D-20): queue name (charset regex — pg-boss rejects colons,
// jobQueue Pitfall 7); hourly cadence at an off-peak minute, offset from the
// ledger prune's :07 so the two hourly deletes never start together.
const QUEUE_NAME = "dlp-unmask-prune";
const CRON_EXPRESSION = "17 * * * *";

// DOCUMENTED CROSS-ORG EXCEPTION (the chatMessageReaperJob comment block):
// this prune applies ONE global retention policy to every org's audit rows.
// It runs OUTSIDE the request ALS, so the scoped extension skips it and the
// delete is not silently narrowed to one org. Per-tenant retention VALUES are
// not a surface here — the key is global by contract.

/**
 * Resolve the effective retention window in days.
 *
 * Reads the config EVERY tick (never at registration) so an admin change is
 * honoured without a restart — the `chatMessageReaperJob` per-tick contract.
 * The value is normalized here, not at the write seam alone: a row written
 * before the seam existed (or by a direct DB edit) still cannot escape the
 * floor.
 */
export async function resolveUnmaskRetentionDays(): Promise<number> {
  const setting = await getSetting("DLP_UNMASK_RETENTION_DAYS");
  const raw = setting.value ?? "";
  // One shared parser with the write seam: canonical digits only, floor 90,
  // ceiling 3650, empty/non-numeric → 365. `getSetting` already resolved
  // DB > ENV > default, so this is the effective window, not a second cascade.
  const days = parseUnmaskRetentionDays(raw);
  if (String(days) !== raw.trim()) {
    logger.warn("[dlp-unmask-prune] retention value normalized", {
      value: raw,
      appliedDays: days,
    });
  }
  return days;
}

/**
 * Prune ONE batch of expired rows; returns how many were deleted.
 *
 * Selects at most BATCH_SIZE ids (oldest first) inside the retention window's
 * lower bound, then deletes ONLY those ids — the id-scoped `deleteMany` keeps
 * the statement's blast radius equal to the selection (T-248-11).
 */
export async function pruneExpiredBatch(): Promise<number> {
  const days = await resolveUnmaskRetentionDays();
  // Defense in depth: the resolver is bounded, but an invalid cutoff must
  // never silently turn the prune into a no-op or a malformed Prisma filter.
  const cutoffMs = Date.now() - days * MS_PER_DAY;
  if (!Number.isFinite(cutoffMs) || Math.abs(cutoffMs) > 8.64e15) {
    logger.error("[dlp-unmask-prune] computed retention cutoff is out of range — skipping this tick", {
      days,
      cutoffMs,
    });
    return 0;
  }
  const cutoff = new Date(cutoffMs);

  const expired = await prisma.dlpUnmaskEvent.findMany({
    where: { createdAt: { lt: cutoff } },
    select: { id: true },
    take: BATCH_SIZE,
    orderBy: { createdAt: "asc" },
  });

  if (expired.length === 0) return 0;

  const ids = expired.map((row) => row.id);
  const result = await prisma.dlpUnmaskEvent.deleteMany({
    where: { id: { in: ids } },
  });
  return result.count;
}

/**
 * Prune up to `maxBatches` batches per tick; returns the total deleted.
 *
 * Stops at the first empty batch (backlog drained) or when the bound is
 * reached (tick-length bound), whichever comes first. The bound is what keeps
 * a pathological backlog from turning one cron tick into an unbounded loop.
 */
export async function pruneAllBatches(maxBatches = 10): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < maxBatches; i++) {
    const batch = await pruneExpiredBatch();
    deleted += batch;
    if (batch === 0) break;
  }
  return deleted;
}

/**
 * Register the hourly prune as a pg-boss cron job.
 *
 * Mirrors `privacyLedgerPruneJob.initPrivacyLedgerPruneScheduler`:
 * `createQueue` (the queue must exist before the schedule references it —
 * Pitfall 1) → `schedule` → `boss.work`. Each call null-guards `getBoss()`.
 *
 * Graceful degradation (D-20): when pg-boss is unavailable the scheduler
 * warns and returns — there is NO fallback timer. The audit rows keep
 * accumulating until pg-boss returns; retention deferred is not retention
 * lost, and an in-process interval would double-prune across instances.
 *
 * The worker's per-cycle try/catch resolves after logging: a failed prune
 * retries next hour instead of triggering a pg-boss retry storm. It calls
 * `pruneAllBatches`, which re-reads the config every tick.
 */
export async function initDlpUnmaskPruneScheduler(): Promise<void> {
  const boss = await getBoss();
  if (!boss) {
    logger.warn("[dlp-unmask-prune] pg-boss unavailable — retention disabled (no fallback timer)");
    return;
  }

  await createQueue(QUEUE_NAME);
  await schedule(QUEUE_NAME, CRON_EXPRESSION);
  await boss.work(QUEUE_NAME, async () => {
    try {
      const deleted = await pruneAllBatches();
      if (deleted > 0) logger.info(`[dlp-unmask-prune] pruned ${deleted} rows`);
      else logger.debug("[dlp-unmask-prune] nothing to prune");
    } catch (err: unknown) {
      // Per-cycle try/catch (reaper contract): a failed prune retries next
      // hour; re-throwing would make pg-boss retry and could storm.
      logger.error("[dlp-unmask-prune] cycle failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
  logger.info("[dlp-unmask-prune] scheduler registered (hourly)");
}
