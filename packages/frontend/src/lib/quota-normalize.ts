// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { QUOTA_SOURCES, type QuotaSource, type QuotaUsage } from "./quota-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/** A count the server promised to send; anything else reads as zero. */
function asAmount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** `null` is a real answer here (no limit), so it must survive the coercion. */
function asOptionalAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function asTimestamp(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  return Number.isNaN(Date.parse(text)) ? null : text;
}

function asSource(value: unknown): QuotaSource {
  return QUOTA_SOURCES.includes(value as QuotaSource) ? (value as QuotaSource) : "unset";
}

/**
 * `null` when the payload has no cost block: without it there is nothing this
 * section can honestly say, and a zeroed card would read as "you spent nothing
 * and have no budget".
 */
export function normalizeQuotaUsage(raw: unknown): QuotaUsage | null {
  const record = asRecord(raw);
  if (!record) return null;
  const cost = asRecord(record["cost"]);
  if (!cost) return null;

  const storage = asRecord(record["storage"]);
  const tokens = asRecord(record["tokens"]);

  return {
    userId: asString(record["userId"]) ?? "",
    resetAnchorDate: asTimestamp(record["resetAnchorDate"]),
    cost: {
      limitCents: asOptionalAmount(cost["limitCents"]),
      limitEur: asOptionalAmount(cost["limitEur"]),
      usedCents: asAmount(cost["usedCents"]),
      nextResetAt: asTimestamp(cost["nextResetAt"]),
      source: asSource(cost["source"]),
      tier: asString(cost["tier"]),
    },
    tokens: tokens
      ? {
          limit: asOptionalAmount(tokens["limit"]),
          used: asAmount(tokens["used"]),
          source: asSource(tokens["source"]),
        }
      : null,
    storage: storage
      ? {
          limitGb: asOptionalAmount(storage["limitGb"]),
          usedBytes: asAmount(storage["usedBytes"]),
          source: asSource(storage["source"]),
        }
      : null,
  };
}
