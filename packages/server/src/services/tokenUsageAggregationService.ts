// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Daily analytics aggregation over WorkspaceTokenUsage — SQL-side GROUP BY.
 *
 * Why this module exists: the /tokens and /cost handlers used to transfer
 * EVERY usage row in the requested range and fold it into day buckets in JS
 * (O(rows) transport + heap). The response contract is a pure function of two
 * aggregates, so both are computed in PostgreSQL and the route receives only
 * one row per day (tokens) or per (day, currency) (costs); /cost's
 * per-currency totals are reduced from those same rows, so both views come
 * from one statement snapshot.
 *
 * The chatCost reads use the same boundary: `getChatCost` computes the
 * per-currency totals as window aggregates over the returned per-message
 * breakdown, so the totals and the breakdown share one statement snapshot
 * (the invariant the former single findMany provided) while the breakdown
 * itself stays one row per message and is therefore bounded by a single chat.
 * `getWorkspaceCostSince` groups by currency. The tenant-safety paragraph below
 * applies unchanged to all four queries; chatCost passes `null` for the
 * visibility arm because workspace membership (`requireWorkspaceAccess`) is its
 * gate, not a per-actor scope.
 *
 * TENANT SAFETY (non-negotiable): `$queryRaw` bypasses the scopedPrisma tenant
 * extension (the extension only rewrites delegate operations), so every query
 * here writes `"organizationId" = ${organizationId}` EXPLICITLY. The
 * per-actor visibility arm is `"userId" = ANY(${visibleUserIds}::text[])` and
 * is present ONLY for a restricted scope (`visibleUserIds !== null`). An
 * admin/terminal scope passes `null` and gets the org-wide aggregate; an empty
 * array is a valid restricted scope with an empty visible set and SHORT-
 * CIRCUITS to an empty result — never an unfiltered query.
 *
 * Parameterization: every value is bound through Prisma.sql tagged templates
 * (never string interpolation). The `Sql` object is passed directly to
 * `$queryRaw` so tests can inspect `.sql` / `.values` at the data-access
 * boundary.
 *
 * Result casts: every aggregate is cast to `double precision` (token sums,
 * COUNT and cost sums). This keeps `res.json` from ever receiving a BigInt
 * (Postgres SUM(int)/COUNT are bigint) and avoids the int4 overflow a `::int`
 * narrowing cast would throw above ~2.15e9.
 */

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";

export interface TokenUsageAggregationScope {
  /** Resolved tenant org (tenantContextMiddleware, D-01). */
  organizationId: string;
  /** Inclusive lower bound on createdAt. */
  since: Date;
  /**
   * `null` = admin/terminal scope — org-wide aggregate, no userId arm.
   * An array = self ∪ depth-1 sub-users; an EMPTY array is a restricted
   * scope with nothing visible and yields an empty result without a query.
   */
  visibleUserIds: string[] | null;
}

export interface DailyTokenUsageRow {
  date: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  count: number;
}

interface DailyCostRow {
  date: string;
  currency: string;
  promptCost: number;
  completionCost: number;
  totalCost: number;
}

export interface DailyCostAggregation {
  daily: DailyCostRow[];
  totalByCurrency: Record<string, number>;
}

/** Per-currency cost totals (original and client-billed). */
export interface CostTotals {
  totalByCurrency: Record<string, number>;
  billedByCurrency: Record<string, number>;
}

/** One per-message cost row — nulls preserved verbatim from the ledger. */
interface ChatCostRow {
  messageId: string;
  promptCost: number | null;
  completionCost: number | null;
  totalCost: number | null;
  billedCost: number | null;
  currency: string | null;
}

export interface ChatCostAggregation extends CostTotals {
  breakdown: ChatCostRow[];
}

export interface ChatCostScope {
  /** Resolved tenant org (tenantContextMiddleware, D-01). */
  organizationId: string;
  workspaceId: string;
  chatId: string;
  /**
   * `null` = admin/terminal scope — no userId arm (chatCost's case: workspace
   * membership is the gate). An array = self ∪ depth-1 sub-users; an EMPTY
   * array is a restricted scope with nothing visible and yields an empty
   * result without a query.
   */
  visibleUserIds: string[] | null;
}

