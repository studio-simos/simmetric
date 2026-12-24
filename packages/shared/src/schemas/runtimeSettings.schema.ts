// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-03, D-04) — shared contract for the 12 runtime-normal keys
 * promoted from env-only to SystemConfig (DB > ENV > default).
 *
 * Pure data module: no IO, no side effects, zero deps beyond zod. One
 * descriptor tuple, one validator per key (every validator accepts the empty
 * string sentinel that keeps the process.env tier reachable), and one typed
 * resolver per key mirroring the server env constraints and fallback defaults.
 * Consumers resolve `await getSetting(key)` and feed the raw string through the
 * matching resolver; the UI panel validates with the same validators.
 */

import { z } from "zod";

export const RUNTIME_SETTING_KEYS = [
  "LLM_TIMEOUT",
  "CHAT_MAX_CONCURRENT_PER_USER",
  "OCR_TIMEOUT",
  "OCR_NUM_PREDICT",
  "OCR_NUM_CTX",
  "PRIVACY_LEDGER_RETENTION_DAYS",
  "COLLECTOR_INGEST_TIMEOUT_MS",
  "WIKI_EMBED_TIMEOUT_MS",
  "CONNECTOR_POLL_INTERVAL_MS",
  "ALLOW_WEB_SEARCH",
  "OPENROUTER_BASE_URL",
  "OPENROUTER_MODEL",
] as const;

export type RuntimeSettingKey = (typeof RUNTIME_SETTING_KEYS)[number];

// ── Per-key validators (match packages/server/src/config/env.ts constraints) ─

/**
 * Numeric parsing trims and rejects NaN/Infinity; integer keys also reject
 * decimal strings (`1.0`, `1.5`) and scientific notation. The empty string
 * (and whitespace-only) is the load-bearing empty sentinel.
 */
function integerAtLeastSchema(min: number): z.ZodType<string> {
  return z.string().refine(
    (raw) => {
      if (raw === "") return true;
      const trimmed = raw.trim();
      if (trimmed === "") return true;
      if (!/^-?\d+$/.test(trimmed)) return false;
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) && parsed >= min;
    },
    { message: `Expected an integer >= ${min} or the empty sentinel` },
  );
}

function nonNegativeNumberSchema(): z.ZodType<string> {
  return z.string().refine(
    (raw) => {
      if (raw === "") return true;
      const trimmed = raw.trim();
      if (trimmed === "") return true;
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) && parsed >= 0;
    },
    { message: "Expected a non-negative finite number or the empty sentinel" },
  );
}

const allowWebSearchSchema = z.string().refine(
  (raw) => {
    const trimmed = raw.trim();
    if (trimmed === "") return true;
    return /^(true|false|1|0|yes|no|on|off)$/i.test(trimmed);
  },
  { message: "Expected true/false/1/0/yes/no/on/off or the empty sentinel" },
);

const openrouterBaseUrlSchema = z.string().refine(
  (raw) => {
    const trimmed = raw.trim();
    if (trimmed === "") return true;
    return z.string().url().safeParse(trimmed).success;
  },
  { message: "Expected a valid URL or the empty sentinel" },
);

export const RUNTIME_SETTING_VALIDATORS: Record<
  RuntimeSettingKey,
  z.ZodType<string>
> = {
  LLM_TIMEOUT: nonNegativeNumberSchema(),
  CHAT_MAX_CONCURRENT_PER_USER: integerAtLeastSchema(1),
  OCR_TIMEOUT: nonNegativeNumberSchema(),
  OCR_NUM_PREDICT: integerAtLeastSchema(256),
  OCR_NUM_CTX: integerAtLeastSchema(0),
  PRIVACY_LEDGER_RETENTION_DAYS: integerAtLeastSchema(0),
  COLLECTOR_INGEST_TIMEOUT_MS: integerAtLeastSchema(0),
  WIKI_EMBED_TIMEOUT_MS: integerAtLeastSchema(0),
  CONNECTOR_POLL_INTERVAL_MS: integerAtLeastSchema(100),
  ALLOW_WEB_SEARCH: allowWebSearchSchema,
  OPENROUTER_BASE_URL: openrouterBaseUrlSchema,
  OPENROUTER_MODEL: z.string(),
};

