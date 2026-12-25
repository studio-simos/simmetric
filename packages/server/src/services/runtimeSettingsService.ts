// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-03, D-04) — the single async read seam for the 12 promoted
 * runtime settings.
 *
 * Every getter awaits `getSetting(key)` (DB > ENV > default, with the seeded
 * empty sentinel keeping the process.env tier reachable) and feeds the raw
 * string through the matching shared resolver. A non-empty stored/env value
 * that fails the shared validator is logged by key NAME only and falls back
 * to the empty sentinel so the resolver returns its documented default.
 *
 * No getEnv() read and no synchronous cache may be added here: callers are
 * already async or resolve the value once per operation and pass it down.
 */

import type { RuntimeSettingKey } from "@simmetric-chat/shared";
import {
  resolveAllowWebSearch,
  resolveChatMaxConcurrentPerUser,
  resolveCollectorIngestTimeoutMs,
  resolveConnectorPollIntervalMs,
  resolveLlmTimeout,
  resolveOcrNumCtx,
  resolveOcrNumPredict,
  resolveOcrTimeout,
  resolveOpenrouterBaseUrl,
  resolveOpenrouterModel,
  resolvePrivacyLedgerRetentionDays,
  resolveWikiEmbedTimeoutMs,
  validateRuntimeSettingValue,
} from "@simmetric-chat/shared";
import { getSetting } from "./systemConfigService";
import { logger } from "../utils/logger";

/**
 * Resolve one promoted key through getSetting. An invalid non-empty value is
 * logged with the key name only (never the value) and replaced by the empty
 * sentinel so the shared resolver returns the documented default.
 */
async function resolveRaw(key: RuntimeSettingKey): Promise<string> {
  const entry = await getSetting(key);
  const raw = entry.value;
  if (raw !== "" && !validateRuntimeSettingValue(key, raw)) {
    logger.warn("[config] Invalid runtime setting value; using the default", {
      key,
    });
    return "";
  }
  return raw;
}

/** LLM_TIMEOUT: non-negative number, default 0 (no timeout). */
export async function getLlmTimeout(): Promise<number> {
  return resolveLlmTimeout(await resolveRaw("LLM_TIMEOUT"));
}

/** CHAT_MAX_CONCURRENT_PER_USER: integer >= 1, default 5. */
export async function getChatMaxConcurrentPerUser(): Promise<number> {
  return resolveChatMaxConcurrentPerUser(
    await resolveRaw("CHAT_MAX_CONCURRENT_PER_USER"),
  );
}

/** OCR_TIMEOUT: non-negative number, default 600000 ms. */
export async function getOcrTimeout(): Promise<number> {
  return resolveOcrTimeout(await resolveRaw("OCR_TIMEOUT"));
}

/** OCR_NUM_PREDICT: integer >= 256, default 8192. */
export async function getOcrNumPredict(): Promise<number> {
  return resolveOcrNumPredict(await resolveRaw("OCR_NUM_PREDICT"));
}

/** OCR_NUM_CTX: integer >= 0, default 0 (registry modelConfig fallback). */
export async function getOcrNumCtx(): Promise<number> {
  return resolveOcrNumCtx(await resolveRaw("OCR_NUM_CTX"));
}

/** PRIVACY_LEDGER_RETENTION_DAYS: 0 = never prune, default 30. */
export async function getPrivacyLedgerRetentionDays(): Promise<number> {
  return resolvePrivacyLedgerRetentionDays(
    await resolveRaw("PRIVACY_LEDGER_RETENTION_DAYS"),
  );
}

/** COLLECTOR_INGEST_TIMEOUT_MS: positive integer cap, undefined = no cap. */
export async function getCollectorIngestTimeoutMs(): Promise<
  number | undefined
> {
  return resolveCollectorIngestTimeoutMs(
    await resolveRaw("COLLECTOR_INGEST_TIMEOUT_MS"),
  );
}

/** WIKI_EMBED_TIMEOUT_MS: 0 = no cap, default 1800000 ms. */
export async function getWikiEmbedTimeoutMs(): Promise<number> {
  return resolveWikiEmbedTimeoutMs(await resolveRaw("WIKI_EMBED_TIMEOUT_MS"));
}

/** CONNECTOR_POLL_INTERVAL_MS: 100 ms floor, default 3000 ms. */
export async function getConnectorPollIntervalMs(): Promise<number> {
  return resolveConnectorPollIntervalMs(
    await resolveRaw("CONNECTOR_POLL_INTERVAL_MS"),
  );
}

/** ALLOW_WEB_SEARCH: envBoolean truth table, default false. */
export async function getAllowWebSearch(): Promise<boolean> {
  return resolveAllowWebSearch(await resolveRaw("ALLOW_WEB_SEARCH"));
}

/** OPENROUTER_BASE_URL: valid URL, default https://openrouter.ai/api. */
export async function getOpenrouterBaseUrl(): Promise<string> {
  return resolveOpenrouterBaseUrl(await resolveRaw("OPENROUTER_BASE_URL"));
}

/** OPENROUTER_MODEL: trimmed string, empty falls back to the model chain. */
export async function getOpenrouterModel(): Promise<string> {
  return resolveOpenrouterModel(await resolveRaw("OPENROUTER_MODEL"));
}
