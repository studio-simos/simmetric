// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Debug 2026-11-18 (analytics-sql-aggregation) — the /tokens and /cost
 * aggregation service is the ONLY data-access boundary for those two
 * endpoints. `$queryRaw` bypasses the scopedPrisma tenant extension, so these
 * tests pin the two non-negotiable properties at that boundary:
 *
 *   1. every query text carries `"organizationId" = ?` and every parameter
 *      list carries the org id (never interpolated into the SQL text);
 *   2. the visibleSet arm `"userId" = ANY(?::text[])` appears ONLY for a
 *      restricted scope, with the array as a bound parameter — and an EMPTY
 *      array short-circuits to an empty result instead of an unfiltered query.
 *
 * Row mapping is pinned too: `::double precision` casts plus the
 * service's Number()/String() normalization keep BigInt/Decimal out of
 * `res.json`.
 */

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: { $queryRaw: jest.fn() },
}));

import prisma from "../utils/prisma";
import {
  getChatCost,
  getDailyCostAggregation,
  getDailyTokenUsage,
  getWorkspaceCostSince,
} from "../services/tokenUsageAggregationService";

const p = prisma as unknown as { $queryRaw: jest.Mock };

const ORG_ID = "org-aggregation-1";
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

beforeEach(() => {
  jest.resetAllMocks();
});

