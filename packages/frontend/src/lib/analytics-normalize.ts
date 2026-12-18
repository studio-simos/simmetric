// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type {
  AnalyticsWidget,
  DailyTokenUsage,
  DailyWidgetAnalytics,
  ModelUsage,
  SpendBuckets,
  SpendCurrencyBlock,
  SpendDefaultOrg,
  SpendOrphanBuckets,
  SpendPrincipalRow,
  SpendPrincipalType,
  SpendReport,
  TopicDistribution,
  TopUser,
  WidgetAnalyticsSummary,
} from "./analytics-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** The identity field of a row: blank and whitespace-only count as absent. */
function readRequired(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** A display label when present; absent and blank collapse to `null`. */
function readNullableString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A numeric channel that is missing or malformed is 0, never `NaN`. */
function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Every list endpoint shares the same contract: a non-array payload is
 * unreadable (`null`), an array is readable even when empty, and rows without
 * the identity field are dropped. `null` and `[]` stay distinct so the caller
 * can show an error with retry instead of "no data".
 */
function normalizeRows<T>(
  raw: unknown,
  normalizeRow: (row: Record<string, unknown>) => T | null,
): T[] | null {
  if (!Array.isArray(raw)) return null;
  const rows: T[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    if (record === null) continue;
    const row = normalizeRow(record);
    if (row !== null) rows.push(row);
  }
  return rows;
}

function normalizeDailyTokenUsageRow(row: Record<string, unknown>): DailyTokenUsage | null {
  const date = readRequired(row["date"]);
  if (date === null) return null;
  return {
    date,
    promptTokens: asNumber(row["promptTokens"]),
    completionTokens: asNumber(row["completionTokens"]),
    totalTokens: asNumber(row["totalTokens"]),
    count: asNumber(row["count"]),
  };
}

export function normalizeDailyTokenUsage(raw: unknown): DailyTokenUsage[] | null {
  return normalizeRows(raw, normalizeDailyTokenUsageRow);
}

function normalizeModelUsageRow(row: Record<string, unknown>): ModelUsage | null {
  const model = readRequired(row["model"]);
  if (model === null) return null;
  return {
    model,
    modelDisplayName: readNullableString(row["modelDisplayName"]),
    totalTokens: asNumber(row["totalTokens"]),
    promptTokens: asNumber(row["promptTokens"]),
    completionTokens: asNumber(row["completionTokens"]),
    count: asNumber(row["count"]),
  };
}

export function normalizeModelUsage(raw: unknown): ModelUsage[] | null {
  return normalizeRows(raw, normalizeModelUsageRow);
}

function normalizeTopUserRow(row: Record<string, unknown>): TopUser | null {
  const userId = readRequired(row["userId"]);
  if (userId === null) return null;
  return {
    userId,
    username: asString(row["username"]),
    email: asString(row["email"]),
    totalTokens: asNumber(row["totalTokens"]),
    promptTokens: asNumber(row["promptTokens"]),
    completionTokens: asNumber(row["completionTokens"]),
    count: asNumber(row["count"]),
  };
}

export function normalizeTopUsers(raw: unknown): TopUser[] | null {
  return normalizeRows(raw, normalizeTopUserRow);
}

function normalizeWidgetAnalyticsRow(row: Record<string, unknown>): DailyWidgetAnalytics | null {
  const date = readRequired(row["date"]);
  if (date === null) return null;
  return {
    date,
    conversations: asNumber(row["conversations"]),
    unansweredCount: asNumber(row["unansweredCount"]),
    qualitySum: asNumber(row["qualitySum"]),
    unansweredRate: asNumber(row["unansweredRate"]),
    qualityRate: asNumber(row["qualityRate"]),
  };
}

export function normalizeWidgetAnalytics(raw: unknown): DailyWidgetAnalytics[] | null {
  return normalizeRows(raw, normalizeWidgetAnalyticsRow);
}

function normalizeTopicRow(row: Record<string, unknown>): TopicDistribution | null {
  const topic = readRequired(row["topic"]);
  if (topic === null) return null;
  return { topic, count: asNumber(row["count"]) };
}

export function normalizeTopics(raw: unknown): TopicDistribution[] | null {
  return normalizeRows(raw, normalizeTopicRow);
}

function normalizeAnalyticsWidgetRow(row: Record<string, unknown>): AnalyticsWidget | null {
  const id = readRequired(row["id"]);
  if (id === null) return null;
  return { id, name: asString(row["name"]) };
}

/** The analytics tab's widget picker (`GET /widgets/analytics/widgets`). */
export function normalizeAnalyticsWidgets(raw: unknown): AnalyticsWidget[] | null {
  return normalizeRows(raw, normalizeAnalyticsWidgetRow);
}

/**
 * The summary has no rows to drop and no optional channels: a missing or
 * non-finite number makes the whole payload unreadable, because a KPI card
 * must not show a zero the server never sent.
 */
export function normalizeWidgetSummary(raw: unknown): WidgetAnalyticsSummary | null {
  const row = asRecord(raw);
  if (!row) return null;

  const totalConversations = readFiniteNumber(row["totalConversations"]);
  const unansweredRate = readFiniteNumber(row["unansweredRate"]);
  const qualityRate = readFiniteNumber(row["qualityRate"]);
  if (totalConversations === null || unansweredRate === null || qualityRate === null) return null;

  return { totalConversations, unansweredRate, qualityRate };
}

const SPEND_PRINCIPAL_TYPES = new Set<SpendPrincipalType>([
  "widget",
  "connector",
  "user",
  "unattributed",
]);

function isSpendPrincipalType(value: unknown): value is SpendPrincipalType {
  return typeof value === "string" && SPEND_PRINCIPAL_TYPES.has(value as SpendPrincipalType);
}

/**
 * Rows without a known type, a string id, or finite required amounts are
 * structurally invalid and dropped without fabricating values. An empty-string
 * id is valid and preserved so an unattributed row still reaches the Spend tab.
 * `billed` stays `null` when the payload omits it (or it is not a finite
 * number) — never coerced to 0.
 */
function normalizeSpendPrincipalRow(row: Record<string, unknown>): SpendPrincipalRow | null {
  const type = row["type"];
  if (!isSpendPrincipalType(type)) return null;
  const id = row["id"];
  if (typeof id !== "string") return null;
  const runs = readFiniteNumber(row["runs"]);
  const tokens = readFiniteNumber(row["tokens"]);
  const original = readFiniteNumber(row["original"]);
  if (runs === null || tokens === null || original === null) return null;
  return {
    type,
    id,
    name: readNullableString(row["name"]),
    runs,
    tokens,
    original,
    billed: readFiniteNumber(row["billed"]),
  };
}

function normalizeSpendCurrencyBlock(raw: unknown): SpendCurrencyBlock | null {
  const block = asRecord(raw);
  if (!block) return null;
  const currency = readRequired(block["currency"]);
  if (currency === null) return null;
  const original = readFiniteNumber(block["original"]);
  if (original === null) return null;
  const billedRaw = block["billed"];
  const billed =
    billedRaw === null || billedRaw === undefined ? null : readFiniteNumber(billedRaw);
  if (billedRaw !== null && billedRaw !== undefined && billed === null) return null;
  const principalsRaw = block["principals"];
  if (!Array.isArray(principalsRaw)) return null;
  const principals: SpendPrincipalRow[] = [];
  for (const item of principalsRaw) {
    const record = asRecord(item);
    if (record === null) continue;
    const row = normalizeSpendPrincipalRow(record);
    if (row !== null) principals.push(row);
  }
  return { currency, original, billed, principals };
}

function normalizeSpendOrphans(raw: unknown): SpendOrphanBuckets | null {
  const orphans = asRecord(raw);
  if (!orphans) return null;
  const chatless = readFiniteNumber(orphans["chatless"]);
  const danglingChat = readFiniteNumber(orphans["danglingChat"]);
  const softDeletedChat = readFiniteNumber(orphans["softDeletedChat"]);
  if (chatless === null || danglingChat === null || softDeletedChat === null) return null;
  const result: SpendOrphanBuckets = { chatless, danglingChat, softDeletedChat };
  const softDeletedMessageRaw = orphans["softDeletedMessage"];
  if (softDeletedMessageRaw !== undefined && softDeletedMessageRaw !== null) {
    const softDeletedMessage = readFiniteNumber(softDeletedMessageRaw);
    if (softDeletedMessage === null) return null;
    result.softDeletedMessage = softDeletedMessage;
  }
  return result;
}

function normalizeSpendBuckets(raw: unknown): SpendBuckets | null {
  const buckets = asRecord(raw);
  if (!buckets) return null;
  const unpriced = readFiniteNumber(buckets["unpriced"]);
  const nullCurrency = readFiniteNumber(buckets["nullCurrency"]);
  const orphans = normalizeSpendOrphans(buckets["orphans"]);
  if (unpriced === null || nullCurrency === null || orphans === null) return null;
  return { unpriced, nullCurrency, orphans };
}

function normalizeSpendDefaultOrg(raw: unknown): SpendDefaultOrg | null | undefined {
  if (raw === null || raw === undefined) return null;
  const defaultOrg = asRecord(raw);
  if (!defaultOrg) return undefined;
  if (defaultOrg["bucket"] !== "default-org") return undefined;
  const rows = readFiniteNumber(defaultOrg["rows"]);
  if (rows === null) return undefined;
  return { bucket: "default-org", rows };
}

/**
 * Unified spend payload (`GET /system/analytics/spend`). Any malformed container
 * makes the whole body unreadable (`null`) so the UI shows a retryable error
 * instead of an empty period. Missing/null amounts are preserved as `null`;
 * structurally invalid principal rows are dropped rather than failing the body.
 */
export function normalizeSpendResponse(raw: unknown): SpendReport | null {
  const report = asRecord(raw);
  if (!report) return null;
  const days = readFiniteNumber(report["days"]);
  if (days === null) return null;
  const currenciesRaw = report["currencies"];
  if (!Array.isArray(currenciesRaw)) return null;
  const currencies: SpendCurrencyBlock[] = [];
  for (const item of currenciesRaw) {
    const block = normalizeSpendCurrencyBlock(item);
    if (block === null) return null;
    currencies.push(block);
  }
  const buckets = normalizeSpendBuckets(report["buckets"]);
  if (buckets === null) return null;
  const defaultOrg = normalizeSpendDefaultOrg(report["defaultOrg"]);
  if (defaultOrg === undefined) return null;
  return { days, currencies, buckets, defaultOrg };
}

/**
 * Distinguishes "the server answered with an unreadable body" from "the server
 * answered with no rows". Hooks throw this so TanStack Query surfaces an error
 * with retry; an empty array passes through untouched.
 */
export class AnalyticsResponseError extends Error {
  constructor() {
    super("invalid_response");
    this.name = "AnalyticsResponseError";
  }
}

export function requireRows<T>(rows: T[] | null): T[] {
  if (rows === null) throw new AnalyticsResponseError();
  return rows;
}
