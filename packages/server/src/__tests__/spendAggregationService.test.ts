// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 269 (SPEND-VIEW-01 / SPEND-VIEW-05) — `spendAggregationService` is the
 * ONLY data-access boundary for the unified admin spend view. `$queryRaw`
 * bypasses the scopedPrisma tenant extension, so these tests pin the SQL
 * contract at the boundary:
 *
 *   1. one read-only SELECT with exactly one GROUP BY, no UNION, no write
 *      keyword and no `COALESCE("currency", ...)` default;
 *   2. explicit `"organizationId" = ?` and a UTC wall-clock
 *      `"createdAt" >= ?::timestamp` bound;
 *   3. a visibility arm present ONLY for a restricted scope, bound as a
 *      `text[]` parameter — an empty visible set short-circuits without a
 *      query;
 *   4. JSON-safe mapping of raw rows, ordered attribution and explicit buckets.
 */

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: { $queryRaw: jest.fn() },
}));

import {
  DEFAULT_ORG_BUCKET,
  DEFAULT_ORG_ID,
} from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { getSpendAggregation } from "../services/spendAggregationService";

const p = prisma as unknown as { $queryRaw: jest.Mock };

const ORG_ID = "org-spend-1";
const SINCE = new Date("2025-01-01T00:00:00.000Z");

interface SqlArg {
  sql: string;
  values: unknown[];
}

/** The service passes a Prisma.Sql object as the single $queryRaw argument. */
function queryAt(index = 0): SqlArg {
  const arg = p.$queryRaw.mock.calls[index]?.[0] as Partial<SqlArg> | undefined;
  return {
    sql: String(arg?.sql ?? ""),
    values: (arg?.values ?? []) as unknown[],
  };
}

/** Values are bound parameters — a substring match would prove interpolation. */
function expectNotInterpolated(sql: string, ...needles: string[]) {
  for (const needle of needles) {
    expect(sql).not.toContain(needle);
  }
}

function rawRow(overrides: Record<string, unknown> = {}) {
  return {
    currency: "USD",
    principal_type: "widget",
    principal_id: "widget-1",
    principal_name: "Support bot",
    runs: 1,
    tokens: 10,
    original: 1,
    billed: 1,
    unpriced: 0,
    null_currency: 0,
    chatless: 0,
    dangling_chat: 0,
    soft_deleted_chat: 0,
    ...overrides,
  };
}

beforeEach(() => {
  jest.resetAllMocks();
});

describe("getSpendAggregation — single-GROUP-BY read-only SQL boundary", () => {
  it("admin scope: explicit org filter, UTC bound, one GROUP BY, no write/UNION/currency default, no visibility arm", async () => {
    p.$queryRaw.mockResolvedValue([]);

    await getSpendAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(p.$queryRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = queryAt();
    expect(sql).toContain('FROM "workspace_token_usage"');
    expect(sql).toContain('"organizationId" = ?');
    expect(sql).toContain('"createdAt" >= ?::timestamp');
    expect(sql.match(/\bGROUP\s+BY\b/gi) ?? []).toHaveLength(1);
    expect(sql).not.toMatch(/\bUNION\b/i);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i);
    expect(sql).not.toContain('COALESCE("currency"');
    expect(sql).not.toContain("= ANY(?::text[])");
    expect(sql).toContain("LEFT JOIN LATERAL");
    expect(sql).toContain("LIMIT 1");

    expect(values).toHaveLength(2);
    expect(values[0]).toBe(ORG_ID);
    expect(values[1]).toBe(SINCE.toISOString().replace(/Z$/, ""));
    expect(String(values[1])).not.toMatch(/Z$/);
    expectNotInterpolated(sql, ORG_ID, "2025-01-01");
  });

  it("empty visible set returns the empty payload and never calls $queryRaw", async () => {
    const result = await getSpendAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: [],
    });

    expect(result).toEqual({
      currencies: [],
      buckets: {
        unpriced: 0,
        nullCurrency: 0,
        orphans: { chatless: 0, danglingChat: 0, softDeletedChat: 0 },
      },
      defaultOrg: null,
    });
    expect(p.$queryRaw).not.toHaveBeenCalled();
  });
});

