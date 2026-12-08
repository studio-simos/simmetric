// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 216 (Plan 01, T-216-01) — costQuotaService battery:
 * resolution chain (D-08), integer-cents math (COST-01/P3), SC-4 fallback +
 * warn-once (D-06/D-07), windowed consumption read with fallback rows (D-01),
 * the hold-and-settle arms with their exact Prisma args (D-03 — the
 * conditional updateMany IS the atomic arm; true concurrent serialization is
 * integration-proven in costQuotaAntiRace.integration.test.ts, 216-02),
 * reset-as-anchor with balance rebuild (D-10, 207 D-02: history IMMUTABLE),
 * the reaper arms (D-03), and cap-bounded estimates (D-04).
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    $transaction: jest.fn((cb: (client: unknown) => unknown) => cb(makePrisma as never)),
    user: { findUnique: jest.fn() },
    quotaBalance: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    quotaHold: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      aggregate: jest.fn(),
    },
    quotaReset: { findFirst: jest.fn(), create: jest.fn() },
    workspaceTokenUsage: {
      findMany: jest.fn(),
      aggregate: jest.fn(),
      create: jest.fn(),
    },
  });
  const client = makePrisma();
  (makePrisma as { tx?: unknown }).tx = client;
  return { __esModule: true, default: client };
});

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async (key: string) => ({ key, value: "", readOnly: false })),
}));

jest.mock("../utils/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

jest.mock("../services/modelPricingService", () => {
  const actual = jest.requireActual<typeof import("../services/modelPricingService")>("../services/modelPricingService");
  return {
    ...actual,
    getModelPricingForUser: jest.fn(async () => null),
  };
});

import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { logger } from "../utils/logger";
import { Prisma } from "@prisma/client";
import {
  costToCents,
  costToCentsPerRow,
  resolveCostQuota,
  getCostUsageCents,
  getFallbackRatesCents,
  estimateTurnCents,
  estimateIngestCents,
  reserveCostQuota,
  settleCostHold,
  buildCostBalance,
  buildTokensBalance,
  resetCostQuota,
  reserveUsageHold,
  voidExpiredHolds,
  resetFallbackWarnings,
  COST_KIND,
  QUOTA_HOLD_TTL_MS,
} from "../services/costQuotaService";
import { QuotaError } from "../services/quotaService";

const mockedPrisma = jest.mocked(prisma, { shallow: true });
const mockedGetSetting = getSetting as jest.Mock;
const quotaBalance = mockedPrisma.quotaBalance as unknown as {
  findUnique: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  updateMany: jest.Mock;
  deleteMany: jest.Mock;
};
const quotaHold = mockedPrisma.quotaHold as unknown as {
  findUnique: jest.Mock;
  findMany: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  updateMany: jest.Mock;
  aggregate: jest.Mock;
};
const usage = mockedPrisma.workspaceTokenUsage as unknown as {
  findMany: jest.Mock;
  aggregate: jest.Mock;
  create: jest.Mock;
};
const quotaReset = mockedPrisma.quotaReset as unknown as {
  findFirst: jest.Mock;
  create: jest.Mock;
};
const userTable = mockedPrisma.user as unknown as { findUnique: jest.Mock };
const pricingSvc = jest.requireMock("../services/modelPricingService") as {
  getModelPricingForUser: jest.Mock;
};

/** $transaction: run the callback against the SAME mock client (the arms
 * execute inline; the atomicity itself is Postgres-side, integration-tested
 * in 216-02). */
beforeEach(() => {
  jest.clearAllMocks();
  resetFallbackWarnings();
  (mockedPrisma.$transaction as jest.Mock).mockImplementation(
    (cb: (client: unknown) => unknown) => cb(mockedPrisma) as unknown,
  );
  mockedGetSetting.mockResolvedValue({ key: "QUOTA_COST_EUR_DEFAULT", value: "", readOnly: false });
  quotaReset.findFirst.mockResolvedValue(null); // no anchors → EPOCH window
  usage.findMany.mockResolvedValue([]);
  quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 0 } });
  quotaBalance.updateMany.mockResolvedValue({ count: 1 });
  quotaHold.updateMany.mockResolvedValue({ count: 1 });
  userTable.findUnique.mockResolvedValue({
    costQuotaLimitCents: null,
    costQuotaUnlimited: false,
  } as never);
});

