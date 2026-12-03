// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The privacy ledger rows. `payload` is the server-masked canonical body and is
 * rendered verbatim; the normalizer only validates types, never edits it.
 */
export interface PrivacyLedgerRow {
  id: string;
  kind: "online" | "local";
  origin: "server" | "collector";
  pipeline: string;
  providerId: string | null;
  model: string | null;
  userId: string | null;
  chatId: string | null;
  documentId: string | null;
  bytes: number | null;
  statusCode: number | null;
  payload: string | null;
  createdAt: string;
}

export interface PrivacyLedgerRead {
  logs: PrivacyLedgerRow[];
  skipped: number;
  total: number;
}

const KINDS = ["online", "local"] as const;
const ORIGINS = ["server", "collector"] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function requiredString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function optionalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" ? value : undefined;
}

function optionalCount(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function normalizeRow(raw: unknown): PrivacyLedgerRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = requiredString(record["id"]);
  const kind = record["kind"];
  const origin = record["origin"];
  const pipeline = requiredString(record["pipeline"]);
  const createdAt = requiredString(record["createdAt"]);
  if (id === null || pipeline === null || createdAt === null) return null;
  if (typeof kind !== "string" || !KINDS.includes(kind as (typeof KINDS)[number])) return null;
  if (typeof origin !== "string" || !ORIGINS.includes(origin as (typeof ORIGINS)[number])) {
    return null;
  }
  const providerId = optionalString(record["providerId"]);
  const model = optionalString(record["model"]);
  const userId = optionalString(record["userId"]);
  const chatId = optionalString(record["chatId"]);
  const documentId = optionalString(record["documentId"]);
  const bytes = optionalCount(record["bytes"]);
  const statusCode = optionalCount(record["statusCode"]);
  const payload = optionalString(record["payload"]);
  if (
    providerId === undefined ||
    model === undefined ||
    userId === undefined ||
    chatId === undefined ||
    documentId === undefined ||
    bytes === undefined ||
    statusCode === undefined ||
    payload === undefined
  ) {
    return null;
  }
  return {
    id,
    kind: kind as (typeof KINDS)[number],
    origin: origin as (typeof ORIGINS)[number],
    pipeline,
    providerId,
    model,
    userId,
    chatId,
    documentId,
    bytes,
    statusCode,
    payload,
    createdAt,
  };
}

export function normalizePrivacyLedger(raw: unknown): PrivacyLedgerRead | null {
  const record = asRecord(raw);
  if (!record) return null;
  const rows = record["logs"];
  const total = record["total"];
  if (!Array.isArray(rows)) return null;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) return null;

  const logs: PrivacyLedgerRow[] = [];
  let skipped = 0;
  for (const row of rows) {
    const parsed = normalizeRow(row);
    if (parsed) logs.push(parsed);
    else skipped += 1;
  }
  return { logs, skipped, total };
}