describe("getSpendAggregation — row mapping and attribution order", () => {
  it("maps raw rows to per-currency blocks, orders principals widget -> connector -> user -> unattributed, aggregates buckets and keeps defaultOrg null for a non-default org", async () => {
    p.$queryRaw.mockResolvedValue([
      rawRow({
        principal_type: "user",
        principal_id: "user-1",
        principal_name: "alice",
        runs: 1,
        tokens: 30,
        original: "0.5",
        billed: "0.6",
        unpriced: 1,
        null_currency: 2,
        chatless: 1,
      }),
      rawRow({
        principal_type: "unattributed",
        principal_id: "",
        principal_name: null,
        runs: 1,
        tokens: 5,
        original: 0.1,
        billed: null,
      }),
      rawRow({
        principal_type: "connector",
        principal_id: "connector-1",
        principal_name: "Telegram",
        runs: 1,
        tokens: 20,
        original: 0.25,
        billed: 0.3,
        dangling_chat: 1,
      }),
      rawRow({
        principal_type: "widget",
        principal_id: "widget-1",
        principal_name: "Support bot",
        runs: 2,
        tokens: 100,
        original: 1.25,
        billed: 1.5,
        soft_deleted_chat: 1,
      }),
      rawRow({
        currency: "EUR",
        principal_type: "widget",
        principal_id: "widget-2",
        principal_name: "EU bot",
        runs: 3,
        tokens: 60,
        original: 2,
        billed: 2.4,
      }),
      rawRow({
        currency: null,
        principal_type: "user",
        principal_id: "user-1",
        principal_name: "alice",
        runs: 0,
        tokens: 0,
        original: null,
        billed: null,
        unpriced: 2,
        null_currency: 1,
      }),
    ]);

    const result = await getSpendAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(result.currencies.map((block) => block.currency)).toEqual([
      "EUR",
      "USD",
    ]);
    const usd = result.currencies.find((block) => block.currency === "USD")!;
    expect(usd.principals.map((row) => row.type)).toEqual([
      "widget",
      "connector",
      "user",
      "unattributed",
    ]);
    expect(usd.principals.map((row) => row.id)).toEqual([
      "widget-1",
      "connector-1",
      "user-1",
      "",
    ]);
    expect(usd.original).toBeCloseTo(0.5 + 0.1 + 0.25 + 1.25, 10);
    expect(usd.billed).toBeCloseTo(0.6 + 0.3 + 1.5, 10);
    expect(usd.principals[0]).toMatchObject({
      type: "widget",
      id: "widget-1",
      name: "Support bot",
      runs: 2,
      tokens: 100,
      original: 1.25,
      billed: 1.5,
    });
    expect(usd.principals[3]?.name).toBeNull();
    expect(result.currencies[0]).toMatchObject({
      currency: "EUR",
      original: 2,
      billed: 2.4,
    });
    expect(result.buckets).toEqual({
      unpriced: 3,
      nullCurrency: 3,
      orphans: { chatless: 1, danglingChat: 1, softDeletedChat: 1 },
    });
    expect(result.buckets.orphans).not.toHaveProperty("softDeletedMessage");
    expect(result.defaultOrg).toBeNull();
  });
});

