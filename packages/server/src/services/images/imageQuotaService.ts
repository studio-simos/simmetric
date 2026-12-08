// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-03, D-12) — per-workspace image-byte quota resolution.
 *
 * The quota is CONFIGURED at instance level (`image_quota_mb`, global
 * SystemConfig) and APPLIED per workspace: usage is the integer sum of
 * `sizeBytes` over the workspace's non-deleted rows. `capBytes` is `null`
 * ONLY for an explicitly stored `""`/`0` (unlimited); an unset key resolves
 * the seeded `"1024"` default (1 GiB). This module is the ONE place that maps
 * MB → bytes, so the list route, the submit gate and the persist gate cannot
 * disagree.
 */

import { Prisma } from "@prisma/client";
import prisma from "../../utils/prisma";
import { getSetting } from "../systemConfigService";
import { ImageEngineError } from "./types";

const BYTES_PER_MB = 1024 * 1024;

/** Either the plain client or an interactive-transaction client. */
type ImageQuotaDb = typeof prisma | Prisma.TransactionClient;

export interface ImageQuota {
  /** Integer sum of `sizeBytes` over non-deleted rows of the workspace. */
  usedBytes: number;
  /** Byte cap, or `null` when the admin explicitly chose unlimited. */
  capBytes: number | null;
}

/**
 * Resolve one workspace's used bytes and configured cap.
 *
 * A positive finite MB value becomes `MB × 1024 × 1024`; a stored `""`/`0` is
 * unlimited (`null`). An invalid stored value is treated as unlimited
 * (fail-open) rather than inventing a cap the admin never set.
 *
 * `db` lets the persist gate run the aggregate inside its own transaction
 * client, so the usage it reads is the usage it is about to extend.
 */
export async function resolveImageQuota(
  workspaceId: string,
  db: ImageQuotaDb = prisma,
): Promise<ImageQuota> {
  const setting = await getSetting("image_quota_mb");
  const raw = (setting.value ?? "").trim();

  let capBytes: number | null;
  if (raw === "" || raw === "0") {
    capBytes = null;
  } else {
    const mb = Number(raw);
    capBytes = Number.isFinite(mb) && mb > 0 ? mb * BYTES_PER_MB : null;
  }

  const aggregate = await db.generatedImage.aggregate({
    where: { workspaceId, deletedAt: null },
    _sum: { sizeBytes: true },
  });
  const usedBytes = aggregate._sum.sizeBytes ?? 0;

  return { usedBytes, capBytes };
}

/**
 * D-14 (submit seam) — refuse a request when the workspace is ALREADY at or
 * above its cap. Usage exactly equal to the cap is refused here (a new image
 * of any size would exceed it); the persist gate is the per-image check.
 *
 * Throws the shared typed code so the route answers 400 `image.quota_exceeded`
 * and the composer renders `image.errors.quotaSubmit`. Runs BEFORE the cost
 * hold is reserved, so an at-cap refusal costs nothing (D-25).
 */
export async function assertImageQuotaAtSubmit(workspaceId: string): Promise<void> {
  const { usedBytes, capBytes } = await resolveImageQuota(workspaceId);
  if (capBytes !== null && usedBytes >= capBytes) {
    throw new ImageEngineError(
      "image.quota_exceeded",
      "This workspace has used all its image storage",
    );
  }
}

/**
 * D-14 (persist seam) — does this image still fit?
 *
 * Runs INSIDE the caller's transaction, under
 * `pg_advisory_xact_lock(hashtext(workspaceId))`: the lock is released only
 * when the transaction commits, so the aggregate read here and the
 * `sizeBytes` write that follows cannot interleave with a concurrent winner.
 * The loser of a concurrent pair therefore fails alone and is never charged
 * (T-264-06).
 *
 * Integer byte arithmetic throughout; usage exactly equal to the cap after
 * adding `bytes` is allowed (strictly `>` refuses). An unlimited cap always
 * fits.
 */
export async function imageBytesFit(
  workspaceId: string,
  bytes: number,
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  // `hashtext` yields int4, implicitly cast to the bigint the advisory lock
  // takes. The parameter is bound, never string-interpolated.
  await tx.$queryRawUnsafe("SELECT pg_advisory_xact_lock(hashtext($1))", workspaceId);
  const { usedBytes, capBytes } = await resolveImageQuota(workspaceId, tx);
  if (capBytes === null) return true;
  return usedBytes + bytes <= capBytes;
}
