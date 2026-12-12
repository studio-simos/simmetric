// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { CostResolutionInput } from "@simmetric-chat/shared";
import { describeBoundaryError } from "../utils/boundaryError";
import { logger } from "../utils/logger";

/**
 * Phase 26 (F-01b, D-04/D-05) — read the two raw cost-resolution settings the
 * seam hands to the provider.
 *
 * Lives in its own leaf module, NOT in `costEnforcementSeam.ts`: the seam
 * stays byte-for-byte unchanged at the Phase 18 contract (D-04), and this
 * reader has a disjoint concern (settings I/O vs enforcement posture).
 * `ENV > Redis > SystemConfig`, the cache and org scoping stay core-owned by
 * delegating to `getSetting`; the provider receives the raw strings and never
 * reads the store itself.
 *
 * The settings service pulls in the Prisma-backed store, so it is imported
 * LAZILY: importing this module must not construct that client.
 */
export async function readCostResolutionInput(): Promise<CostResolutionInput> {
  const { getSetting } = await import("./systemConfigService");
  try {
    const [tiersRaw, presetRaw] = await Promise.all([
      getSetting("QUOTA_COST_TIERS").then((entry) => String(entry?.value ?? "")),
      getSetting("QUOTA_COST_EUR_DEFAULT").then((entry) => String(entry?.value ?? "")),
    ]);
    return { tiersRaw, presetRaw };
  } catch (err: unknown) {
    // D-05: a settings/Redis outage must not turn upload, OCR or embedding
    // into a 500 — fail open to the "not configured" sentinels. One warn,
    // through the Phase 18 boundary idiom: stable code + error class only,
    // never a setting value or the raw provider/driver message.
    logger.warn(
      `[cost-quota] cost resolution settings read failed — fail-open: ${describeBoundaryError("cost_resolution_settings_failed", err)}`,
    );
    return { tiersRaw: "", presetRaw: "" };
  }
}
