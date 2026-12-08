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

import prisma from "../../utils/prisma";
import { getSetting } from "../systemConfigService";

const BYTES_PER_MB = 1024 * 1024;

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
 */
export async function resolveImageQuota(workspaceId: string): Promise<ImageQuota> {
  const setting = await getSetting("image_quota_mb");
  const raw = (setting.value ?? "").trim();

  let capBytes: number | null;
  if (raw === "" || raw === "0") {
    capBytes = null;
  } else {
    const mb = Number(raw);
    capBytes = Number.isFinite(mb) && mb > 0 ? mb * BYTES_PER_MB : null;
  }

  const aggregate = await prisma.generatedImage.aggregate({
    where: { workspaceId, deletedAt: null },
    _sum: { sizeBytes: true },
  });
  const usedBytes = aggregate._sum.sizeBytes ?? 0;

  return { usedBytes, capBytes };
}
