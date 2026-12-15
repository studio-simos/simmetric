// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 269 (SPEND-VIEW-01, D-05/D-06/D-07/D-09/D-10) — read-only spend
 * aggregation over the `workspace_token_usage` ledger.
 *
 * ONE parameterized `Prisma.sql` statement: a CTE classifies each ledger row's
 * attribution (widget -> connector -> user -> unattributed) and orphan kind,
 * then a single outer GROUP BY over
 * (currency, principal_type, principal_id, principal_name) emits priced
 * aggregates plus FILTER counters for the explicit N/D and orphan buckets.
 *
 * TENANT SAFETY (non-negotiable): `$queryRaw` bypasses the scopedPrisma tenant
 * extension (the extension only rewrites delegate operations), so this query
 * writes `"organizationId" = ${organizationId}` EXPLICITLY. The visibility
 * predicate is bucket-aware (D-09): widget/connector rows are scoped by
 * ownership (`Widget.createdBy` / `ChatConnector.createdBy`) and every other
 * row by the ledger principal (`r."userId"`). An admin scope passes `null` and
 * emits no per-user arm; an EMPTY restricted scope short-circuits to the empty
 * payload without running a query.
 *
 * D-07: a null or blank currency is never COALESCEd to a default currency and
 * no FX conversion happens — those rows stay out of every currency block and
 * are counted in `nullCurrency`. The ledger carries no message link, so
 * `softDeletedMessage` is never fabricated.
 *
 * Parameterization: every value is bound through Prisma.sql tagged templates
 * (never string interpolation). The `Sql` object is passed directly to
 * `$queryRaw` so tests can inspect `.sql` / `.values` at the data-access
 * boundary. Every aggregate is cast to `double precision` and mapped
 * defensively so `res.json` never receives BigInt or Decimal.
 */

import { Prisma } from "@prisma/client";
import {
  DEFAULT_ORG_BUCKET,
  DEFAULT_ORG_ID,
  type SpendAggregation,
  type SpendCurrencyBlock,
  type SpendPrincipalRow,
  type SpendPrincipalType,
} from "@simmetric-chat/shared";
import prisma from "../utils/prisma";

export interface SpendAggregationScope {
  /** Resolved tenant org (tenantContextMiddleware, D-01). */
  organizationId: string;
  /** Inclusive lower bound on createdAt. */
  since: Date;
  /**
   * `null` = admin/terminal scope — org-wide aggregate, no visibility arm.
   * An array = self ∪ depth-1 sub-users; an EMPTY array is a restricted
   * scope with nothing visible and yields the empty payload without a query.
   */
  visibleUserIds: string[] | null;
}

interface SpendAggregationRawRow {
  currency: string | null;
  principal_type: string | null;
  principal_id: string | null;
  principal_name: string | null;
  runs: number | string | null;
  tokens: number | string | null;
  original: number | string | null;
  billed: number | string | null;
  unpriced: number | string | null;
  null_currency: number | string | null;
  chatless: number | string | null;
  dangling_chat: number | string | null;
  soft_deleted_chat: number | string | null;
}

const PRINCIPAL_RANK: Record<SpendPrincipalType, number> = {
  widget: 0,
  connector: 1,
  user: 2,
  unattributed: 3,
};

/**
 * The lower bound as a UTC wall-clock string with NO offset designator.
 * Binding a JS Date would let Postgres interpret the offset against the
 * session TimeZone when cast to `timestamp`; the formatted string is exact
 * regardless of the server's TimeZone and matches how the column is stored.
 */
function sinceAsUtcTimestamp(since: Date): string {
  return since.toISOString().replace(/Z$/, "");
}

/** A restricted scope with zero visible users can see nothing. */
function isEmptyVisibleSet(visibleUserIds: string[] | null): boolean {
  return visibleUserIds !== null && visibleUserIds.length === 0;
}

/**
 * Two-axis visibility predicate bound inside the single statement (D-09/D-10):
 * ownership for widget/connector rows, ledger principal otherwise. `null`
 * (admin/terminal) emits nothing.
 */
