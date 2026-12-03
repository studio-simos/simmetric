// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ApiKeyInfo, CreatedApiKey } from "./api-key-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asTimestamp(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  return Number.isNaN(Date.parse(text)) ? null : text;
}

export function normalizeApiKeys(raw: unknown): ApiKeyInfo[] {
  if (!Array.isArray(raw)) return [];
  const keys: ApiKeyInfo[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) continue;
    const id = asString(record["id"]);
    const name = asString(record["name"]);
    if (!id || !name) continue;
    keys.push({
      id,
      name,
      prefix: asString(record["prefix"]) ?? "",
      createdAt: asTimestamp(record["createdAt"]),
      lastUsed: asTimestamp(record["lastUsed"]),
      expiresAt: asTimestamp(record["expiresAt"]),
    });
  }
  return keys;
}

/** `null` when the answer does not carry a key: there is nothing to show once. */
export function normalizeCreatedApiKey(raw: unknown): CreatedApiKey | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const key = asString(record["key"]);
  if (!id || !key) return null;
  return {
    id,
    name: asString(record["name"]) ?? "",
    key,
    expiresAt: asTimestamp(record["expiresAt"]),
  };
}