export interface WorkspaceCostScope {
  /** Resolved tenant org (tenantContextMiddleware, D-01). */
  organizationId: string;
  workspaceId: string;
  /** Inclusive lower bound on createdAt. */
  since: Date;
  /**
   * `null` = admin/terminal scope — no userId arm (chatCost's case: workspace
   * membership is the gate). An array = self ∪ depth-1 sub-users; an EMPTY
   * array is a restricted scope with nothing visible and yields an empty
   * result without a query.
   */
  visibleUserIds: string[] | null;
}

/** Raw row aliases — quoted camelCase keeps Postgres' generated column names. */
interface DailyTokenUsageRawRow {
  date: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  count: number;
}

interface DailyCostRawRow {
  date: string;
  currency: string;
  promptCost: number;
  completionCost: number;
  totalCost: number;
}

/** Per-message row plus the per-currency window aggregates it rides on. */
interface ChatCostRawRow {
  messageId: string;
  promptCost: number | null;
  completionCost: number | null;
  totalCost: number | null;
  billedCost: number | null;
  currency: string | null;
  currencyTotal: number | null;
  currencyBilled: number | null;
}

interface CostTotalsRawRow {
  currency: string | null;
  totalCost: number | null;
  billedCost: number | null;
}

/**
 * The ONLY place the visibility arm is built. `null` (admin/terminal) emits
 * nothing; an array emits a parameterized `= ANY(text[])` predicate. Callers
 * must have already short-circuited the empty array.
 */
function visibleSetClause(
  visibleUserIds: string[] | null,
): Prisma.Sql {
  return visibleUserIds === null
    ? Prisma.empty
    : Prisma.sql`AND "userId" = ANY(${visibleUserIds}::text[])`;
}

/** A restricted scope with zero visible users can see nothing. */
function isEmptyVisibleSet(visibleUserIds: string[] | null): boolean {
  return visibleUserIds !== null && visibleUserIds.length === 0;
}

/**
 * The lower bound as a UTC wall-clock string with NO offset designator.
 * Binding a JS Date would let Postgres interpret the offset against the
 * session TimeZone when cast to `timestamp`; the formatted string is exact
 * regardless of the server's TimeZone and matches how the column is stored.
 */
function sinceAsUtcTimestamp(since: Date): string {
  return since.toISOString().replace(/Z$/, "");
}

/**
 * Daily token totals per UTC calendar day, ascending — mirrors the former
 * `createdAt.toISOString().split("T")[0]` bucketing exactly (the column is a
 * Prisma DateTime stored as UTC; `to_char` on the stored wall clock yields the
 * same YYYY-MM-DD).
 */
export async function getDailyTokenUsage(
  scope: TokenUsageAggregationScope,
): Promise<DailyTokenUsageRow[]> {
  const { organizationId, since, visibleUserIds } = scope;
  const sinceUtc = sinceAsUtcTimestamp(since);

  if (isEmptyVisibleSet(visibleUserIds)) {
    return [];
  }

  // visibleSet: raw $queryRaw bypasses the tenant extension — the org filter
  // and the conditional per-user arm are written explicitly below.
  const query = Prisma.sql`
    SELECT
      to_char("createdAt", 'YYYY-MM-DD') AS "date",
      SUM("promptTokens")::double precision AS "promptTokens",
      SUM("completionTokens")::double precision AS "completionTokens",
      SUM("totalTokens")::double precision AS "totalTokens",
      COUNT(*)::double precision AS "count"
    FROM "workspace_token_usage"
    WHERE "organizationId" = ${organizationId}
      AND "createdAt" >= ${sinceUtc}::timestamp
      ${visibleSetClause(visibleUserIds)}
    GROUP BY 1
    ORDER BY 1 ASC
  `;

  const rows = await prisma.$queryRaw<DailyTokenUsageRawRow[]>(query);

  return rows.map((row) => ({
    date: String(row.date),
    promptTokens: Number(row.promptTokens),
    completionTokens: Number(row.completionTokens),
    totalTokens: Number(row.totalTokens),
    count: Number(row.count),
  }));
}