const userWithLimit = { costQuotaLimitCents: 1000, costQuotaUnlimited: false };

// ── resolveCostQuota (D-08 chain) ────────────────────────────────────────────

describe("resolveCostQuota (D-08 chain)", () => {
  it("costQuotaUnlimited=true → null/unlimited WITHOUT reading the preset", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: 5000, costQuotaUnlimited: true } as never);
    const res = await resolveCostQuota("u1");
    expect(res).toEqual({ limitCents: null, source: "unlimited" });
    expect(mockedGetSetting).not.toHaveBeenCalled();
  });

  it("per-user override (cents) wins over the preset (D-08 arm 2 > 3)", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: 1250, costQuotaUnlimited: false } as never);
    mockedGetSetting.mockResolvedValue({ key: "QUOTA_COST_EUR_DEFAULT", value: "99.99", readOnly: false });
    const res = await resolveCostQuota("u1");
    expect(res).toEqual({ limitCents: 1250, source: "override" });
  });

  it("preset arm: EUR string converted €→cents via Decimal (12.50 → 1250)", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: null, costQuotaUnlimited: false } as never);
    mockedGetSetting.mockResolvedValue({ key: "QUOTA_COST_EUR_DEFAULT", value: "12.50", readOnly: false });
    const res = await resolveCostQuota("u1");
    expect(res).toEqual({ limitCents: 1250, source: "preset" });
    expect(mockedGetSetting).toHaveBeenCalledWith("QUOTA_COST_EUR_DEFAULT");
  });

  it('sentinel ""/"0" → unset/unlimited (fail-open, D-08)', async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: null, costQuotaUnlimited: false } as never);
    expect((await resolveCostQuota("u1")).source).toBe("unset");
    mockedGetSetting.mockResolvedValue({ key: "QUOTA_COST_EUR_DEFAULT", value: "0", readOnly: false });
    expect((await resolveCostQuota("u1")).source).toBe("unset");
  });

  // ── QT-3 (quick 20261006-quota-tiers): the named-plan tier arm ─────────────

  it(" QT-3 tier arm: the user's tier resolves through the QUOTA_COST_TIERS catalog (override absent)", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: null, costQuotaUnlimited: false, costQuotaTier: "pro" } as never);
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "QUOTA_COST_TIERS" ? { key, value: '{"basic":{"limitEur":5},"pro":{"limitEur":20}}', readOnly: false } : { key, value: "", readOnly: false },
    );
    const res = await resolveCostQuota("u1");
    expect(res).toEqual({ limitCents: 2000, source: "tier" }); // 20€ × 100
    expect(mockedGetSetting).toHaveBeenCalledWith("QUOTA_COST_TIERS");
  });

  it("QT-3: the raw OVERRIDE still beats the tier (arm 2 > 2b)", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: 1250, costQuotaUnlimited: false, costQuotaTier: "pro" } as never);
    const res = await resolveCostQuota("u1");
    expect(res).toEqual({ limitCents: 1250, source: "override" });
  });

  it("QT-3: UNKNOWN tier / broken catalog → the tier arm falls through to the preset (fail-open, D-08)", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: null, costQuotaUnlimited: false, costQuotaTier: "unknown-tier" } as never);
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "QUOTA_COST_TIERS" ? { key, value: '{"basic":{"limitEur":5}}', readOnly: false } : { key, value: "", readOnly: false },
    );
    expect((await resolveCostQuota("u1")).source).toBe("unset"); // preset unset → fall to unset
    // broken JSON catalog → the tier arm disabled + WARN, resolves via the preset arm
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: null, costQuotaUnlimited: false, costQuotaTier: "pro" } as never);
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "QUOTA_COST_TIERS" ? { key, value: 'not-json', readOnly: false } : { key, value: "12.50", readOnly: false },
    );
    const res = await resolveCostQuota("u1");
    expect(res).toEqual({ limitCents: 1250, source: "preset" });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("QUOTA_COST_TIERS invalid"));
  });

  it("preset lookup throw → unlimited fail-open + WARN (203 fail-open doctrine)", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: null, costQuotaUnlimited: false } as never);
    mockedGetSetting.mockRejectedValue(new Error("config store down"));
    const res = await resolveCostQuota("u1");
    expect(res).toEqual({ limitCents: null, source: "unset" });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("QUOTA_COST_EUR_DEFAULT lookup failed"));
  });
});

