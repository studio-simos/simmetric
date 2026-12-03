// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 255 (LANG-01/LANG-03, D-05/D-07/D-13) — instance UI-language policy
 * service.
 *
 * Reads resolve `UI_LANGUAGES_ENABLED` (CSV) and `UI_DEFAULT_LANGUAGE` through
 * the generic DB > ENV > default tier and hand both raw strings to the shared
 * fail-open resolver, so the stored/ENV value is interpreted exactly like the
 * frontend interprets the public payload. Writes store the two global rows
 * sequentially (no transaction — a mixed pair is clamped by the resolver on
 * read, never fatal) and invalidate the global config cache per key so the
 * change is visible without a reboot.
 */

import {
  formatUiLanguageCsv,
  resolveUiLanguagePolicy,
  type ResolvedUiLanguagePolicy,
} from "@simmetric-chat/shared";
import {
  getSetting,
  invalidateGlobalConfigCache,
  upsertSystemConfigRow,
} from "./systemConfigService";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

/**
 * Resolve the effective policy from the config cascade. Module-private:
 * `safeGetUiLanguagePolicy` is its only caller, and knip reports exports
 * consumed only inside their defining file as dead.
 */
async function getUiLanguagePolicy(): Promise<ResolvedUiLanguagePolicy> {
  const [enabled, fallback] = await Promise.all([
    getSetting("UI_LANGUAGES_ENABLED"),
    getSetting("UI_DEFAULT_LANGUAGE"),
  ]);
  return resolveUiLanguagePolicy(enabled.value, fallback.value);
}

/**
 * Fail-open wrapper for the public seam: an unreadable config must still serve
 * `auth-config` (criterion 3). A read failure logs a warning and resolves to
 * all 8 codes with "it".
 */
export async function safeGetUiLanguagePolicy(): Promise<ResolvedUiLanguagePolicy> {
  try {
    return await getUiLanguagePolicy();
  } catch (err: unknown) {
    logger.warn("[config] UI language policy unreadable — serving fail-open", {
      error: err instanceof Error ? err.message : String(err),
    });
    return resolveUiLanguagePolicy("", "");
  }
}

/**
 * Persist the whole policy to the two global rows and return the resolved echo.
 * Writes are sequential by design (no atomicity claim): the read resolver
 * clamps any partially-written pair into a valid policy.
 */
export async function setUiLanguagePolicy(
  policy: ResolvedUiLanguagePolicy,
): Promise<ResolvedUiLanguagePolicy> {
  const csv = formatUiLanguageCsv(policy.enabledLanguages);
  await upsertSystemConfigRow(prisma, {
    key: "UI_LANGUAGES_ENABLED",
    value: csv,
  });
  await upsertSystemConfigRow(prisma, {
    key: "UI_DEFAULT_LANGUAGE",
    value: policy.defaultUiLanguage,
  });
  await Promise.all([
    invalidateGlobalConfigCache("UI_LANGUAGES_ENABLED"),
    invalidateGlobalConfigCache("UI_DEFAULT_LANGUAGE"),
  ]);
  return resolveUiLanguagePolicy(csv, policy.defaultUiLanguage);
}