describe("getDailyTokenUsage — SQL-side daily token aggregation", () => {
  it("admin scope: org filter always present, NO userId arm, one row per day", async () => {
    p.$queryRaw.mockResolvedValue([
      { date: "2026-01-05", promptTokens: 100, completionTokens: 50, totalTokens: 150, count: 1 },
    ]);

    const result = await getDailyTokenUsage({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    const { sql, values } = queryAt();
    expect(sql).toContain('FROM "workspace_token_usage"');
    // TENANT SAFETY: raw SQL must carry the org filter itself.
    expect(sql).toContain('"organizationId" = ?');
    // Preserved contract: UTC day bucket by YYYY-MM-DD.
    expect(sql).toContain(`to_char("createdAt", 'YYYY-MM-DD')`);
    // JSON-safe casts (SUM(int) is bigint; COUNT is bigint).
    expect(sql).toContain('SUM("promptTokens")::double precision');
    expect(sql).toContain('SUM("completionTokens")::double precision');
    expect(sql).toContain('SUM("totalTokens")::double precision');
    expect(sql).toContain('COUNT(*)::double precision');
    // Admin/terminal: no per-user arm.
    expect(sql).not.toContain('"userId"');

    expect(values).toHaveLength(2);
    expect(values[0]).toBe(ORG_ID);
    expect(values[1]).toBe(SINCE.toISOString().replace(/Z$/, "")); // UTC wall clock, no offset
    expectNotInterpolated(sql, ORG_ID, ORG_ID.slice(0, 4));

    expect(result).toEqual([
      { date: "2026-01-05", promptTokens: 100, completionTokens: 50, totalTokens: 150, count: 1 },
    ]);
  });

  it("restricted scope: the visibleSet arm is parameterized as a text[]", async () => {
    p.$queryRaw.mockResolvedValue([]);

    await getDailyTokenUsage({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: ["user-self", "user-sub"],
    });

    const { sql, values } = queryAt();
    expect(sql).toContain('AND "userId" = ANY(?::text[])');
    expect(values[0]).toBe(ORG_ID);
    expect(values).toContainEqual(["user-self", "user-sub"]);
    expectNotInterpolated(sql, "user-self", "user-sub");
  });

  it("empty visible set → empty result and NO query (never an unfiltered scan)", async () => {
    const result = await getDailyTokenUsage({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: [],
    });

    expect(result).toEqual([]);
    expect(p.$queryRaw).not.toHaveBeenCalled();
  });

  it("normalizes row fields to JSON-safe types (no BigInt / Decimal leaks)", async () => {
    // pg may surface numeric columns as strings depending on the driver path;
    // the service maps defensively so res.json only ever sees numbers.
    p.$queryRaw.mockResolvedValue([
      { date: "2026-01-05", promptTokens: "100", completionTokens: "50", totalTokens: "150", count: "2" },
    ]);

    const [row] = await getDailyTokenUsage({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(row).toEqual({
      date: "2026-01-05",
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      count: 2,
    });
    expect(typeof row!.promptTokens).toBe("number");
    expect(typeof row!.count).toBe("number");
  });
});

describe("getDailyCostAggregation — per-currency SQL aggregation", () => {
  it("admin scope: the query carries the org filter, no userId arm, and the D8 cost shape", async () => {
    p.$queryRaw.mockResolvedValue([
      { date: "2026-01-05", currency: "USD", promptCost: 0.01, completionCost: 0.02, totalCost: 0.03 },
    ]);

    const result = await getDailyCostAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(p.$queryRaw).toHaveBeenCalledTimes(1); // one snapshot feeds daily + totals
    const { sql, values } = queryAt();
    expect(sql).toContain(`to_char("createdAt", 'YYYY-MM-DD')`);
    expect(sql).toContain('COALESCE("currency", \'USD\')');
    expect(sql).toContain('AND "totalCost" IS NOT NULL');
    expect(sql).toContain('COALESCE(SUM("promptCost"), 0)::double precision');
    expect(sql).toContain('COALESCE(SUM("completionCost"), 0)::double precision');
    expect(sql).toContain('COALESCE(SUM("totalCost"), 0)::double precision');
    expect(sql).toContain('"organizationId" = ?'); // TENANT SAFETY
    expect(sql).not.toContain('"userId"'); // ARG PIN
    expect(values[0]).toBe(ORG_ID);
    expectNotInterpolated(sql, ORG_ID);

    expect(result).toEqual({
      daily: [{ date: "2026-01-05", currency: "USD", promptCost: 0.01, completionCost: 0.02, totalCost: 0.03 }],
      totalByCurrency: { USD: 0.03 },
    });
  });

  it("restricted scope: the query carries the visibleSet arm and the bound array", async () => {
    p.$queryRaw.mockResolvedValue([]);

    await getDailyCostAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: ["user-self", "user-sub"],
    });

    expect(p.$queryRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = queryAt();
    expect(sql).toContain('AND "userId" = ANY(?::text[])');
    expect(values[0]).toBe(ORG_ID);
    expect(values).toContainEqual(["user-self", "user-sub"]);
  });

  it("per-currency totals are reduced from the daily aggregate — never cross-currency", async () => {
    p.$queryRaw.mockResolvedValue([
      { date: "2026-01-05", currency: "USD", promptCost: 0, completionCost: 0, totalCost: 1 },
      { date: "2026-01-06", currency: "USD", promptCost: 0, completionCost: 0, totalCost: 2 },
      { date: "2026-01-05", currency: "EUR", promptCost: 0, completionCost: 0, totalCost: 5 },
    ]);

    const result = await getDailyCostAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(result.totalByCurrency).toEqual({ USD: 3, EUR: 5 });
    expect(result.daily).toHaveLength(3);
  });

  it("empty visible set → empty daily/totals and NO query", async () => {
    const result = await getDailyCostAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: [],
    });

    expect(result).toEqual({ daily: [], totalByCurrency: {} });
    expect(p.$queryRaw).not.toHaveBeenCalled();
  });

  it("normalizes cost row fields to JSON-safe numbers (Decimal/BigInt never reach res.json)", async () => {
    p.$queryRaw.mockResolvedValue([
      { date: "2026-01-05", currency: "EUR", promptCost: "0.1", completionCost: "0.2", totalCost: "0.3" },
    ]);

    const result = await getDailyCostAggregation({
      organizationId: ORG_ID,
      since: SINCE,
      visibleUserIds: null,
    });

    expect(result).toEqual({
      daily: [{ date: "2026-01-05", currency: "EUR", promptCost: 0.1, completionCost: 0.2, totalCost: 0.3 }],
      totalByCurrency: { EUR: 0.3 },
    });
    expect(typeof result.daily[0]!.totalCost).toBe("number");
    expect(typeof result.totalByCurrency.EUR).toBe("number");
  });
});

describe("getChatCost — SQL-side per-chat cost aggregation", () => {
  it("admin scope: one snapshot carries the org/workspace/chat filters, no userId arm, and the window totals", async () => {
    p.$queryRaw.mockResolvedValue([
      {
        messageId: "msg-1",
        promptCost: 0.00015,
        completionCost: 0.0003,
        totalCost: 0.00045,
        billedCost: 0.0006,
        currency: "USD",
        currencyTotal: 0.00045,
        currencyBilled: 0.0006,
      },
      {
        messageId: "msg-2",
        promptCost: null,
        completionCost: null,
        totalCost: null,
        billedCost: null,
        currency: null,
        currencyTotal: null,
        currencyBilled: null,
      },
    ]);

    const result = await getChatCost({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      chatId: "c-1",
      visibleUserIds: null,
    });

    expect(p.$queryRaw).toHaveBeenCalledTimes(1); // one statement feeds breakdown + totals
    const { sql, values } = queryAt();
    expect(sql).toContain('FROM "workspace_token_usage"');
    // TENANT SAFETY: raw SQL must carry the tenant and scope filters itself.
    expect(sql).toContain('"organizationId" = ?');
    expect(sql).toContain('"workspaceId" = ?');
    expect(sql).toContain('"chatId" = ?');
    expect(sql).toContain('ORDER BY "createdAt" ASC');
    // JSON-safe casts on every per-row cost column.
    expect(sql).toContain('"totalCost"::double precision');
    // Per-currency totals are window aggregates over the same breakdown rows.
    expect(sql).toContain('SUM("totalCost") OVER (PARTITION BY "currency")::double precision');
    expect(sql).toContain('SUM(COALESCE("billedCost", "totalCost")) OVER (PARTITION BY "currency")::double precision');
    // Admin/terminal: no per-user arm.
    expect(sql).not.toContain('"userId"');

    expect(values).toHaveLength(3);
    expect(values).toEqual([ORG_ID, "ws-1", "c-1"]);
    expectNotInterpolated(sql, ORG_ID, "ws-1", "c-1");

    expect(result.totalByCurrency).toEqual({ USD: 0.00045 });
    expect(result.billedByCurrency).toEqual({ USD: 0.0006 });
    expect(result.breakdown).toEqual([
      {
        messageId: "msg-1",
        promptCost: 0.00015,
        completionCost: 0.0003,
        totalCost: 0.00045,
        billedCost: 0.0006,
        currency: "USD",
      },
      {
        messageId: "msg-2",
        promptCost: null,
        completionCost: null,
        totalCost: null,
        billedCost: null,
        currency: null,
      },
    ]);
  });

  it("restricted scope: the visibleSet arm is parameterized as a text[]", async () => {
    p.$queryRaw.mockResolvedValue([]);

    await getChatCost({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      chatId: "c-1",
      visibleUserIds: ["user-self", "user-sub"],
    });

    const { sql, values } = queryAt();
    expect(sql).toContain('AND "userId" = ANY(?::text[])');
    expect(values[0]).toBe(ORG_ID);
    expect(values).toContainEqual(["user-self", "user-sub"]);
    expectNotInterpolated(sql, "user-self", "user-sub");
  });

  it("empty visible set yields an empty aggregation and NO query", async () => {
    const result = await getChatCost({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      chatId: "c-1",
      visibleUserIds: [],
    });

    expect(result).toEqual({ totalByCurrency: {}, billedByCurrency: {}, breakdown: [] });
    expect(p.$queryRaw).not.toHaveBeenCalled();
  });

  it("treats an empty-string currency as absent in the totals (former !currency fold)", async () => {
    p.$queryRaw.mockResolvedValue([
      {
        messageId: "msg-1",
        promptCost: 0.1,
        completionCost: 0.1,
        totalCost: 0.2,
        billedCost: 0.2,
        currency: "",
        currencyTotal: 5,
        currencyBilled: 5,
      },
      {
        messageId: "msg-2",
        promptCost: 0.1,
        completionCost: 0.1,
        totalCost: 0.2,
        billedCost: 0.2,
        currency: "USD",
        currencyTotal: 0.2,
        currencyBilled: 0.2,
      },
    ]);

    const result = await getChatCost({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      chatId: "c-1",
      visibleUserIds: null,
    });

    expect(result.totalByCurrency).toEqual({ USD: 0.2 });
    expect(result.billedByCurrency).toEqual({ USD: 0.2 });
    // The breakdown still carries both rows — only the TOTALS skip the empty key.
    expect(result.breakdown).toHaveLength(2);
  });
});

describe("getWorkspaceCostSince — SQL-side per-currency totals", () => {
  it("admin scope: org/workspace filters, a UTC wall-clock since, no userId arm", async () => {
    p.$queryRaw.mockResolvedValue([
      { currency: "USD", totalCost: 0.00045, billedCost: 0.00045 },
      { currency: null, totalCost: 9, billedCost: 9 },
    ]);

    const result = await getWorkspaceCostSince({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      since: SINCE,
      visibleUserIds: null,
    });

    expect(p.$queryRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = queryAt();
    expect(sql).toContain('FROM "workspace_token_usage"');
    // TENANT SAFETY: raw SQL must carry the org filter itself.
    expect(sql).toContain('"organizationId" = ?');
    expect(sql).toContain('"workspaceId" = ?');
    expect(sql).toContain('"createdAt" >= ?::timestamp');
    expect(sql).toContain("GROUP BY 1");
    expect(sql).toContain('SUM("totalCost")::double precision');
    expect(sql).toContain('SUM(COALESCE("billedCost", "totalCost"))::double precision');
    // Admin/terminal: no per-user arm.
    expect(sql).not.toContain('"userId"');

    expect(values).toEqual([ORG_ID, "ws-1", SINCE.toISOString().replace(/Z$/, "")]);
    // The bound string is a UTC wall clock with no offset designator.
    expect(String(values[2])).not.toMatch(/Z$/);
    expectNotInterpolated(sql, ORG_ID, "ws-1");

    // The null-currency partition is skipped, exactly like the former row fold.
    expect(result).toEqual({
      totalByCurrency: { USD: 0.00045 },
      billedByCurrency: { USD: 0.00045 },
    });
  });

  it("restricted scope: the visibleSet arm is parameterized as a text[]", async () => {
    p.$queryRaw.mockResolvedValue([]);

    await getWorkspaceCostSince({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      since: SINCE,
      visibleUserIds: ["user-self", "user-sub"],
    });

    const { sql, values } = queryAt();
    expect(sql).toContain('AND "userId" = ANY(?::text[])');
    expect(values[0]).toBe(ORG_ID);
    expect(values).toContainEqual(["user-self", "user-sub"]);
    expectNotInterpolated(sql, "user-self", "user-sub");
  });

  it("empty visible set yields empty totals and NO query", async () => {
    const result = await getWorkspaceCostSince({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      since: SINCE,
      visibleUserIds: [],
    });

    expect(result).toEqual({ totalByCurrency: {}, billedByCurrency: {} });
    expect(p.$queryRaw).not.toHaveBeenCalled();
  });

  it("treats an empty-string currency as absent (former !currency fold)", async () => {
    p.$queryRaw.mockResolvedValue([
      { currency: "", totalCost: 5, billedCost: 5 },
      { currency: "USD", totalCost: 0.5, billedCost: 0.7 },
    ]);

    const result = await getWorkspaceCostSince({
      organizationId: ORG_ID,
      workspaceId: "ws-1",
      since: SINCE,
      visibleUserIds: null,
    });

    expect(result).toEqual({ totalByCurrency: { USD: 0.5 }, billedByCurrency: { USD: 0.7 } });
  });
});