// ── integer-cents conversion (COST-01, P3) ──────────────────────────────────

describe("costToCents / costToCentsPerRow (money math in Decimal)", () => {
  it("converts the summed amount with a single rounding (1.2345 → 123)", () => {
    expect(costToCents(new Prisma.Decimal("1.2345"))).toBe(123);
  });
  it("rounds per row", () => {
    expect(costToCentsPerRow(new Prisma.Decimal("0.0123"))).toBe(1);
    expect(costToCentsPerRow(new Prisma.Decimal("0.0128"))).toBe(1);
    expect(costToCentsPerRow(new Prisma.Decimal("0.0129"))).toBe(1);
    expect(costToCentsPerRow(new Prisma.Decimal("0.0135"))).toBe(1);
    expect(costToCentsPerRow(new Prisma.Decimal("0.0150"))).toBe(2);
  });
  it("is exact across magnitudes (no float drift)", () => {
    expect(costToCents(new Prisma.Decimal("999999.995"))).toBe(100000000);
    expect(costToCents(new Prisma.Decimal(0))).toBe(0);
  });
});

// ── fallback pricing (SC-4, D-06/D-07) ──────────────────────────────────────

describe("getFallbackRatesCents (SC-4)", () => {
  it("unset setting → built-in NON-ZERO floor (never free)", async () => {
    mockedGetSetting.mockResolvedValue({ key: "x", value: "", readOnly: false });
    const rates = await getFallbackRatesCents();
    expect(rates.inputCentsPerMillion.toNumber()).toBe(500);
    expect(rates.outputCentsPerMillion.toNumber()).toBe(1500);
  });
  it("configured values win", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => ({
      key,
      value: key === "QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M" ? "700" : "2100",
      readOnly: false,
    }));
    const rates = await getFallbackRatesCents();
    expect(rates.inputCentsPerMillion.toNumber()).toBe(700);
    expect(rates.outputCentsPerMillion.toNumber()).toBe(2100);
  });
  it("0 sentinel → floor (a zero fallback would violate SC-4)", async () => {
    mockedGetSetting.mockResolvedValue({
      key: "QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M",
      value: "0",
      readOnly: false,
    });
    const rates = await getFallbackRatesCents();
    expect(rates.inputCentsPerMillion.toNumber()).toBe(500);
  });
});

// ── getCostUsageCents (D-01 consumption read) ────────────────────────────────

