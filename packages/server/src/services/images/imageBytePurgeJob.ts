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
 * provider no longer holds each resolves to a no-op. The handler catches and
 * RESOLVES so a failed purge never becomes a retry storm.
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
 * Returns `true` when a provider delete was attempted successfully; `false`
 * when there was nothing to delete or the provider rejected it. A rejection is
 * logged and swallowed — the row is already tombstoned and the quota already
 * freed, so a purge failure is operational, not a request failure.
 */
export async function purgeImageBytes(row: ImageBytePurgeRow): Promise<boolean> {
  if (!row.storageKey) return false;
  try {
    const provider = await getStorageProvider(row.organizationId);
    await provider.delete(row.storageKey);
    return true;
  } catch (err) {
    logger.warn("[image-byte-purge] storage delete failed", {
      organizationId: row.organizationId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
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
          select: { organizationId: true, storageKey: true },
        });
        if (row) await purgeImageBytes(row);
      } catch (err) {
        logger.warn("[image-byte-purge] job failed — resolving without retry", {
          imageId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  logger.info(
    `[image-byte-purge] consumer registered (queue ${IMAGE_BYTE_PURGE_QUEUE})`,
  );
}
