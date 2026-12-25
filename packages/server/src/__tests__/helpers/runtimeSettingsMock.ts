// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-03, D-04) — shared jest mock factory for the promoted
 * runtime settings read seam.
 *
 * Returns all 12 `runtimeSettingsService` getters as `jest.fn()`s defaulting
 * to the shared resolver values for RUNTIME_SETTING_DEFAULTS and overriding by
 * key name (e.g. `{ LLM_TIMEOUT: 5000, CHAT_MAX_CONCURRENT_PER_USER: 5 }`).
 *
 * Usage in a suite:
 *   jest.mock("../services/runtimeSettingsService", () =>
 *     require("./helpers/runtimeSettingsMock").runtimeSettingsMock({ ... }));
 */

import {
  RUNTIME_SETTING_DEFAULTS,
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
} from "@simmetric-chat/shared";

const DEFAULT_RESOLVED = {
  LLM_TIMEOUT: resolveLlmTimeout(RUNTIME_SETTING_DEFAULTS.LLM_TIMEOUT),
  CHAT_MAX_CONCURRENT_PER_USER: resolveChatMaxConcurrentPerUser(
    RUNTIME_SETTING_DEFAULTS.CHAT_MAX_CONCURRENT_PER_USER,
  ),
  OCR_TIMEOUT: resolveOcrTimeout(RUNTIME_SETTING_DEFAULTS.OCR_TIMEOUT),
  OCR_NUM_PREDICT: resolveOcrNumPredict(RUNTIME_SETTING_DEFAULTS.OCR_NUM_PREDICT),
  OCR_NUM_CTX: resolveOcrNumCtx(RUNTIME_SETTING_DEFAULTS.OCR_NUM_CTX),
  PRIVACY_LEDGER_RETENTION_DAYS: resolvePrivacyLedgerRetentionDays(
    RUNTIME_SETTING_DEFAULTS.PRIVACY_LEDGER_RETENTION_DAYS,
  ),
  COLLECTOR_INGEST_TIMEOUT_MS: resolveCollectorIngestTimeoutMs(
    RUNTIME_SETTING_DEFAULTS.COLLECTOR_INGEST_TIMEOUT_MS,
  ),
  WIKI_EMBED_TIMEOUT_MS: resolveWikiEmbedTimeoutMs(
    RUNTIME_SETTING_DEFAULTS.WIKI_EMBED_TIMEOUT_MS,
  ),
  CONNECTOR_POLL_INTERVAL_MS: resolveConnectorPollIntervalMs(
    RUNTIME_SETTING_DEFAULTS.CONNECTOR_POLL_INTERVAL_MS,
  ),
  ALLOW_WEB_SEARCH: resolveAllowWebSearch(
    RUNTIME_SETTING_DEFAULTS.ALLOW_WEB_SEARCH,
  ),
  OPENROUTER_BASE_URL: resolveOpenrouterBaseUrl(
    RUNTIME_SETTING_DEFAULTS.OPENROUTER_BASE_URL,
  ),
  OPENROUTER_MODEL: resolveOpenrouterModel(
    RUNTIME_SETTING_DEFAULTS.OPENROUTER_MODEL,
  ),
} as const;

type ResolvedKey = keyof typeof DEFAULT_RESOLVED;
type RuntimeSettingsOverrides = Partial<Record<ResolvedKey, unknown>>;

export function runtimeSettingsMock(
  overrides: RuntimeSettingsOverrides = {},
) {
  const valueFor = <K extends ResolvedKey>(key: K): (typeof DEFAULT_RESOLVED)[K] =>
    Object.prototype.hasOwnProperty.call(overrides, key)
      ? (overrides[key] as (typeof DEFAULT_RESOLVED)[K])
      : DEFAULT_RESOLVED[key];

  return {
    getLlmTimeout: jest.fn(async () => valueFor("LLM_TIMEOUT")),
    getChatMaxConcurrentPerUser: jest.fn(async () =>
      valueFor("CHAT_MAX_CONCURRENT_PER_USER"),
    ),
    getOcrTimeout: jest.fn(async () => valueFor("OCR_TIMEOUT")),
    getOcrNumPredict: jest.fn(async () => valueFor("OCR_NUM_PREDICT")),
    getOcrNumCtx: jest.fn(async () => valueFor("OCR_NUM_CTX")),
    getPrivacyLedgerRetentionDays: jest.fn(async () =>
      valueFor("PRIVACY_LEDGER_RETENTION_DAYS"),
    ),
    getCollectorIngestTimeoutMs: jest.fn(async () =>
      valueFor("COLLECTOR_INGEST_TIMEOUT_MS"),
    ),
    getWikiEmbedTimeoutMs: jest.fn(async () => valueFor("WIKI_EMBED_TIMEOUT_MS")),
    getConnectorPollIntervalMs: jest.fn(async () =>
      valueFor("CONNECTOR_POLL_INTERVAL_MS"),
    ),
    getAllowWebSearch: jest.fn(async () => valueFor("ALLOW_WEB_SEARCH")),
    getOpenrouterBaseUrl: jest.fn(async () => valueFor("OPENROUTER_BASE_URL")),
    getOpenrouterModel: jest.fn(async () => valueFor("OPENROUTER_MODEL")),
  };
}