function visibilityClause(visibleUserIds: string[] | null): Prisma.Sql {
  return visibleUserIds === null
    ? Prisma.empty
    : Prisma.sql`
      AND (CASE
        WHEN w."id" IS NOT NULL THEN w."createdBy" = ANY(${visibleUserIds}::text[])
        WHEN co."id" IS NOT NULL THEN co."createdBy" = ANY(${visibleUserIds}::text[])
        ELSE r."userId" = ANY(${visibleUserIds}::text[])
      END)
    `;
}

function emptyAggregation(): SpendAggregation {
  return {
    currencies: [],
    buckets: {
      unpriced: 0,
      nullCurrency: 0,
      orphans: { chatless: 0, danglingChat: 0, softDeletedChat: 0 },
    },
    defaultOrg: null,
  };
}

function toNumber(value: number | string | null | undefined): number {
  return Number(value ?? 0);
}

function toNullableNumber(
  value: number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  return Number(value);
}

function toPrincipalType(value: string | null): SpendPrincipalType {
  return value === "widget" || value === "connector" || value === "user"
    ? value
    : "unattributed";
}

function mapRows(
  rows: SpendAggregationRawRow[],
  organizationId: string,
): SpendAggregation {
  const buckets: SpendAggregation["buckets"] = {
    unpriced: 0,
    nullCurrency: 0,
    orphans: { chatless: 0, danglingChat: 0, softDeletedChat: 0 },
  };
  const blocks = new Map<string, SpendCurrencyBlock>();
  let totalRows = 0;

  for (const row of rows) {
    const currency =
      row.currency === null || row.currency === undefined
        ? null
        : String(row.currency);
    const runs = toNumber(row.runs);
    const tokens = toNumber(row.tokens);
    const original = toNumber(row.original);
    const billed = toNullableNumber(row.billed);
    const unpriced = toNumber(row.unpriced);
    const nullCurrency = toNumber(row.null_currency);
    const chatless = toNumber(row.chatless);
    const danglingChat = toNumber(row.dangling_chat);
    const softDeletedChat = toNumber(row.soft_deleted_chat);

    buckets.unpriced += unpriced;
    buckets.nullCurrency += nullCurrency;
    buckets.orphans.chatless += chatless;
    buckets.orphans.danglingChat += danglingChat;
    buckets.orphans.softDeletedChat += softDeletedChat;
    totalRows += runs + unpriced + nullCurrency;

    if (currency === null || currency.length === 0 || runs <= 0) {
      continue;
    }

    const principal: SpendPrincipalRow = {
      type: toPrincipalType(row.principal_type),
      id: String(row.principal_id ?? ""),
      name:
        row.principal_name === null || row.principal_name === undefined
          ? null
          : String(row.principal_name),
      runs,
      tokens,
      original,
      billed,
    };

    let block = blocks.get(currency);
    if (block === undefined) {
      block = { currency, original: 0, billed: null, principals: [] };
      blocks.set(currency, block);
    }
    block.original += original;
    if (billed !== null) {
      block.billed = (block.billed ?? 0) + billed;
    }
    block.principals.push(principal);
  }

  const currencies = [...blocks.values()].sort((a, b) =>
    a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0,
  );
  for (const block of currencies) {
    // Stable sort keeps the server order within a rank (principal_id ASC).
    block.principals.sort(
      (a, b) => PRINCIPAL_RANK[a.type] - PRINCIPAL_RANK[b.type],
    );
  }

  return {
    currencies,
    buckets,
    defaultOrg:
      organizationId === DEFAULT_ORG_ID
        ? { bucket: DEFAULT_ORG_BUCKET, rows: totalRows }
        : null,
  };
}

/**
 * Read-only spend aggregation over the ledger for one organization and time
 * window. ONE statement with a single outer GROUP BY; zero writes, zero
 * migrations, no UNION with any other view.
 */