describe("getCostUsageCents (D-01 read)", () => {
  it("prices windowed FROZEN snapshots (row cents; where pins userId + window)", async () => {
    quotaReset.findFirst.mockResolvedValue({ at: new Date("2026-09-01T00:00:00Z") } as never);
    usage.findMany.mockResolvedValue([
      { totalCost: new Prisma.Decimal("1.10"), currency: "EUR", promptTokens: 0, completionTokens: 0, model: "gpt-x" },
      { totalCost: new Prisma.Decimal("0.25"), currency: "EUR", promptTokens: 0, completionTokens: 0, model: "gpt-x" },
    ] as never);
    const res = await getCostUsageCents("u1");
    expect(usage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1", createdAt: { gt: new Date("2026-09-01T00:00:00Z") } } }),
    );
    // 1.10 + 0.25 = 1.35 → 135 cents
    expect(res.usedCents).toBe(135);
    expect(mockedGetSetting).not.toHaveBeenCalledWith("QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M");
  });

  it("null-cost rows price via the SC-4 fallback with warn-ONCE per model (D-06/P5)", async () => {
    usage.findMany.mockResolvedValue([
      { totalCost: null, currency: "USD", promptTokens: 1_000_000, completionTokens: 2_000_000, model: "unpriced-model" },
      { totalCost: null, currency: "USD", promptTokens: 500_000, completionTokens: 0, model: "unpriced-model" },
    ] as never);
    const res = await getCostUsageCents("u1");
    // Row 1: 1M × 500c/1M = 500c in + 2M × 1500c/1M = 3000c out → 3500
    // Row 2: 0.5M × 500c/1M = 250c → 3750 total; warn exactly ONCE per model.
    expect(res.usedCents).toBe(3750);
    const warnText = (logger.warn as jest.Mock).mock.calls.map((c) => String(c[0]));
    const fallbackWarns = warnText.filter((t) => t.includes("unpriced-model"));
    expect(fallbackWarns).toHaveLength(1);
    expect(fallbackWarns[0]).toContain("SC-4");
  });

  it("sums in Decimal + rounds ONCE — per-row rounding must not evaporate sub-cent consumption (UAT G-quick-7)", async () => {
    // The 261015 UAT finding: the OLD code rounded PER ROW (centsRound/
    // costToCentsPerRow inside the loop) — sub-cent rows all collapsed to 0:
    // admin's window (13 micro title-gen runs ≈ 0.005c each) displayed "0"
    // while the rows existed; the 'user' window lost 3 of 12 real cents.
    // pricing mix: frozen totalCost rows (2 × 0.7c) + SC-4 fallback for the
    // unpriced micro rows (3 × 10 tokens × 500c/1M = 0.005c EACH):
    // 1.4 + 0.015 = 1.415 → ONE round → 1 cent (the OLD code returned 0).
    usage.findMany.mockResolvedValue([
      { totalCost: new Prisma.Decimal("0.007"), currency: "USD", promptTokens: 0, completionTokens: 0, model: "frac-a" },
      { totalCost: new Prisma.Decimal("0.007"), currency: "USD", promptTokens: 0, completionTokens: 0, model: "frac-b" },
      { totalCost: null, currency: "USD", promptTokens: 10, completionTokens: 0, model: "micro-a" },
      { totalCost: null, currency: "USD", promptTokens: 10, completionTokens: 0, model: "micro-b" },
      { totalCost: null, currency: "USD", promptTokens: 10, completionTokens: 0, model: "micro-c" },
    ] as never);
    const res = await getCostUsageCents("u1");
    expect(res.usedCents).toBe(1);
  });

  it("warn-once per model: a second window scan stays silent", async () => {
    usage.findMany.mockResolvedValue([
      { totalCost: null, currency: "USD", promptTokens: 10, completionTokens: 0, model: "m-same" },
    ] as never);
    await getCostUsageCents("u1");
    const callsAfterFirst = (logger.warn as jest.Mock).mock.calls.length;
    await getCostUsageCents("u1");
    expect((logger.warn as jest.Mock).mock.calls.length).toBe(callsAfterFirst);
  });

  it("foreign-currency rows route through the fallback arm (P3 — never free, never excluded)", async () => {
    usage.findMany.mockResolvedValue([
      { totalCost: new Prisma.Decimal("1.00"), currency: "EUR", promptTokens: 0, completionTokens: 0, model: "gpt-x" },
      { totalCost: new Prisma.Decimal("2.00"), currency: "GBP", promptTokens: 1_000_000, completionTokens: 0, model: "gpt-x" },
    ] as never);
    const res = await getCostUsageCents("u1");
    // dominant EUR (1 row) → 1.00 → 100c; the GBP row falls back: 1M in × 500c/1M = 500c
    expect(res.usedCents).toBe(600);
  });

  it("counts PENDING holds on top (they must gate, D-03)", async () => {
    quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 700 } } as never);
    const res = await getCostUsageCents("u1");
    expect(res.holdsCents).toBe(700);
    expect(quotaHold.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "u1", kind: COST_KIND, status: "pending" } }),
    );
  });
});

// ── reserveCostQuota (D-03 atomic gate) ─────────────────────────────────────

