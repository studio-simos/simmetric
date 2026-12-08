// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-03, D-10/D-23) — asynchronous image-byte purge.
 *
 * The gallery delete soft-deletes the row synchronously (quota frees at once)
 * and ENQUEUES the byte removal: the request path never unlinks (same rule as
 * 263 D-05). The worker re-reads the row to resolve its `organizationId` — a
 * pg-boss job runs OUTSIDE the request tenant ALS, so the organization must
 * come from the row, never from ambient context — and deletes the storage key
 * through the tenant-aware StorageProvider (localfs and S3 alike).
 *
 * Idempotent by construction: a missing row, a null `storageKey`, or a key the
 * provider no longer holds each resolves to a no-op. A provider failure is
 * re-thrown so pg-boss retries; the daily tombstone sweep (Plan 264-03) is the
 * operational backstop.
 */

import prisma from "../../utils/prisma";
import { logger } from "../../utils/logger";
import { createQueue, getBoss } from "../jobQueue";
import { getStorageProvider } from "../storageProvider";

/** THE single definition of the byte-purge queue name (imageGallery imports it). */
export const IMAGE_BYTE_PURGE_QUEUE = "purge_generated-image";

export interface ImageBytePurgeRow {
  organizationId: string;
  storageKey: string | null;
}

/**
 * Delete one image's bytes through the row's tenant provider.
 *
 * Returns `true` only when the key is VERIFIED gone; `false` when the row has
 * no key (already purged — a no-op). The storage providers' `delete()` is
 * best-effort and swallows non-404 failures, so success is confirmed with
 * `exists()`; a key still present is RE-THROWN so the pg-boss job fails and is
 * retried, and the row keeps its `storageKey` for the daily tombstone sweep
 * (Plan 264-03) to reclaim. A swallowed provider error is never success.
 */
export async function purgeImageBytes(row: ImageBytePurgeRow): Promise<boolean> {
  if (!row.storageKey) return false;
  const provider = await getStorageProvider(row.organizationId);
  await provider.delete(row.storageKey);
  if (await provider.exists(row.storageKey)) {
    throw new Error(
      `[image-byte-purge] storage key still present after delete: ${row.storageKey}`,
    );
  }
  return true;
}

/**
 * Register the `purge_generated-image` consumer. Awaited at boot next to
 * `initImageGenerationScheduler()`; null-guards `getBoss()` internally (an
 * offline pg-boss logs a warning and never blocks boot).
 */
export async function initImageBytePurgeWorker(): Promise<void> {
  const boss = getBoss();
  if (!boss) {
    logger.warn("[image-byte-purge] pg-boss unavailable — byte purge offline");
    return;
  }

  // Pitfall 7: the queue must exist before work()/send() reference it.
  await createQueue(IMAGE_BYTE_PURGE_QUEUE);
  await boss.work(IMAGE_BYTE_PURGE_QUEUE, async (jobs) => {
    for (const job of jobs) {
      const data = job.data as { imageId?: unknown } | null;
      const imageId = typeof data?.imageId === "string" ? data.imageId : null;
      if (!imageId) continue;
      try {
        const row = await prisma.generatedImage.findFirst({
          where: { id: imageId },
          select: { id: true, organizationId: true, storageKey: true },
        });
        if (row) {
          const purged = await purgeImageBytes(row);
          if (purged) {
            // The key is gone: clear the reference so the daily tombstone
            // sweep stops re-selecting this row (bounded purge).
            await prisma.generatedImage.updateMany({
              where: { id: imageId, storageKey: row.storageKey },
              data: { storageKey: null },
            });
          }
        }
      } catch (err) {
        // Leave the job for pg-boss to retry; the sweep is the backstop.
        logger.warn("[image-byte-purge] job failed — left for retry", {
          imageId,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    }
  });

  logger.info(
    `[image-byte-purge] consumer registered (queue ${IMAGE_BYTE_PURGE_QUEUE})`,
  );
}