/**
 * Per-(UTC day, currency) cost aggregates plus per-currency totals.
 *
 * ONE GROUP BY query feeds both outputs, so the daily rows and the totals come
 * from the same statement snapshot — the property the former single findMany
 * had. Totals are reduced per currency from the daily aggregates; currencies
 * are NEVER summed across each other (Phase 203 D8).
 *
 * `totalCost IS NOT NULL` keeps the original priced-row filter;
 * `COALESCE("currency", 'USD')` preserves the former `currency ?? "USD"`
 * default for the totals (and normalizes null-currency daily rows to the same
 * USD bucket the totals already used).
 *
 * Sums are cast to double precision after the aggregate so a grouped-null
 * column (all promptCost/completionCost NULL, totalCost priced) maps to 0 —
 * matching the former `Number(row.value ?? 0)` fold.
 */
export async function getDailyCostAggregation(
  scope: TokenUsageAggregationScope,
): Promise<DailyCostAggregation> {
  const { organizationId, since, visibleUserIds } = scope;
  const sinceUtc = sinceAsUtcTimestamp(since);

  if (isEmptyVisibleSet(visibleUserIds)) {
    return { daily: [], totalByCurrency: {} };
  }

  // visibleSet: raw $queryRaw bypasses the tenant extension — the org filter
  // and the conditional per-user arm are written explicitly below.
  const query = Prisma.sql`
    SELECT
      to_char("createdAt", 'YYYY-MM-DD') AS "date",
      COALESCE("currency", 'USD') AS "currency",
      COALESCE(SUM("promptCost"), 0)::double precision AS "promptCost",
      COALESCE(SUM("completionCost"), 0)::double precision AS "completionCost",
      COALESCE(SUM("totalCost"), 0)::double precision AS "totalCost"
    FROM "workspace_token_usage"
    WHERE "organizationId" = ${organizationId}
      AND "createdAt" >= ${sinceUtc}::timestamp
      AND "totalCost" IS NOT NULL
      ${visibleSetClause(visibleUserIds)}
    GROUP BY 1, 2
    ORDER BY 1 ASC, 2 ASC
  `;

  const rows = await prisma.$queryRaw<DailyCostRawRow[]>(query);

  // Totals from the SAME snapshot: reduce each currency's daily aggregates.
  // Never sum across currencies (Phase 203 D8).
  const totalByCurrency: Record<string, number> = {};
  for (const row of rows) {
    const currency = String(row.currency);
    totalByCurrency[currency] = (totalByCurrency[currency] ?? 0) + Number(row.totalCost);
  }

  return {
    daily: rows.map((row) => ({
      date: String(row.date),
      currency: String(row.currency),
      promptCost: Number(row.promptCost),
      completionCost: Number(row.completionCost),
      totalCost: Number(row.totalCost),
    })),
    totalByCurrency,
  };
}

/**
 * Per-chat per-message breakdown plus per-currency totals (original and
 * client-billed).
 *
 * ONE statement: the totals are window aggregates over the very rows returned
 * as the breakdown, so the totals always equal the sum of the breakdown and
 * both come from one snapshot — the invariant the former single findMany had.
 * The breakdown stays one row per message by contract, bounded by a single
 * chat; only the fold moved to the database.
 *
 * Null preservation is exact: an unpriced row keeps null costs and a null
 * currency in the breakdown, and is skipped from the totals (the former
 * `totalCost === null || !currency` fold). The billed total uses the
 * per-row `billedCost ?? totalCost` fallback (client expense view).
 */