describe("reserveCostQuota (D-03 gate)", () => {
  const balanceRow = { id: "bal1", userId: "u1", kind: COST_KIND, limitCents: 1000, spentCents: 0 };

  function primeBalance(row: typeof balanceRow | null) {
    quotaBalance.findUnique.mockResolvedValue(row as never);
  }
  function primeHoldCreate(id = "hold1") {
    quotaHold.create.mockResolvedValue({ id } as never);
  }

  it("UNLIMITED (unset) principal returns a noop hold with ZERO prisma writes (D-08)", async () => {
    const res = await reserveCostQuota("u1", 42);
    expect(res.holdId).toBe("");
    expect(quotaBalance.updateMany).not.toHaveBeenCalled();
    expect(quotaBalance.create).not.toHaveBeenCalled();
  });

  it("under-limit: conditional updateMany with `spentCents lte limit-estimate` + hold created (exact args)", async () => {
    userTable.findUnique.mockResolvedValue(userWithLimit as never);
    primeBalance(balanceRow);
    primeHoldCreate();
    const res = await reserveCostQuota("u1", 300);
    expect(quotaBalance.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", kind: COST_KIND, spentCents: { lte: 1000 - 300 } },
      data: { spentCents: { increment: 300 } },
    });
    expect(res.holdId).toBe("hold1");
    const created = quotaHold.create.mock.calls[0][0].data;
    expect(created.estimateCents).toBe(300);
    expect(created.expiresAt.getTime()).toBeGreaterThan(Date.now() + QUOTA_HOLD_TTL_MS - 60_000);
    expect(quotaBalance.update).toHaveBeenCalledWith({ where: { id: "bal1" }, data: { limitCents: 1000 } });
  });

  it("WR-01: honours an explicit ttlMs so an image hold outlives the 30-minute reaper", async () => {
    userTable.findUnique.mockResolvedValue(userWithLimit as never);
    primeBalance(balanceRow);
    primeHoldCreate();
    const before = Date.now();
    const ttlMs = 90 * 60 * 1000;
    await reserveCostQuota("u1", 4, { ttlMs });
    const created = quotaHold.create.mock.calls[0][0].data;
    expect(created.expiresAt.getTime()).toBeGreaterThanOrEqual(before + ttlMs - 5_000);
    expect(created.expiresAt.getTime()).toBeGreaterThan(Date.now() + QUOTA_HOLD_TTL_MS);
  });
  it("OVER-limit: count===0 → QuotaError 409 with the cost family payload (D-11)", async () => {
    userTable.findUnique.mockResolvedValue(userWithLimit as never);
    primeBalance({ ...balanceRow, spentCents: 998 });
    quotaBalance.updateMany.mockResolvedValueOnce({ count: 0 } as never);
    usage.findMany.mockResolvedValue([] as never);
    const err = await reserveCostQuota("u1", 300).catch((e: unknown) => e as QuotaError);
    expect(err).toBeInstanceOf(QuotaError);
    expect((err as QuotaError).status).toBe(409);
    expect((err as QuotaError).payload).toEqual(
      expect.objectContaining({ error: "Cost quota reached", quota: "cost" }),
    );
    expect(quotaHold.create).not.toHaveBeenCalled();
  });

  // ── QT-4 (quick 20261006-token-wall): the DUAL-wall reserveUsageHold ──────
  // The token arms read user/QUOTA_TOKEN_DEFAULT via resolveTokenQuota — the
  // user mock carries BOTH resolutions (each arm selects its own fields).
  it("QT-4 dual reserve: both bounded, the TOKEN wall breached → 409 quota 'tokens' (the cost arm landed first)", async () => {
    userTable.findUnique
      .mockResolvedValueOnce({ costQuotaLimitCents: 1000, costQuotaUnlimited: false } as never) // cost resolve
      .mockResolvedValueOnce({ tokenQuotaLimit: 50_000, tokenQuotaUnlimited: false } as never)  // token resolve
      .mockResolvedValue({} as never);                                                          // (balance reads go via quotaBalance)
    quotaBalance.findUnique
      .mockResolvedValueOnce({ id: "balCost", userId: "u1", kind: "cost", limitCents: 1000, spentCents: 0 } as never)
      .mockResolvedValueOnce({ id: "balTokens", userId: "u1", kind: "tokens", limitCents: 50_000, spentCents: 0 } as never);
    quotaBalance.updateMany
      .mockResolvedValueOnce({ count: 1 } as never)  // cost arm passes
      .mockResolvedValueOnce({ count: 0 } as never); // token arm: 90k > 50k → breach
    const err = await reserveUsageHold("u1", { estimateCents: 12, estimateTokens: 90_000 }).catch((e: unknown) => e as QuotaError);
    expect(err).toBeInstanceOf(QuotaError);
    expect((err as QuotaError).status).toBe(409);
    expect((err as QuotaError).payload).toEqual(
      expect.objectContaining({ error: "Token quota reached", quota: "tokens", limitTokens: 50_000, usedTokens: 0 }),
    );
    // the cost wall DID evaluate its arms (the predicate exact-args pinned)
    expect(quotaBalance.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", kind: "cost", spentCents: { lte: 1000 - 12 } },
      data: { spentCents: { increment: 12 } },
    });
    // the token wall: the same columns, UNIT-PER-KIND (the increment carries
    // the 90k token estimate)
    expect(quotaBalance.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", kind: "tokens", spentCents: { lte: 50_000 - 90_000 } },
      data: { spentCents: { increment: 90_000 } },
    });
    // NOTE: the cost hold row WAS created inside the mocked tx (the mock does
    // not simulate rollback) — the REAL atomic rollback at the throw is the
    // Postgres transaction's domain (costQuotaAntiRace.integration.test.ts);
    // this unit pin is about WHICH wall refused.
    expect(quotaHold.create).toHaveBeenCalledTimes(1);
    expect(quotaHold.create.mock.calls[0][0].data.kind).toBe("cost");
  });

  it("QT-4 dual reserve BOTH passing → both holds, kind-mirrored (cost + tokens)", async () => {
    userTable.findUnique
      .mockResolvedValueOnce({ costQuotaLimitCents: 1000, costQuotaUnlimited: false } as never)
      .mockResolvedValueOnce({ tokenQuotaLimit: 200_000, tokenQuotaUnlimited: false } as never);
    quotaBalance.findUnique
      .mockResolvedValueOnce({ id: "balCost", userId: "u1", kind: "cost", limitCents: 1000, spentCents: 0 } as never)
      .mockResolvedValueOnce({ id: "balTokens", userId: "u1", kind: "tokens", limitCents: 200_000, spentCents: 0 } as never);
    quotaHold.create
      .mockResolvedValueOnce({ id: "holdCost" } as never)
      .mockResolvedValueOnce({ id: "holdTok" } as never);
    const res = await reserveUsageHold("u1", { estimateCents: 12, estimateTokens: 90_000 });
    expect(res).toEqual({ costHoldId: "holdCost", tokenHoldId: "holdTok", estimateCents: 12 });
    expect(quotaHold.create).toHaveBeenCalledTimes(2);
    expect(quotaHold.create.mock.calls[0][0].data.kind).toBe("cost");
    expect(quotaHold.create.mock.calls[1][0].data.kind).toBe("tokens");
  });

  it("QT-4 BOTH walls unbounded -> the legacy NOOP (no writes, no holds)", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: null, costQuotaUnlimited: false, tokenQuotaLimit: null, tokenQuotaUnlimited: false } as never);
    const res = await reserveUsageHold("u1", { estimateCents: 12, estimateTokens: 90_000 });
    expect(res).toEqual({ costHoldId: "", tokenHoldId: "", estimateCents: 0 });
    expect(quotaBalance.updateMany).not.toHaveBeenCalled();
    expect(quotaHold.create).not.toHaveBeenCalled();
  });
});

