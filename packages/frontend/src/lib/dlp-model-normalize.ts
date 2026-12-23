// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type {
  DlpModelEcho,
  DlpModelOption,
  DlpModelSetting,
  DlpModelState,
  DlpModelTarget,
} from "@simmetric-chat/shared/schemas/dlpModel.schema";

export type {
  DlpModelEcho,
  DlpModelOption,
  DlpModelSetting,
  DlpModelState,
  DlpModelTarget,
};

const SETTING_KEYS = new Set(["providerId", "model", "allowCloud"]);
const TARGET_KEYS = new Set(["providerId", "model", "cloud"]);
const OPTION_KEYS = new Set([
  "providerId",
  "providerName",
  "providerType",
  "model",
  "displayName",
  "cloud",
]);
const ECHO_KEYS = new Set(["setting", "resolved", "egressBlocked"]);
const STATE_KEYS = new Set(["setting", "resolved", "egressBlocked", "models"]);

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

/**
 * Exact-key set: every listed key must be present and no unknown key may be.
 * `size` equality plus membership covers both directions for unique keys.
 */
function hasExactKeys(record: Record<string, unknown>, keys: Set<string>): boolean {
  const actual = Object.keys(record);
  return actual.length === keys.size && actual.every((key) => keys.has(key));
}

function autoSentinel(): DlpModelSetting {
  return { providerId: "", model: "", allowCloud: false };
}

/**
 * Strict `{ providerId, model, allowCloud }` setting: either the automatic
 * sentinel (both identifiers empty, `allowCloud` false) or a full explicit
 * selection (both identifiers non-empty). Mixed empty/non-empty and an auto
 * setting with `allowCloud: true` are rejected rather than guessed.
 */
export function normalizeDlpModelSetting(raw: unknown): DlpModelSetting | null {
  const record = asRecord(raw);
  if (record === null || !hasExactKeys(record, SETTING_KEYS)) return null;

  const providerId = record["providerId"];
  const model = record["model"];
  const allowCloud = record["allowCloud"];
  if (
    typeof providerId !== "string" ||
    typeof model !== "string" ||
    typeof allowCloud !== "boolean"
  ) {
    return null;
  }

  if (providerId.length === 0 && model.length === 0) {
    return allowCloud ? null : autoSentinel();
  }
  if (providerId.length === 0 || model.length === 0) return null;
  return { providerId, model, allowCloud };
}

/** `{ providerId, model, cloud }` resolved target; `cloud` is server-classified. */
export function normalizeDlpModelTarget(raw: unknown): DlpModelTarget | null {
  const record = asRecord(raw);
  if (record === null || !hasExactKeys(record, TARGET_KEYS)) return null;

  const providerId = record["providerId"];
  const model = record["model"];
  const cloud = record["cloud"];
  if (typeof providerId !== "string" || providerId.length === 0) return null;
  if (typeof model !== "string" || model.length === 0) return null;
  if (typeof cloud !== "boolean") return null;
  return { providerId, model, cloud };
}

/** One selectable DLP model option, with the server-computed `cloud` flag. */
export function normalizeDlpModelOption(raw: unknown): DlpModelOption | null {
  const record = asRecord(raw);
  if (record === null || !hasExactKeys(record, OPTION_KEYS)) return null;

  const providerId = record["providerId"];
  const providerName = record["providerName"];
  const providerType = record["providerType"];
  const model = record["model"];
  const displayName = record["displayName"];
  const cloud = record["cloud"];
  if (typeof providerId !== "string" || providerId.length === 0) return null;
  if (typeof model !== "string" || model.length === 0) return null;
  if (typeof providerName !== "string" || typeof providerType !== "string") return null;
  if (!(typeof displayName === "string" || displayName === null)) return null;
  if (typeof cloud !== "boolean") return null;

  return { providerId, providerName, providerType, model, displayName, cloud };
}

/**
 * `PUT /system/settings/dlp-model` 200 echo: exact `{ setting, resolved,
 * egressBlocked }`. A malformed setting or target returns `null` so the hook
 * rejects the 2xx and never seeds the cache.
 */
export function normalizeDlpModelEcho(raw: unknown): DlpModelEcho | null {
  const record = asRecord(raw);
  if (record === null || !hasExactKeys(record, ECHO_KEYS)) return null;

  const setting = normalizeDlpModelSetting(record["setting"]);
  if (setting === null) return null;

  const rawResolved = record["resolved"];
  let resolved: DlpModelTarget | null;
  if (rawResolved === null) {
    resolved = null;
  } else {
    resolved = normalizeDlpModelTarget(rawResolved);
    if (resolved === null) return null;
  }

  const egressBlocked = record["egressBlocked"];
  if (typeof egressBlocked !== "boolean") return null;

  return { setting, resolved, egressBlocked };
}

/**
 * `GET /system/settings/dlp-model` state: exactly the echo fields plus
 * `models`. Any malformed option entry rejects the whole payload — the picker
 * never renders a partial catalog silently.
 */
export function normalizeDlpModelState(raw: unknown): DlpModelState | null {
  const record = asRecord(raw);
  if (record === null || !hasExactKeys(record, STATE_KEYS)) return null;

  const setting = normalizeDlpModelSetting(record["setting"]);
  if (setting === null) return null;

  const rawResolved = record["resolved"];
  let resolved: DlpModelTarget | null;
  if (rawResolved === null) {
    resolved = null;
  } else {
    resolved = normalizeDlpModelTarget(rawResolved);
    if (resolved === null) return null;
  }

  const egressBlocked = record["egressBlocked"];
  if (typeof egressBlocked !== "boolean") return null;

  const rawModels = record["models"];
  if (!Array.isArray(rawModels)) return null;
  const models: DlpModelOption[] = [];
  for (const rawOption of rawModels) {
    const option = normalizeDlpModelOption(rawOption);
    if (option === null) return null;
    models.push(option);
  }

  return { setting, resolved, egressBlocked, models };
}

/**
 * Stored `DLP_MODEL` SystemConfig value → setting view. Missing, empty,
 * malformed or unknown-key values resolve to the automatic sentinel without
 * throwing, matching the server-parity "automatic — local Ollama" default.
 */
export function parseStoredDlpModel(value: string | undefined | null): DlpModelSetting {
  if (typeof value !== "string" || value.trim().length === 0) return autoSentinel();
  try {
    const parsed: unknown = JSON.parse(value);
    return normalizeDlpModelSetting(parsed) ?? autoSentinel();
  } catch {
    return autoSentinel();
  }
}

/** Stored value for the `DLP_MODEL` row: "" for the automatic sentinel. */
export function dlpModelSettingValue(setting: DlpModelSetting): string {
  if (
    setting.providerId === "" &&
    setting.model === "" &&
    setting.allowCloud === false
  ) {
    return "";
  }
  return JSON.stringify(setting);
}
