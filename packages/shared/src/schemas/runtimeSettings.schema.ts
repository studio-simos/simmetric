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

// ── Numeric upper bounds (WR-03) ─────────────────────────────────────────────
//
// Node clamps timer delays above the signed 32-bit limit to 1 ms
// (TimeoutOverflowWarning), and Date arithmetic with an unbounded day count can
// produce Invalid Date. Bound every numeric key so neither the DB write seam
// nor the ENV tier can persist a value the runtime silently clamps/breaks.

/** Largest delay Node's timers accept (2^31 - 1 ms, ~24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;
/** Practical cap for the connector poll cadence (1 hour). */
const MAX_CONNECTOR_POLL_INTERVAL_MS = 3_600_000;
/** 100 years of ledger retention. */
const MAX_PRIVACY_LEDGER_RETENTION_DAYS = 36_500;
/** Upper bound for OCR generation tokens / context window. */
const MAX_OCR_NUM_PREDICT = 1_048_576;
const MAX_OCR_NUM_CTX = 1_048_576;
/** Upper bound for the per-user concurrent-chat cap. */
const MAX_CHAT_MAX_CONCURRENT_PER_USER = 1_000;

const INTEGER_RE = /^-?\d+$/;

// ── Per-key validators (match packages/server/src/config/env.ts constraints) ─

/**
 * Numeric parsing trims and rejects NaN/Infinity/out-of-range values; integer
 * keys also reject decimal strings (`1.0`, `1.5`) and scientific notation. The
 * empty string (and whitespace-only) is the load-bearing empty sentinel.
 */
function integerInRangeSchema(min: number, max: number): z.ZodType<string> {
  return z.string().refine(
    (raw) => {
      if (raw === "") return true;
      const trimmed = raw.trim();
      if (trimmed === "") return true;
      if (!INTEGER_RE.test(trimmed)) return false;
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max;
    },
    { message: `Expected an integer between ${min} and ${max} or the empty sentinel` },
  );
}

function boundedNonNegativeNumberSchema(max: number): z.ZodType<string> {
  return z.string().refine(
    (raw) => {
      if (raw === "") return true;
      const trimmed = raw.trim();
      if (trimmed === "") return true;
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) && parsed >= 0 && parsed <= max;
    },
    { message: `Expected a finite number between 0 and ${max} or the empty sentinel` },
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
  LLM_TIMEOUT: boundedNonNegativeNumberSchema(MAX_TIMER_MS),
  CHAT_MAX_CONCURRENT_PER_USER: integerInRangeSchema(1, MAX_CHAT_MAX_CONCURRENT_PER_USER),
  OCR_TIMEOUT: boundedNonNegativeNumberSchema(MAX_TIMER_MS),
  OCR_NUM_PREDICT: integerInRangeSchema(256, MAX_OCR_NUM_PREDICT),
  OCR_NUM_CTX: integerInRangeSchema(0, MAX_OCR_NUM_CTX),
  PRIVACY_LEDGER_RETENTION_DAYS: integerInRangeSchema(0, MAX_PRIVACY_LEDGER_RETENTION_DAYS),
  COLLECTOR_INGEST_TIMEOUT_MS: integerInRangeSchema(0, MAX_TIMER_MS),
  WIKI_EMBED_TIMEOUT_MS: integerInRangeSchema(0, MAX_TIMER_MS),
  CONNECTOR_POLL_INTERVAL_MS: integerInRangeSchema(100, MAX_CONNECTOR_POLL_INTERVAL_MS),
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
  if (trimmed === "" || !INTEGER_RE.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function parseNonNegativeNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/** LLM_TIMEOUT: empty/malformed/negative -> 0 (no timeout); capped at MAX_TIMER_MS. */
export function resolveLlmTimeout(raw: string): number {
  const parsed = parseNonNegativeNumber(raw);
  return parsed === null ? 0 : Math.min(parsed, MAX_TIMER_MS);
}

/** CHAT_MAX_CONCURRENT_PER_USER: empty/invalid/<1 -> 5; capped at 1000. */
export function resolveChatMaxConcurrentPerUser(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 1
    ? Math.min(parsed, MAX_CHAT_MAX_CONCURRENT_PER_USER)
    : 5;
}

/** OCR_TIMEOUT: empty/invalid/negative -> 600000 ms (10 min); capped at MAX_TIMER_MS. */
export function resolveOcrTimeout(raw: string): number {
  const parsed = parseNonNegativeNumber(raw);
  return parsed === null ? 600000 : Math.min(parsed, MAX_TIMER_MS);
}

/** OCR_NUM_PREDICT: empty/invalid/<256 -> 8192; capped at MAX_OCR_NUM_PREDICT. */
export function resolveOcrNumPredict(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 256
    ? Math.min(parsed, MAX_OCR_NUM_PREDICT)
    : 8192;
}

/** OCR_NUM_CTX: empty/invalid/<0 -> 0 (registry fallback); capped at MAX_OCR_NUM_CTX. */
export function resolveOcrNumCtx(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 0 ? Math.min(parsed, MAX_OCR_NUM_CTX) : 0;
}

/** PRIVACY_LEDGER_RETENTION_DAYS: 0 = never prune; invalid/negative -> 30; capped at 36500. */
export function resolvePrivacyLedgerRetentionDays(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 0
    ? Math.min(parsed, MAX_PRIVACY_LEDGER_RETENTION_DAYS)
    : 30;
}

/**
 * COLLECTOR_INGEST_TIMEOUT_MS: empty/0/negative/malformed -> undefined (no cap);
 * a positive integer is the wait cap in ms, capped at MAX_TIMER_MS.
 */
export function resolveCollectorIngestTimeoutMs(
  raw: string,
): number | undefined {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed > 0 ? Math.min(parsed, MAX_TIMER_MS) : undefined;
}

/** WIKI_EMBED_TIMEOUT_MS: 0 = no cap; empty/invalid/negative -> 1800000; capped at MAX_TIMER_MS. */
export function resolveWikiEmbedTimeoutMs(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 0 ? Math.min(parsed, MAX_TIMER_MS) : 1800000;
}

/** CONNECTOR_POLL_INTERVAL_MS: 100 ms floor, 1 h cap; invalid -> 3000. */
export function resolveConnectorPollIntervalMs(raw: string): number {
  const parsed = parseInteger(raw);
  return parsed !== null && parsed >= 100
    ? Math.min(parsed, MAX_CONNECTOR_POLL_INTERVAL_MS)
    : 3000;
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