// ── QT-4: buildTokensBalance (the token wall's reconciler) ──────────────────
describe("buildTokensBalance (QT-4)", () => {
  beforeEach(() => {
    jest.clearAllMocks(); // NO resetFallbackWarnings here — harmless
    (mockedPrisma.$transaction as jest.Mock).mockImplementation(
      (cb: (client: unknown) => unknown) => cb(mockedPrisma) as unknown,
    );
    userTable.findUnique.mockResolvedValue({ tokenQuotaLimit: 100_000, tokenQuotaUnlimited: false } as never);
    quotaReset.findFirst.mockResolvedValue(null);
    mockedGetSetting.mockResolvedValue({ key: "QUOTA_TOKEN_DEFAULT", value: "", readOnly: false });
  });

  it("bounded: the meter row upserts limit + spent (usage-sum + pending holds)", async () => {
    (mockedPrisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({ _sum: { promptTokens: 30_000, completionTokens: 12_000 } } as never);
    (mockedPrisma.quotaHold.aggregate as jest.Mock).mockResolvedValue({ _sum: { estimateCents: 8_000 } } as never);
    (mockedPrisma.quotaBalance.findUnique as jest.Mock).mockResolvedValue({ id: "balTok1", userId: "u1", kind: "tokens" } as never);
    const res = await buildTokensBalance("u1");
    expect(res).toEqual({ limitTokens: 100_000, spentTokens: 50_000, holdsTokens: 8_000 }); // Σ(30+12)k usage + 8k holds
    expect(mockedPrisma.quotaBalance.update).toHaveBeenCalledWith({
      where: { id: "balTok1" },
      data: { limitCents: 100_000, spentCents: 50_000 }, // unit-per-kind: the integer columns carry tokens
    });
  });

  it("unlimited/unset: the stale tokens row is dropped (nothing gates)", async () => {
    userTable.findUnique.mockResolvedValue({ tokenQuotaLimit: null, tokenQuotaUnlimited: false } as never);
    (mockedPrisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({ _sum: { promptTokens: 5_000, completionTokens: null } } as never);
    const res = await buildTokensBalance("u1");
    expect(res).toEqual({ limitTokens: null, spentTokens: 0, holdsTokens: 0 });
    expect(mockedPrisma.quotaBalance.deleteMany).toHaveBeenCalledWith({ where: { userId: "u1", kind: "tokens" } });
  });
});

// ── QT-4: settleCostHold kind-awareness (the token-wall true-up) ────────────────────────
describe("settleCostHold kind tokens (QT-4)", () => {
  const tokenHold = { id: "hTok", userId: "u1", kind: "tokens", estimateCents: 80_000, status: "pending" };

  beforeEach(() => {
    jest.clearAllMocks();
    quotaHold.findUnique.mockResolvedValue(tokenHold as never);
    quotaHold.update.mockResolvedValue({} as never);
    quotaBalance.updateMany.mockResolvedValue({ count: 1 } as never);
  });

  it("EXACT true-up: actual tokens = the fallback's raw prompt+completion sum; refund = est - actual", async () => {
    await settleCostHold("hTok", null, { tokensFallback: { promptTokens: 60_000, completionTokens: 10_000, model: "m" } });
    expect(quotaHold.updateMany).toHaveBeenCalledWith({ where: { id: "hTok", status: "pending" }, data: { status: "settled", actualCents: 70_000, settledAt: expect.any(Date) } });
    // 80k reserved vs 70k actual → refund 10k (decrement on the SAME kind row)
    expect(quotaBalance.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", kind: "tokens", spentCents: { gte: 10_000 } },
      data: { spentCents: { decrement: 10_000 } },
    });
  });

  it("true-up BOTH ways: actual > estimate → the negative refund lands as an increment (the accepted overshoot window)", async () => {
    await settleCostHold("hTok", null, { tokensFallback: { promptTokens: 90_000, completionTokens: 0, model: "m" } });
    expect(quotaBalance.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", kind: "tokens", spentCents: { gte: -10_000 } },
      data: { spentCents: { decrement: -10_000 } },
    });
  });

  it("estimate-grade settle (no fallback) → actual = the reserve → refund 0 → no balance write", async () => {
    await settleCostHold("hTok", null);
    expect(quotaHold.updateMany).toHaveBeenCalledWith({ where: { id: "hTok", status: "pending" }, data: expect.objectContaining({ status: "settled", actualCents: 80_000 }) });
    expect(quotaBalance.updateMany).not.toHaveBeenCalled();
  });

  it("explicit 0 (a cancel/refund arm) → full refund of the estimate", async () => {
    await settleCostHold("hTok", 0);
    expect(quotaBalance.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", kind: "tokens", spentCents: { gte: 80_000 } },
      data: { spentCents: { decrement: 80_000 } },
    });
  });
});

