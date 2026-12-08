// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-03, D-13/D-23) — the daily generated-image retention reaper.
 *
 * When the admin sets a retention window N (days) in Settings → Images, this
 * pg-boss cron (`0 3 * * *`, like the chat-message reaper) soft-deletes images
 * STRICTLY older than N days and purges their bytes. OFF (`""`/non-positive/
 * non-finite) is a no-op: images are kept indefinitely (D-13). Every tick reads
 * `image_retention_days` fresh — no restart is needed after an admin change.
 *
 * The cycle runs OUTSIDE the request tenant ALS. It never derives an
 * organization from ambient context: each row's `organizationId` is the
 * organization `purgeImageBytes` resolves its StorageProvider with (T-264-11),
 * so a purge can never cross organizations.
 *
 * Idempotence and a BOUNDED tombstone sweep:
 *  - the expiry path stamps `deletedAt` with a `deletedAt: null` guard, so a
 *    racing explicit delete wins and a second tick writes nothing;
 *  - on a successful byte purge the row's `storageKey` is cleared in the same
 *    step, so the tombstone-reclaim selection (`deletedAt != null AND
 *    storageKey != null`) stops matching it — every historical tombstone is
 *    attempted at most once;
 *  - a FAILED purge leaves `storageKey` in place so the reclaim pass retries it
 *    on the next tick.
 */

import prisma from "../../utils/prisma";
import { logger } from "../../utils/logger";
import { getSetting } from "../systemConfigService";
import { createQueue, getBoss, schedule } from "../jobQueue";
import { purgeImageBytes } from "./imageBytePurgeJob";

/** pg-boss queue name (underscores, not colons — pg-boss rejects ":"). */
export const IMAGE_RETENTION_QUEUE = "reaper_generated-images";
/** Daily 03:00 UTC, the same cadence as the chat-message retention reaper. */
export const IMAGE_RETENTION_CRON = "0 3 * * *";

const MS_PER_DAY = 86_400_000;

interface RetentionRow {
  id: string;
  organizationId: string;
  storageKey: string | null;
}

/**
 * Run one retention cycle. Returns the number of image rows newly soft-deleted
 * by the retention window (not counting tombstones whose bytes were reclaimed).
 */
export async function runImageRetentionCycle(): Promise<{ purged: number }> {
  // D-13 — read the window every tick. ""/non-numeric/<=0 is OFF.
  const setting = await getSetting("image_retention_days");
  const raw = (setting.value ?? "").trim();
  const days = raw === "" ? Number.NaN : Number(raw);
  if (!Number.isFinite(days) || days <= 0) {
    return { purged: 0 };
  }

  const now = new Date();
  // STRICTLY older: a row exactly N days old is kept (`lt`, not `lte`).
  const cutoff = new Date(now.getTime() - days * MS_PER_DAY);

  let purged = 0;

  const toExpire = await prisma.generatedImage.findMany({
    where: { createdAt: { lt: cutoff }, deletedAt: null },
    select: { id: true, organizationId: true, storageKey: true },
  });

  for (const row of toExpire as RetentionRow[]) {
    // Organization comes from the ROW, never ambient ALS (T-264-11).
    let bytesPurged = false;
    try {
      bytesPurged = await purgeImageBytes(row);
    } catch (err) {
      // Keep storageKey so the tombstone-reclaim pass retries; the row is
      // still retired from the gallery now.
      logger.warn("[image-retention] byte purge failed — will retry via tombstone sweep", {
        imageId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const data: { deletedAt: Date; storageKey?: null } = { deletedAt: now };
    if (bytesPurged) data.storageKey = null;

    const { count } = await prisma.generatedImage.updateMany({
      // The `deletedAt: null` guard makes this idempotent against a racing
      // explicit delete: whoever tombstones first wins, the other writes 0.
      where: { id: row.id, deletedAt: null },
      data,
    });
    if (count > 0) purged += 1;
  }

  // Reclaim bytes for rows ALREADY tombstoned (an explicit gallery delete, or
  // an expiry whose purge failed a previous tick). A successful reclaim clears
  // storageKey so this bounded sweep never revisits the row.
  const toReclaim = await prisma.generatedImage.findMany({
    where: { deletedAt: { not: null }, storageKey: { not: null } },
    select: { id: true, organizationId: true, storageKey: true },
  });

  for (const row of toReclaim as RetentionRow[]) {
    let bytesPurged = false;
    try {
      bytesPurged = await purgeImageBytes(row);
    } catch (err) {
      logger.warn("[image-retention] tombstone byte purge failed — will retry", {
        imageId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    if (!bytesPurged || row.storageKey === null) continue;
    // Clear the reference only when the bytes are actually gone.
    await prisma.generatedImage.updateMany({
      where: { id: row.id, storageKey: row.storageKey },
      data: { storageKey: null },
    });
  }

  if (purged > 0) {
    logger.info("[image-retention] Cycle complete", { purged, retentionDays: days });
  }
  return { purged };
}

/**
 * Register the retention reaper as a pg-boss cron job.
 *
 * Mirrors `initChatMessageReaperScheduler`: `getBoss()` guard (pg-boss offline
 * logs a warning and never blocks boot), `createQueue` BEFORE `schedule`
 * (foreign-key order), `boss.work` iterating the `Job[]` batch, and a
 * catch-and-resolve handler so a failing cycle never triggers a retry storm.
 */
export async function initImageRetentionScheduler(): Promise<void> {
  const boss = getBoss();
  if (!boss) {
    logger.warn("[image-retention] pg-boss unavailable — scheduler offline");
    return;
  }

  await createQueue(IMAGE_RETENTION_QUEUE);
  await schedule(IMAGE_RETENTION_QUEUE, IMAGE_RETENTION_CRON);

  await boss.work(IMAGE_RETENTION_QUEUE, async (jobs) => {
    for (const _job of jobs) {
      try {
        logger.info("[image-retention] Starting retention cycle...");
        const summary = await runImageRetentionCycle();
        logger.info(
          `[image-retention] Cycle complete: ${summary.purged} image(s) purged`,
        );
      } catch (err: unknown) {
        // Resolve (do NOT re-throw): pg-boss would otherwise retry the job and
        // could cause a retry storm.
        logger.error("[image-retention] Retention cycle failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  logger.info(
    `[image-retention] Scheduler registered (pg-boss cron: ${IMAGE_RETENTION_CRON})`,
  );
}