export async function getSpendAggregation(
  scope: SpendAggregationScope,
): Promise<SpendAggregation> {
  const { organizationId, since, visibleUserIds } = scope;
  const sinceUtc = sinceAsUtcTimestamp(since);

  if (isEmptyVisibleSet(visibleUserIds)) {
    return emptyAggregation();
  }

  // visibleSet: raw $queryRaw bypasses the tenant extension — the org filter
  // and the bucket-aware visibility arm are written explicitly below.
  const query = Prisma.sql`
    WITH attributed AS (
      SELECT
        r."totalTokens" AS "totalTokens",
        r."totalCost" AS "totalCost",
        r."billedCost" AS "billedCost",
        NULLIF(btrim(r."currency"), '') AS "currency",
        CASE
          WHEN w."id" IS NOT NULL THEN 'widget'
          WHEN co."id" IS NOT NULL THEN 'connector'
          WHEN r."userId" IS NOT NULL AND r."userId" <> '' AND u."id" IS NOT NULL THEN 'user'
          ELSE 'unattributed'
        END AS "principal_type",
        CASE
          WHEN w."id" IS NOT NULL THEN w."id"
          WHEN co."id" IS NOT NULL THEN co."id"
          ELSE r."userId"
        END AS "principal_id",
        CASE
          WHEN w."id" IS NOT NULL THEN w."name"
          WHEN co."id" IS NOT NULL THEN co."name"
          WHEN r."userId" IS NOT NULL AND r."userId" <> '' AND u."id" IS NOT NULL THEN u."username"
          ELSE NULL
        END AS "principal_name",
        CASE
          WHEN r."chatId" IS NULL THEN 'chatless'
          WHEN c."id" IS NULL THEN 'danglingChat'
          WHEN c."deletedAt" IS NOT NULL THEN 'softDeletedChat'
          ELSE NULL
        END AS "orphan_kind"
      FROM "workspace_token_usage" r
      LEFT JOIN "chats" c ON c."id" = r."chatId"
      LEFT JOIN "widget_sessions" ws ON ws."id" = c."widgetSessionId"
      LEFT JOIN "widgets" w ON w."id" = ws."widgetId"
      LEFT JOIN LATERAL (
        SELECT cs."connectorId"
        FROM "connector_sessions" cs
        WHERE cs."chatId" = c."id"
        ORDER BY cs."createdAt" ASC, cs."id" ASC
        LIMIT 1
      ) cs ON TRUE
      LEFT JOIN "chat_connectors" co ON co."id" = cs."connectorId"
      LEFT JOIN "users" u ON u."id" = r."userId"
      WHERE r."organizationId" = ${organizationId}
        AND r."createdAt" >= ${sinceUtc}::timestamp
        ${visibilityClause(visibleUserIds)}
    )
    SELECT
      "currency",
      "principal_type",
      "principal_id",
      "principal_name",
      COUNT(*) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NOT NULL)::double precision AS "runs",
      COALESCE(SUM("totalTokens") FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NOT NULL), 0)::double precision AS "tokens",
      SUM("totalCost"::numeric) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NOT NULL)::double precision AS "original",
      SUM(COALESCE("billedCost", "totalCost")::numeric) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NOT NULL)::double precision AS "billed",
      COUNT(*) FILTER (WHERE "totalCost" IS NULL)::double precision AS "unpriced",
      COUNT(*) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NULL)::double precision AS "null_currency",
      COUNT(*) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NOT NULL AND "orphan_kind" = 'chatless')::double precision AS "chatless",
      COUNT(*) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NOT NULL AND "orphan_kind" = 'danglingChat')::double precision AS "dangling_chat",
      COUNT(*) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NOT NULL AND "orphan_kind" = 'softDeletedChat')::double precision AS "soft_deleted_chat"
    FROM attributed
    GROUP BY "currency", "principal_type", "principal_id", "principal_name"
    ORDER BY "currency" ASC NULLS LAST,
      CASE "principal_type"
        WHEN 'widget' THEN 0
        WHEN 'connector' THEN 1
        WHEN 'user' THEN 2
        ELSE 3
      END ASC,
      "principal_id" ASC
  `;

  const rows = await prisma.$queryRaw<SpendAggregationRawRow[]>(query);

  return mapRows(rows, organizationId);
}
