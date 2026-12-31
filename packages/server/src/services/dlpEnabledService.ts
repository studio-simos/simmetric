// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 291 (DLP-02, D-05/D-07): the single per-request resolver for
 * DLP_ENABLED. It reads the global row through getSetting and applies the
 * shared truth table (resolveDlpEnabledValue) — never a second inline parse.
 *
 * Lives in its own module (not systemConfigService) because ~178 server test
 * files partially mock systemConfigService and would lose a new export.
 *
 * Failure posture is fail-safe toward masking: when the config read throws,
 * a metadata-only warn is logged (code + error class only — never the value,
 * the error message or a secret) and the wrapper returns true so a config
 * failure never blocks the turn and never silently disables masking.
 *
 * The chat-secret reveal gate is a fail-CLOSED authorization check, so it
 * uses `isDlpEnabledStrict()` instead: a config read failure propagates and
 * the reveal predicate/route denies (`false` / 500) rather than treating an
 * unknown DLP_ENABLED value as enabled.
 */

import { resolveDlpEnabledValue } from "@simmetric-chat/shared";
import { getSetting } from "./systemConfigService";
import { logger } from "../utils/logger";
import { describeBoundaryError } from "../utils/boundaryError";

/**
 * Strict resolver: applies the shared truth table and lets a config read
 * failure propagate (no fail-open `true`). For fail-closed gates only.
 */
export async function isDlpEnabledStrict(): Promise<boolean> {
  return resolveDlpEnabledValue((await getSetting("DLP_ENABLED")).value);
}

export async function isDlpEnabled(): Promise<boolean> {
  try {
    return await isDlpEnabledStrict();
  } catch (err: unknown) {
    logger.warn("[dlp] DLP_ENABLED read failed — treating as enabled", {
      boundary: describeBoundaryError("dlp.enabled_read", err),
    });
    return true;
  }
}
