// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { SettingsEntry, SettingsUpdateResult } from "./system-settings-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

/**
 * `updated` carries whole rows (`{ key, value, readOnly }`) while `rejected`
 * carries bare key strings. Reading them with the same helper left `updated`
 * permanently empty, so any caller asking "what actually landed?" was told
 * "nothing".
 */
function asKeyList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys: string[] = [];
  for (const entry of value) {
    if (typeof entry === "string" && entry.length > 0) {
      keys.push(entry);
      continue;
    }
    const key = asRecord(entry)?.["key"];
    if (typeof key === "string" && key.length > 0) keys.push(key);
  }
  return keys;
}

/**
 * A row without a string key cannot be written back or looked up, so it is
 * dropped. Everything else degrades in place: a non-string `value` becomes the
 * empty string rather than the text "undefined" landing in a form field.
 */
export function normalizeSettingsEntries(raw: unknown): SettingsEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: SettingsEntry[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const key = typeof record["key"] === "string" ? record["key"] : null;
    if (!key) continue;
    entries.push({
      key,
      value: typeof record["value"] === "string" ? record["value"] : "",
      readOnly: record["readOnly"] === true,
      envOverridden: record["envOverridden"] === true,
      ...(record["envShadowedByDb"] === true ? { envShadowedByDb: true } : {}),
    });
  }
  return entries;
}

export function normalizeSettingsUpdateResult(raw: unknown): SettingsUpdateResult {
  const record = asRecord(raw);
  if (!record) return { updated: [], rejected: [] };
  return {
    updated: asKeyList(record["updated"]),
    rejected: asStringList(record["rejected"]),
  };
}

/** Key → entry, so a panel can ask for the five keys it owns without scanning. */
export function settingsValueMap(entries: SettingsEntry[]): Map<string, SettingsEntry> {
  return new Map(entries.map((entry) => [entry.key, entry]));
}