// ── F6: concurrent double-settle (conditional hold flip) ───────────────────
describe("settleCostHold concurrency (F6)", () => {
  it("two concurrent terminal paths settle exactly once: the conditional flip serializes and the loser refunds nothing", async () => {
    const hold = {
      id: "hRace",
      userId: "u1",
      kind: COST_KIND,
      estimateCents: 500,
      status: "pending",
    };
    quotaHold.findUnique.mockResolvedValue(hold as never);
    // Both settlers read "pending"; only the first conditional update matches.
    quotaHold.updateMany
      .mockResolvedValueOnce({ count: 1 } as never)
      .mockResolvedValueOnce({ count: 0 } as never);
    quotaBalance.updateMany.mockClear();

    await Promise.all([
      settleCostHold("hRace", 200),
      settleCostHold("hRace", 200),
    ]);

    expect(quotaHold.updateMany).toHaveBeenCalledTimes(2);
    expect(quotaHold.updateMany).toHaveBeenCalledWith({
      where: { id: "hRace", status: "pending" },
      data: { status: "settled", actualCents: 200, settledAt: expect.any(Date) },
    });
    // Exactly ONE refund of estimate − actual (500 − 200).
    expect(quotaBalance.updateMany).toHaveBeenCalledTimes(1);
    expect(quotaBalance.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", kind: COST_KIND, spentCents: { gte: 300 } },
      data: { spentCents: { decrement: 300 } },
    });
  });
});