/** Effective default strings (the env default for each promoted key). */
export const RUNTIME_SETTING_DEFAULTS: Record<RuntimeSettingKey, string> = {
  LLM_TIMEOUT: "0",
  CHAT_MAX_CONCURRENT_PER_USER: "5",
  OCR_TIMEOUT: "600000",
  OCR_NUM_PREDICT: "8192",
  OCR_NUM_CTX: "0",
  PRIVACY_LEDGER_RETENTION_DAYS: "30",
  // Unset = no cap; the empty sentinel carries that meaning through getSetting.
  COLLECTOR_INGEST_TIMEOUT_MS: "",
  WIKI_EMBED_TIMEOUT_MS: "1800000",
  CONNECTOR_POLL_INTERVAL_MS: "3000",
  ALLOW_WEB_SEARCH: "false",
  OPENROUTER_BASE_URL: "https://openrouter.ai/api",
  OPENROUTER_MODEL: "",
};

const RUNTIME_SETTING_KEY_SET: ReadonlySet<string> = new Set(
  RUNTIME_SETTING_KEYS,
);

export function isRuntimeSettingKey(key: string): key is RuntimeSettingKey {
  return RUNTIME_SETTING_KEY_SET.has(key);
}

/** Empty string is always valid (reset to the ENV/default tier). */
export function validateRuntimeSettingValue(
  key: RuntimeSettingKey,
  value: string,
): boolean {
  if (value === "") return true;
  return RUNTIME_SETTING_VALIDATORS[key].safeParse(value).success;
}

// ── Typed resolvers (DB > ENV > default fallback semantics) ──────────────────

function parseInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "" || !/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseNonNegativeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** LLM_TIMEOUT: empty/malformed/negative -> 0 (no timeout). */
export function resolveLlmTimeout(raw: string): number {
  const parsed = parseNonNegativeNumber(raw);
  return parsed === null ? 0 : parsed;
}

/** CHAT_MAX_CONCURRENT_PER_USER: empty/invalid/<1 -> 5. */
export function resolveChatMaxConcurrentPerUser(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 1 ? parsed : 5;
}

/** OCR_TIMEOUT: empty/invalid/negative -> 600000 ms (10 min). */
export function resolveOcrTimeout(raw: string): number {
  const parsed = parseNonNegativeNumber(raw);
  return parsed === null ? 600000 : parsed;
}

/** OCR_NUM_PREDICT: empty/invalid/<256 -> 8192. */
export function resolveOcrNumPredict(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 256 ? parsed : 8192;
}

/** OCR_NUM_CTX: empty/invalid/<0 -> 0 (registry modelConfig fallback). */
export function resolveOcrNumCtx(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 0 ? parsed : 0;
}

/** PRIVACY_LEDGER_RETENTION_DAYS: 0 = never prune; invalid/negative -> 30. */
export function resolvePrivacyLedgerRetentionDays(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 0 ? parsed : 30;
}

/**
 * COLLECTOR_INGEST_TIMEOUT_MS: empty/0/negative/malformed -> undefined (no cap);
 * a positive integer is the wait cap in ms.
 */
export function resolveCollectorIngestTimeoutMs(
  raw: string,
): number | undefined {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed > 0 ? parsed : undefined;
}

/** WIKI_EMBED_TIMEOUT_MS: 0 = no cap; empty/invalid/negative -> 1800000. */
export function resolveWikiEmbedTimeoutMs(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 0 ? parsed : 1800000;
}

/** CONNECTOR_POLL_INTERVAL_MS: documented 100 ms floor; invalid -> 3000. */
export function resolveConnectorPollIntervalMs(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 100 ? parsed : 3000;
}

/**
 * ALLOW_WEB_SEARCH: mirrors the server envBoolean truth table — trimmed,
 * lowercased, falsey set ["false","0","no","off",""] is false, anything else
 * is true.
 */
export function resolveAllowWebSearch(raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  return !["false", "0", "no", "off", ""].includes(normalized);
}

/** OPENROUTER_BASE_URL: trimmed valid URL, else the OpenRouter default. */
export function resolveOpenrouterBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "https://openrouter.ai/api";
  return z.string().url().safeParse(trimmed).success
    ? trimmed
    : "https://openrouter.ai/api";
}

/** OPENROUTER_MODEL: trimmed raw string (empty falls back to the model chain). */
export function resolveOpenrouterModel(raw: string): string {
  return raw.trim();
}