describe("getSpendAggregation — visibility, buckets and attribution pins", () => {
  it("restricted scope: the visibility array is bound, never interpolated, and the CASE uses the bucket-aware ownership arms", async () => {
    p.$queryRaw.mockResolvedValue([]);

    await getSpendAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: ["user-self", "user-sub"],
    });

    const { sql, values } = queryAt();
    expect(sql).toContain('w."createdBy" = ANY(?::text[])');
    expect(sql).toContain('co."createdBy" = ANY(?::text[])');
    expect(sql).toContain('r."userId" = ANY(?::text[])');
    expect(values[0]).toBe(ORG_ID);
    expect(values[1]).toBe(SINCE.toISOString().replace(/Z$/, ""));
    expect(values).toContainEqual(["user-self", "user-sub"]);
    expectNotInterpolated(sql, "user-self", "user-sub");
    expect(sql.match(/\bGROUP\s+BY\b/gi) ?? []).toHaveLength(1);
    expect(sql).not.toMatch(/\bUNION\b/i);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE)\b/i);
    expect(sql).not.toContain('COALESCE("currency"');
  });

  it("emits FILTER counters for N/D and the three ledger orphan kinds and keeps the precedence widget before connector before user before unattributed", async () => {
    p.$queryRaw.mockResolvedValue([]);

    await getSpendAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    const { sql } = queryAt();
    expect(sql).toContain(
      'COUNT(*) FILTER (WHERE "totalCost" IS NULL)::double precision AS "unpriced"',
    );
    expect(sql).toContain(
      'COUNT(*) FILTER (WHERE "totalCost" IS NOT NULL AND "currency" IS NULL)::double precision AS "null_currency"',
    );
    expect(sql).toContain(`"orphan_kind" = 'chatless'`);
    expect(sql).toContain(`"orphan_kind" = 'danglingChat'`);
    expect(sql).toContain(`"orphan_kind" = 'softDeletedChat'`);
    expect(sql).not.toContain("softDeletedMessage");

    const widget = sql.indexOf("'widget'");
    const connector = sql.indexOf("'connector'");
    const user = sql.indexOf("'user'");
    const unattributed = sql.indexOf("'unattributed'");
    expect(widget).toBeGreaterThanOrEqual(0);
    expect(connector).toBeGreaterThan(widget);
    expect(user).toBeGreaterThan(connector);
    expect(unattributed).toBeGreaterThan(user);
  });

  it("maps string-encoded numeric raw values to JSON-safe numbers and never invents a default currency", async () => {
    p.$queryRaw.mockResolvedValue([
      rawRow({
        currency: "EUR",
        principal_type: "widget",
        principal_id: "widget-1",
        principal_name: "Support bot",
        runs: "2",
        tokens: "42",
        original: "0.123456",
        billed: "0.2",
        unpriced: "0",
        null_currency: "0",
        chatless: "0",
        dangling_chat: "0",
        soft_deleted_chat: "0",
      }),
      rawRow({
        currency: null,
        principal_type: "user",
        principal_id: "user-null",
        principal_name: null,
        runs: "0",
        tokens: "0",
        original: null,
        billed: null,
        unpriced: "0",
        null_currency: "1",
        chatless: "0",
        dangling_chat: "0",
        soft_deleted_chat: "0",
      }),
    ]);

    const result = await getSpendAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(result.currencies).toHaveLength(1);
    expect(result.currencies[0]).toMatchObject({
      currency: "EUR",
      original: 0.123456,
      billed: 0.2,
    });
    const principal = result.currencies[0]!.principals[0]!;
    expect(principal.runs).toBe(2);
    expect(principal.tokens).toBe(42);
    expect(principal.original).toBeCloseTo(0.123456, 10);
    expect(principal.billed).toBe(0.2);
    expect(typeof principal.runs).toBe("number");
    expect(typeof principal.tokens).toBe("number");
    expect(typeof principal.original).toBe("number");
    expect(typeof principal.billed).toBe("number");
    expect(result.buckets.nullCurrency).toBe(1);
    expect(result.currencies.map((block) => block.currency)).not.toContain(
      "USD",
    );
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  it("defaultOrg rows sum runs + unpriced + null_currency across every group only for DEFAULT_ORG_ID", async () => {
    p.$queryRaw.mockResolvedValue([
      rawRow({
        principal_type: "widget",
        principal_id: "widget-1",
        runs: 2,
        unpriced: 1,
        null_currency: 0,
      }),
      rawRow({
        currency: "EUR",
        principal_type: "user",
        principal_id: "user-1",
        runs: 1,
        unpriced: 2,
        null_currency: 3,
      }),
      rawRow({
        currency: null,
        principal_type: "user",
        principal_id: "user-1",
        runs: 0,
        original: null,
        billed: null,
        unpriced: 0,
        null_currency: 4,
      }),
    ]);

    const result = await getSpendAggregation({
      organizationId: DEFAULT_ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(result.defaultOrg).toEqual({
      bucket: DEFAULT_ORG_BUCKET,
      rows: 2 + 1 + 0 + 1 + 2 + 3 + 0 + 0 + 4,
    });
  });

  it("orders principals widget -> connector -> user -> unattributed stably within a rank for one currency block", async () => {
    p.$queryRaw.mockResolvedValue([
      rawRow({
        principal_type: "unattributed",
        principal_id: "",
        principal_name: null,
      }),
      rawRow({
        principal_type: "user",
        principal_id: "user-1",
        principal_name: "alice",
      }),
      rawRow({
        principal_type: "connector",
        principal_id: "connector-1",
        principal_name: "Slack",
      }),
      rawRow({
        principal_type: "widget",
        principal_id: "widget-2",
        principal_name: "Bot 2",
      }),
      rawRow({
        principal_type: "widget",
        principal_id: "widget-1",
        principal_name: "Bot 1",
      }),
    ]);

    const result = await getSpendAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(result.currencies).toHaveLength(1);
    expect(result.currencies[0]!.principals.map((row) => row.type)).toEqual([
      "widget",
      "widget",
      "connector",
      "user",
      "unattributed",
    ]);
    // Stable within the widget rank: the raw server row order is kept.
    expect(
      result.currencies[0]!.principals
        .filter((row) => row.type === "widget")
        .map((row) => row.id),
    ).toEqual(["widget-2", "widget-1"]);
  });
});