// ── CR-01: image spend reaches the ledger (never erased by a rebuild) ──────
describe("settleCostHold imageUsage ledger row (CR-01)", () => {
  const IMAGE_USAGE = {
    organizationId: "org-1",
    workspaceId: "ws-1",
    userId: "u1",
    chatId: "chat-1",
    model: "sd15",
    currency: "USD",
    count: 2,
  };

  function primeCostHold(): void {
    quotaHold.findUnique.mockResolvedValue({
      id: "hImg",
      userId: "u1",
      kind: COST_KIND,
      estimateCents: 6,
      status: "pending",
    } as never);
    quotaHold.updateMany.mockResolvedValue({ count: 1 } as never);
    quotaBalance.updateMany.mockResolvedValue({ count: 1 } as never);
  }

  it("writes ONE ledger row per produced image on the winning settle flip", async () => {
    primeCostHold();
    await settleCostHold("hImg", 4, { imageUsage: IMAGE_USAGE });

    expect(usage.create).toHaveBeenCalledTimes(1);
    const data = usage.create.mock.calls[0]![0].data;
    expect(data).toEqual(
      expect.objectContaining({
        organizationId: "org-1",
        workspaceId: "ws-1",
        userId: "u1",
        chatId: "chat-1",
        model: "sd15",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        currency: "USD",
      }),
    );
    // 2 images × 2 cents = 4 cents = $0.04
    expect(new Prisma.Decimal(data.totalCost).toNumber()).toBe(0.04);
  });

  it("writes NO row when the request produced nothing", async () => {
    primeCostHold();
    await settleCostHold("hImg", 0, { imageUsage: { ...IMAGE_USAGE, count: 0 } });
    expect(usage.create).not.toHaveBeenCalled();
  });

  it("writes the ledger row even when the cost quota is unlimited (no hold) — CR-01", async () => {
    // reserveCostQuota returns holdId "" for an unlimited wall; the spend row
    // must still land in the consumption table analytics price.
    await settleCostHold("", 4, { imageUsage: IMAGE_USAGE });

    expect(usage.create).toHaveBeenCalledTimes(1);
    const data = usage.create.mock.calls[0]![0].data;
    expect(data).toEqual(
      expect.objectContaining({
        organizationId: "org-1",
        workspaceId: "ws-1",
        userId: "u1",
        model: "sd15",
      }),
    );
    expect(new Prisma.Decimal(data.totalCost).toNumber()).toBe(0.04);
    // No hold existed, so there is no balance movement to make.
    expect(quotaBalance.updateMany).not.toHaveBeenCalled();
  });

  it("writes NO row when the flip loses (voided/settled elsewhere) — no second write", async () => {
    primeCostHold();
    quotaHold.updateMany.mockResolvedValue({ count: 0 } as never);
    await settleCostHold("hImg", 4, { imageUsage: IMAGE_USAGE });
    expect(usage.create).not.toHaveBeenCalled();
  });

  it("the written row is what getCostUsageCents prices and buildCostBalance preserves", async () => {
    primeCostHold();
    userTable.findUnique.mockResolvedValue(userWithLimit as never);
    await settleCostHold("hImg", 4, { imageUsage: IMAGE_USAGE });

    const written = usage.create.mock.calls[0]![0].data;
    usage.findMany.mockResolvedValue([
      {
        totalCost: written.totalCost,
        currency: written.currency,
        promptTokens: 0,
        completionTokens: 0,
        model: written.model,
      },
    ] as never);
    quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 0 } } as never);

    const read = await getCostUsageCents("u1");
    expect(read.usedCents).toBe(4);

    const rebuilt = await buildCostBalance("u1");
    expect(rebuilt.spentCents).toBe(4);
    expect(quotaBalance.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ spentCents: 4 }) }),
    );
  });
});
