// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export type MaintenanceEndpoint = "reindex" | "reembed";

/**
 * What `POST /system/reindex-documents` and `/system/reembed-documents` answer.
 * The counts describe work that happened on the server; a malformed reply is
 * `null`, never a row of zeroes, because "nothing was done" and "I could not
 * read what was done" are different facts.
 */
export interface MaintenanceResult {
  reindexed: number;
  skipped: number;
  /** Every entry the server reported, string or not: the count decides success. */
  errorCount: number;
  totalDocuments: number;
  durationSeconds: number;
}

function count(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return value;
}

export function normalizeMaintenanceResult(raw: unknown): MaintenanceResult | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const reindexed = count(record["reindexed"]);
  const skipped = count(record["skipped"]);
  const totalDocuments = count(record["totalDocuments"]);
  const durationSeconds = record["durationSeconds"];
  const errorsRaw = record["errors"];
  if (reindexed === null || skipped === null || totalDocuments === null) return null;
  if (
    typeof durationSeconds !== "number" ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds < 0
  ) {
    return null;
  }
  if (!Array.isArray(errorsRaw)) return null;
  return { reindexed, skipped, errorCount: errorsRaw.length, totalDocuments, durationSeconds };
}
