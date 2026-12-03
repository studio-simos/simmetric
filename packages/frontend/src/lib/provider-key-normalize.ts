// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  API_KEY_MAX,
  API_KEY_MIN,
  type ApiKeyProblem,
  type ProviderKey,
  type ProviderKeySave,
  type ProviderKeyVerification,
} from "./provider-key-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asTimestamp(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  return Number.isNaN(Date.parse(text)) ? null : text;
}

/**
 * A row without a `providerId` is dropped: it names nothing, so there would be
 * no way to revoke it.
 */
export function normalizeProviderKeys(raw: unknown): ProviderKey[] {
  const rows = Array.isArray(raw) ? raw : asRecord(raw)?.["keys"];
  if (!Array.isArray(rows)) return [];

  const keys: ProviderKey[] = [];
  for (const row of rows) {
    const record = asRecord(row);
    if (!record) continue;
    const providerId = asString(record["providerId"]);
    if (!providerId) continue;
    keys.push({
      providerId,
      maskedKey: asString(record["maskedKey"]),
      updatedAt: asTimestamp(record["updatedAt"]),
    });
  }
  return keys;
}

export function normalizeProviderKeySave(raw: unknown): ProviderKeySave | null {
  const record = asRecord(raw);
  if (!record) return null;
  const providerId = asString(record["providerId"]);
  if (!providerId) return null;
  return { providerId, maskedKey: asString(record["maskedKey"]) };
}

export function normalizeVerifyResult(raw: unknown): ProviderKeyVerification {
  const record = asRecord(raw);
  const verified = record?.["verified"] === true;
  return { verified, reason: asString(record?.["error"]) };
}

/**
 * The same bounds the server enforces. A key pasted with surrounding spaces is
 * a key with a typo, not a key with spaces: the value is measured and sent
 * trimmed.
 */
export function validateApiKey(value: string): ApiKeyProblem | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return "empty";
  if (trimmed.length < API_KEY_MIN) return "tooShort";
  if (trimmed.length > API_KEY_MAX) return "tooLong";
  return null;
}
