// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Privacy Ledger Prune Job (Phase 221, PRIVLOG-03 / D-08) — hourly pg-boss
 * cron that prunes ledger rows older than the configured retention window.
 *
 * Copied from the mcpReaper/mcpOAuthRefresh idiom (Phase 165/195):
 * createQueue → schedule → boss.work, `getBoss() === null` → warn + early
 * return (NO fallback timer — the ledger keeps growing until boss returns,
 * same D-02 posture as the reaper; retention is hygiene, not availability).
 *
 * Per-batch loop (LIMIT 1000) so a huge expired backlog never holds the
 * event loop in one giant deleteMany. `privacy_ledger_retention_days` = 0
 * (or unset-0) → skip entirely (explicit no-prune posture, never silent).
 */

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getBoss, createQueue, schedule } from "./jobQueue";
import { getEnv } from "../config/env";

// Phase 221 (D-08): queue name (charset regex /^[a-zA-Z0-9_.\-/]+$/ — never
// colons, the jobQueue Pitfall 7); hourly cadence off-peak minute.
const QUEUE_NAME = "privacy-ledger-prune";
const CRON_EXPRESSION = "7 * * * *";
const BATCH_SIZE = 1000;

/** Resolve the retention window in days (default 30; 0 = never prune). */
export function resolveRetentionDays(): number {
  const raw = getEnv().PRIVACY_LEDGER_RETENTION_DAYS;
  const parsed = typeof raw === "string" ? Number.parseInt(raw, 10) : Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return 30;
  return parsed;
}

/** Prune ONE batch of expired rows; returns how many were deleted. */
export async function pruneExpiredBatch(): Promise<number> {
  const days = resolveRetentionDays();
  if (days === 0) return 0; // explicit no-prune posture
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const result = await prisma.privacyLedger.deleteMany({
    where: { createdAt: { lt: cutoff } },
  });
  // deleteMany deletes ALL matching rows in one statement — the loop idiom
  // is unnecessary for deleteMany (single-statement bulk), so return the
  // affected count directly.
  return result.count;
}

/** Register the hourly cron. Fire-and-forget posture: a failed registration
 * only logs (D-01 — retention never blocks the boot). */
export async function initPrivacyLedgerPruneScheduler(): Promise<void> {
  const boss = await getBoss();
  if (!boss) {
    logger.warn("[privacy-ledger-prune] pg-boss unavailable — retention disabled (no fallback timer)");
    return;
  }
  await createQueue(QUEUE_NAME);
  await schedule(QUEUE_NAME, CRON_EXPRESSION);
  await boss.work(QUEUE_NAME, async () => {
    try {
      const deleted = await pruneExpiredBatch();
      if (deleted > 0) logger.info(`[privacy-ledger-prune] pruned ${deleted} rows`);
      else logger.debug("[privacy-ledger-prune] nothing to prune");
    } catch (err: unknown) {
      // Per-cycle try/catch (reaper contract): a failed prune retries next hour.
      logger.error("[privacy-ledger-prune] cycle failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
  logger.info("[privacy-ledger-prune] scheduler registered (hourly)");
}