export async function getChatCost(
  scope: ChatCostScope,
): Promise<ChatCostAggregation> {
  const { organizationId, workspaceId, chatId, visibleUserIds } = scope;

  if (isEmptyVisibleSet(visibleUserIds)) {
    return { totalByCurrency: {}, billedByCurrency: {}, breakdown: [] };
  }

  // visibleSet: raw $queryRaw bypasses the tenant extension — the org filter
  // and the conditional per-user arm are written explicitly below.
  const query = Prisma.sql`
    SELECT
      "id" AS "messageId",
      "promptCost"::double precision,
      "completionCost"::double precision,
      "totalCost"::double precision,
      "billedCost"::double precision,
      "currency",
      SUM("totalCost") OVER (PARTITION BY "currency")::double precision AS "currencyTotal",
      SUM(COALESCE("billedCost", "totalCost")) OVER (PARTITION BY "currency")::double precision AS "currencyBilled"
    FROM "workspace_token_usage"
    WHERE "organizationId" = ${organizationId}
      AND "workspaceId" = ${workspaceId}
      AND "chatId" = ${chatId}
      ${visibleSetClause(visibleUserIds)}
    ORDER BY "createdAt" ASC
  `;

  const rows = await prisma.$queryRaw<ChatCostRawRow[]>(query);

  const asNumber = (value: number | null): number | null =>
    value === null ? null : Number(value);

  const totalByCurrency: Record<string, number> = {};
  const billedByCurrency: Record<string, number> = {};
  const seenCurrencies = new Set<string>();
  const breakdown: ChatCostRow[] = [];

  for (const row of rows) {
    breakdown.push({
      messageId: String(row.messageId),
      promptCost: asNumber(row.promptCost),
      completionCost: asNumber(row.completionCost),
      totalCost: asNumber(row.totalCost),
      billedCost: asNumber(row.billedCost),
      currency: row.currency === null ? null : String(row.currency),
    });

    // The window aggregates repeat on every row of a currency partition —
    // record each currency once, from its first row.
    // An empty-string currency is as unusable as NULL: the former
    // `!currency` fold skipped both, so the totals must too.
    if (row.currency === null || row.currency === "" || row.currencyTotal === null) continue;
    const currency = String(row.currency);
    if (seenCurrencies.has(currency)) continue;
    seenCurrencies.add(currency);
    totalByCurrency[currency] = Number(row.currencyTotal);
    billedByCurrency[currency] = Number(row.currencyBilled ?? 0);
  }

  return { totalByCurrency, billedByCurrency, breakdown };
}

/**
 * Per-currency cost totals from an inclusive lower bound, one row per currency.
 *
 * A null-currency partition is skipped and an all-NULL summed partition (no
 * priced row) is skipped too — exactly the rows the former per-row fold
 * ignored. `since` is bound as a UTC wall clock and cast to `timestamp`, so the
 * bound cannot shift with the session TimeZone.
 */
export async function getWorkspaceCostSince(
  scope: WorkspaceCostScope,
): Promise<CostTotals> {
  const { organizationId, workspaceId, since, visibleUserIds } = scope;
  const sinceUtc = sinceAsUtcTimestamp(since);

  if (isEmptyVisibleSet(visibleUserIds)) {
    return { totalByCurrency: {}, billedByCurrency: {} };
  }

  // visibleSet: raw $queryRaw bypasses the tenant extension — the org filter
  // and the conditional per-user arm are written explicitly below.
  const query = Prisma.sql`
    SELECT
      "currency",
      SUM("totalCost")::double precision AS "totalCost",
      SUM(COALESCE("billedCost", "totalCost"))::double precision AS "billedCost"
    FROM "workspace_token_usage"
    WHERE "organizationId" = ${organizationId}
      AND "workspaceId" = ${workspaceId}
      AND "createdAt" >= ${sinceUtc}::timestamp
      ${visibleSetClause(visibleUserIds)}
    GROUP BY 1
    ORDER BY 1 ASC
  `;

  const rows = await prisma.$queryRaw<CostTotalsRawRow[]>(query);

  const totalByCurrency: Record<string, number> = {};
  const billedByCurrency: Record<string, number> = {};

  for (const row of rows) {
    // Empty string treated as absent, matching the former `!currency` fold.
    if (row.currency === null || row.currency === "" || row.totalCost === null) continue;
    const currency = String(row.currency);
    totalByCurrency[currency] = Number(row.totalCost);
    billedByCurrency[currency] = Number(row.billedCost ?? 0);
  }

  return { totalByCurrency, billedByCurrency };
}
