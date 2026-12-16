// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * CostQuotaService conformance suite, rewritten IN PLACE
 * around a seam spy (the file is never renamed: CR-01 identifies suites by
 * path).
 *
 * Post-port the ten facade bodies are DELEGATIONS to
 * `resolveCostEnforcement()`. This battery therefore asserts, per member:
 *  - the EXACT seam input (`tiersRaw`, `presetRaw`, `userId`, the core-resolved
 *    `tokenLimit`, `usedCents`/`holdsCents`, `holdKind`, the ISO cutoff);
 *  - exactly ONE seam call per operation;
 *  - the `{ allowed: false, breach }` → `QuotaError(409)` mapping;
 *  - the core-owned work that stays here: the priced `WorkspaceTokenUsage`
 *    image row written BEFORE the delegation, the SC-4 `fallbackCents`
 *    (cost-only), and the reset anchor.
 *
 * The transaction/refund/true-up arms are provider-owned now (covered by the
 * plugin's `__tests__/costEnforcement.test.ts`) and were deliberately removed
 * from this suite rather than duplicated. The pure core helpers
 * (`costToCents`, `getFallbackRatesCents`, `getCostUsageCents`,
 * `buildTokensBalance`) keep their original assertions.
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
    // CR-01 (2026-12-13 review): resolveIngestEmbedding resolves the cloud
    // embedding provider through this delegate.
    provider: { findFirst: jest.fn() },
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

// The facade resolves the enforcement surface PER CALL through the seam. The
// spy replaces the registry-backed resolver so the suite can assert the exact
// member inputs without a provider double or a database.
jest.mock("../services/costEnforcementSeam", () => ({
  resolveCostEnforcement: jest.fn(),
  hasCostEnforcementProvider: jest.fn(() => true),
  isCostEnforcementExpected: jest.fn(() => true),
  getCostEnforcementPosture: jest.fn(() => ({
    mode: "provider",
    providerPresent: true,
    missingMembers: [],
    warningLatched: false,
  })),
}));

// The raw settings reader is a core leaf (NOT the seam): the facade must call
// it and hand its answer to the provider.
jest.mock("../services/costResolutionInput", () => ({
  readCostResolutionInput: jest.fn(async () => ({
    tiersRaw: '{"pro":{"limitEur":20}}',
    presetRaw: "12.50",
  })),
}));

import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { logger } from "../utils/logger";
import { Prisma } from "@prisma/client";
import {
  costToCents,
  costToCentsPerRow,
  estimateTurnCents,
  estimateIngestCents,
  resolveIngestEmbedding,
  resolveCostQuota,
  getCostTierCatalog,
  getCostUsageCents,
  getFallbackRatesCents,
  reserveCostQuota,
  reserveUsageHold,
  reserveIngestHold,
  settleCostHold,
  settleIngestHold,
  settleEmbedRunHold,
  buildCostBalance,
  buildTokensBalance,
  resetCostQuota,
  voidExpiredHolds,
  attachHoldToDocument,
  findPendingHoldByDocumentId,
  resetFallbackWarnings,
  COST_KIND,
  QUOTA_HOLD_TTL_MS,
} from "../services/costQuotaService";
import { QuotaError } from "../services/quotaService";
import { resolveCostEnforcement, hasCostEnforcementProvider } from "../services/costEnforcementSeam";
import { readCostResolutionInput } from "../services/costResolutionInput";
import { getModelPricingForUser } from "../services/modelPricingService";

// CR-01 (2026-12-13 review): the priced estimation arms crossed the money
// boundary with currency amounts instead of cents.
const mockedPricing = getModelPricingForUser as jest.Mock;

const RAW = { tiersRaw: '{"pro":{"limitEur":20}}', presetRaw: "12.50" };

interface Enforcement {
  getCostTierCatalog: jest.Mock;
  resolveCostQuota: jest.Mock;
  reserveUsageHold: jest.Mock;
  reserveCostQuota: jest.Mock;
  settleCostHold: jest.Mock;
  resetCostQuota: jest.Mock;
  voidExpiredHolds: jest.Mock;
  buildCostBalance: jest.Mock;
  attachHoldToDocument: jest.Mock;
  findPendingHoldByDocumentId: jest.Mock;
}

/** A complete seam double — every member is a jest.fn() with a sane answer. */
function makeEnforcement(): Enforcement {
  return {
    getCostTierCatalog: jest.fn(async () => ({ pro: 2000 })),
    resolveCostQuota: jest.fn(async () => ({ limitCents: 2000, source: "tier" })),
    reserveUsageHold: jest.fn(
      async (_userId: string, input: { estimateCents: number; estimateTokens: number }) => ({
        allowed: true,
        costHoldId: "cost-hold",
        tokenHoldId: "token-hold",
        estimateCents: input.estimateCents,
      }),
    ),
    reserveCostQuota: jest.fn(async (_userId: string, estimateCents: number) => ({
      allowed: true,
      holdId: "hold-1",
      estimateCents,
    })),
    settleCostHold: jest.fn(async () => undefined),
    resetCostQuota: jest.fn(async (input: { inserted: boolean }) => ({
      inserted: input.inserted,
      at: "2026-12-12T00:00:00.000Z",
    })),
    voidExpiredHolds: jest.fn(async () => 3),
    buildCostBalance: jest.fn(
      async (input: { usedCents: number; holdsCents: number }) => ({
        limitCents: 1000,
        spentCents: input.usedCents + input.holdsCents,
        holdsCents: input.holdsCents,
      }),
    ),
    attachHoldToDocument: jest.fn(async () => undefined),
    findPendingHoldByDocumentId: jest.fn(async () => ({
      id: "hold-doc",
      tokenHoldId: "",
      userId: "u1",
    })),
  };
}

const mockedPrisma = jest.mocked(prisma, { shallow: true });
const mockedGetSetting = getSetting as jest.Mock;
const seam = resolveCostEnforcement as jest.Mock;
const hasProvider = hasCostEnforcementProvider as jest.Mock;
const readInput = readCostResolutionInput as jest.Mock;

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

let enforcement: Enforcement;

beforeEach(() => {
  jest.clearAllMocks();
  resetFallbackWarnings();
  (mockedPrisma.$transaction as jest.Mock).mockImplementation(
    (cb: (client: unknown) => unknown) => cb(mockedPrisma) as unknown,
  );
  mockedGetSetting.mockResolvedValue({ key: "QUOTA_COST_EUR_DEFAULT", value: "", readOnly: false });
  quotaReset.findFirst.mockResolvedValue(null); // no anchors → EPOCH window
  quotaReset.create.mockResolvedValue({} as never);
  usage.findMany.mockResolvedValue([]);
  usage.create.mockResolvedValue({} as never);
  quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 0 } });
  quotaHold.updateMany.mockResolvedValue({ count: 1 });
  quotaBalance.updateMany.mockResolvedValue({ count: 1 });
  userTable.findUnique.mockResolvedValue({
    costQuotaLimitCents: null,
    costQuotaUnlimited: false,
  } as never);

  enforcement = makeEnforcement();
  seam.mockReturnValue(enforcement);
  hasProvider.mockReturnValue(true);
  readInput.mockResolvedValue(RAW);
});

// ── getCostTierCatalog (delegation) ─────────────────────────────────────────

describe("getCostTierCatalog (delegation)", () => {
  it("P1: no enforcement provider → {} without reading settings or the seam", async () => {
    hasProvider.mockReturnValue(false);
    await expect(getCostTierCatalog()).resolves.toEqual({});
    expect(readInput).not.toHaveBeenCalled();
    expect(seam).not.toHaveBeenCalled();
    expect(mockedGetSetting).not.toHaveBeenCalled();
  });

  it("provider present: delegates ONCE with the exact raw settings", async () => {
    await expect(getCostTierCatalog()).resolves.toEqual({ pro: 2000 });
    expect(enforcement.getCostTierCatalog).toHaveBeenCalledTimes(1);
    expect(enforcement.getCostTierCatalog).toHaveBeenCalledWith({
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
    });
  });
});

// ── resolveCostQuota (delegation) ───────────────────────────────────────────

describe("resolveCostQuota (delegation)", () => {
  it("P1: returns unlimited/unset WITHOUT reading settings or the user row", async () => {
    hasProvider.mockReturnValue(false);
    await expect(resolveCostQuota("u1")).resolves.toEqual({ limitCents: null, source: "unset" });
    expect(readInput).not.toHaveBeenCalled();
    expect(seam).not.toHaveBeenCalled();
    expect(userTable.findUnique).not.toHaveBeenCalled();
  });

  it("provider present: passes tiersRaw/presetRaw/userId exactly, once", async () => {
    await expect(resolveCostQuota("u1")).resolves.toEqual({ limitCents: 2000, source: "tier" });
    expect(enforcement.resolveCostQuota).toHaveBeenCalledTimes(1);
    expect(enforcement.resolveCostQuota).toHaveBeenCalledWith({
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      userId: "u1",
    });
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

// ── fallback pricing (SC-4, core-owned) ─────────────────────────────────────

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

// ── getCostUsageCents (D-01 consumption read, core-owned) ───────────────────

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

// ── reserveUsageHold (dual-wall delegation) ─────────────────────────────────

describe("reserveUsageHold (delegation)", () => {
  it("P1: the legacy NOOP — no settings read, no token resolution, no seam call", async () => {
    hasProvider.mockReturnValue(false);
    const res = await reserveUsageHold("u1", { estimateCents: 12, estimateTokens: 90_000 });
    expect(res).toEqual({ costHoldId: "", tokenHoldId: "", estimateCents: 0 });
    expect(readInput).not.toHaveBeenCalled();
    expect(seam).not.toHaveBeenCalled();
    expect(userTable.findUnique).not.toHaveBeenCalled();
  });

  it("provider present: passes the CORE-resolved tokenLimit and the exact estimates, once", async () => {
    userTable.findUnique.mockResolvedValue({
      tokenQuotaLimit: 50_000,
      tokenQuotaUnlimited: false,
    } as never);
    const res = await reserveUsageHold("u1", { estimateCents: 500, estimateTokens: 100 });
    expect(res).toEqual({ costHoldId: "cost-hold", tokenHoldId: "token-hold", estimateCents: 500 });
    expect(enforcement.reserveUsageHold).toHaveBeenCalledTimes(1);
    expect(enforcement.reserveUsageHold).toHaveBeenCalledWith("u1", {
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      estimateCents: 500,
      estimateTokens: 100,
      tokenLimit: 50_000,
    });
  });

  it("forwards an explicit dispatchId in the reserve input alongside the core fields", async () => {
    userTable.findUnique.mockResolvedValue({
      tokenQuotaLimit: 50_000,
      tokenQuotaUnlimited: false,
    } as never);
    await reserveUsageHold("u1", { estimateCents: 500, estimateTokens: 100, dispatchId: "d-1" });
    expect(enforcement.reserveUsageHold).toHaveBeenCalledTimes(1);
    expect(enforcement.reserveUsageHold).toHaveBeenCalledWith("u1", {
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      estimateCents: 500,
      estimateTokens: 100,
      tokenLimit: 50_000,
      dispatchId: "d-1",
    });
  });

  it("a denied verdict becomes QuotaError 409 with the cost family payload", async () => {
    enforcement.reserveUsageHold.mockResolvedValue({
      allowed: false,
      breach: { kind: "cost", message: "Cost quota reached", limitCents: 1000, usedCents: 900 },
    });
    const err = await reserveUsageHold("u1", { estimateCents: 500, estimateTokens: 0 }).catch(
      (e: unknown) => e as QuotaError,
    );
    expect(err).toBeInstanceOf(QuotaError);
    expect((err as QuotaError).status).toBe(409);
    expect((err as QuotaError).payload).toEqual({
      error: "Cost quota reached",
      quota: "cost",
      limitCents: 1000,
      usedCents: 900,
    });
  });

  it("a tokens breach with no message uses the token wire text + token advisory", async () => {
    enforcement.reserveUsageHold.mockResolvedValue({
      allowed: false,
      breach: { kind: "tokens", limitTokens: 50_000, usedTokens: 50_000 },
    });
    const err = await reserveUsageHold("u1", { estimateCents: 0, estimateTokens: 90_000 }).catch(
      (e: unknown) => e as QuotaError,
    );
    expect((err as QuotaError).status).toBe(409);
    expect((err as QuotaError).payload).toEqual({
      error: "Token quota reached",
      quota: "tokens",
      limitTokens: 50_000,
      usedTokens: 50_000,
    });
  });
});

// ── reserveCostQuota (single-wall delegation + ttlMs) ───────────────────────

describe("reserveCostQuota (delegation)", () => {
  it("P1: reserves nothing and reads no setting", async () => {
    hasProvider.mockReturnValue(false);
    await expect(reserveCostQuota("u1", 42)).resolves.toEqual({ holdId: "", estimateCents: 0 });
    expect(readInput).not.toHaveBeenCalled();
    expect(seam).not.toHaveBeenCalled();
  });

  it("defaults the TTL to QUOTA_HOLD_TTL_MS when the caller omits it", async () => {
    await expect(reserveCostQuota("u1", 300)).resolves.toEqual({ holdId: "hold-1", estimateCents: 300 });
    expect(enforcement.reserveCostQuota).toHaveBeenCalledTimes(1);
    expect(enforcement.reserveCostQuota).toHaveBeenCalledWith("u1", 300, {
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      ttlMs: QUOTA_HOLD_TTL_MS,
    });
  });

  it("forwards an explicit ttlMs so an image hold outlives the 30-minute reaper", async () => {
    await reserveCostQuota("u1", 4, { ttlMs: 5_400_000 });
    expect(enforcement.reserveCostQuota).toHaveBeenCalledWith("u1", 4, {
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      ttlMs: 5_400_000,
    });
  });

  it("forwards an explicit dispatchId in the reserve input alongside ttlMs", async () => {
    await reserveCostQuota("u1", 4, { ttlMs: 5_400_000, dispatchId: "d-2" });
    expect(enforcement.reserveCostQuota).toHaveBeenCalledWith("u1", 4, {
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      ttlMs: 5_400_000,
      dispatchId: "d-2",
    });
  });

  it("a denied verdict maps to QuotaError 409", async () => {
    enforcement.reserveCostQuota.mockResolvedValue({
      allowed: false,
      breach: { kind: "cost", message: "Cost quota reached", limitCents: 1000, usedCents: 998 },
    });
    const err = await reserveCostQuota("u1", 300).catch((e: unknown) => e as QuotaError);
    expect(err).toBeInstanceOf(QuotaError);
    expect((err as QuotaError).status).toBe(409);
    expect((err as QuotaError).payload).toEqual({
      error: "Cost quota reached",
      quota: "cost",
      limitCents: 1000,
      usedCents: 998,
    });
  });
});

// ── settleCostHold (holdKind, image row pre-delegation, fallback cents) ─────

describe("settleCostHold (delegation)", () => {
  const IMAGE_USAGE = {
    organizationId: "org-1",
    workspaceId: "ws-1",
    userId: "u1",
    chatId: "chat-1",
    model: "sd15",
    currency: "USD",
    count: 2,
  };

  it("cost hold with imageUsage: writes ONE ledger row BEFORE the delegation", async () => {
    const order: string[] = [];
    usage.create.mockImplementation(async () => {
      order.push("row");
      return {} as never;
    });
    enforcement.settleCostHold.mockImplementation(async () => {
      order.push("seam");
    });

    await settleCostHold("h1", 250, { holdKind: "cost", imageUsage: IMAGE_USAGE });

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
    expect(new Prisma.Decimal(data.totalCost).toNumber()).toBe(2.5);
    expect(enforcement.settleCostHold).toHaveBeenCalledTimes(1);
    expect(enforcement.settleCostHold).toHaveBeenCalledWith("h1", 250, { holdKind: "cost" });
    expect(order).toEqual(["row", "seam"]);
  });

  it("empty hold id: still writes the priced row and does NOT call the seam", async () => {
    await settleCostHold("", 250, { holdKind: "cost", imageUsage: IMAGE_USAGE });
    expect(usage.create).toHaveBeenCalledTimes(1);
    expect(new Prisma.Decimal(usage.create.mock.calls[0]![0].data.totalCost).toNumber()).toBe(2.5);
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("writes NO row when the request produced nothing", async () => {
    await settleCostHold("h1", 0, { holdKind: "cost", imageUsage: { ...IMAGE_USAGE, count: 0 } });
    expect(usage.create).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).toHaveBeenCalledWith("h1", 0, { holdKind: "cost" });
  });

  it("a TOKENS hold with imageUsage writes no row (the wall is not image spend)", async () => {
    await settleCostHold("hTok", 0, { holdKind: "tokens", imageUsage: IMAGE_USAGE });
    expect(usage.create).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).toHaveBeenCalledWith("hTok", 0, { holdKind: "tokens" });
  });

  it("cost hold, null actual + tokensFallback: computes the core SC-4 fallbackCents", async () => {
    await settleCostHold("h1", null, {
      holdKind: "cost",
      tokensFallback: { promptTokens: 1_000_000, completionTokens: 0, model: "m" },
    });
    // 1M prompt × 500c/1M (built-in floor) = 500 cents.
    expect(enforcement.settleCostHold).toHaveBeenCalledWith("h1", null, {
      holdKind: "cost",
      tokensFallback: { promptTokens: 1_000_000, completionTokens: 0, model: "m" },
      fallbackCents: 500,
    });
  });

  it("token hold: passes tokensFallback but NEVER a fallbackCents and reads no fallback setting", async () => {
    await settleCostHold("hTok", null, {
      holdKind: "tokens",
      tokensFallback: { promptTokens: 60_000, completionTokens: 10_000, model: "m" },
    });
    const settleOpts = enforcement.settleCostHold.mock.calls[0]![2] as Record<string, unknown>;
    expect(settleOpts).toEqual({
      holdKind: "tokens",
      tokensFallback: { promptTokens: 60_000, completionTokens: 10_000, model: "m" },
    });
    expect(settleOpts).not.toHaveProperty("fallbackCents");
    expect(mockedGetSetting).not.toHaveBeenCalled();
  });

  it("a seam throw is fail-open: one warn, no rethrow", async () => {
    enforcement.settleCostHold.mockRejectedValue(new Error("provider down"));
    await expect(settleCostHold("h1", 10, { holdKind: "cost" })).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("TTL reaper will void"));
  });
});

// ── buildCostBalance (ledger read core-owned, rebuild delegated) ────────────

describe("buildCostBalance (delegation)", () => {
  it("P1: echoes the ledger read without a seam call", async () => {
    hasProvider.mockReturnValue(false);
    usage.findMany.mockResolvedValue([
      { totalCost: new Prisma.Decimal("1.00"), currency: "USD", promptTokens: 0, completionTokens: 0, model: "m" },
    ] as never);
    quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 40 } } as never);
    await expect(buildCostBalance("u1")).resolves.toEqual({
      limitCents: null,
      spentCents: 140,
      holdsCents: 40,
    });
    expect(seam).not.toHaveBeenCalled();
    expect(readInput).not.toHaveBeenCalled();
  });

  it("provider present: reads the ledger first and passes the exact balance input", async () => {
    usage.findMany.mockResolvedValue([
      { totalCost: new Prisma.Decimal("1.00"), currency: "USD", promptTokens: 0, completionTokens: 0, model: "m" },
    ] as never);
    quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 40 } } as never);

    await expect(buildCostBalance("u1")).resolves.toEqual({
      limitCents: 1000,
      spentCents: 140,
      holdsCents: 40,
    });
    expect(enforcement.buildCostBalance).toHaveBeenCalledTimes(1);
    expect(enforcement.buildCostBalance).toHaveBeenCalledWith({
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      userId: "u1",
      usedCents: 100,
      holdsCents: 40,
    });
  });
});

// ── resetCostQuota (anchor core-owned, rebuild delegated) ───────────────────

describe("resetCostQuota (delegation)", () => {
  it("P1: writes NO anchor and calls no seam", async () => {
    hasProvider.mockReturnValue(false);
    const res = await resetCostQuota("u1", "manual");
    expect(res.inserted).toBe(false);
    expect(quotaReset.create).not.toHaveBeenCalled();
    expect(seam).not.toHaveBeenCalled();
    expect(readInput).not.toHaveBeenCalled();
  });

  it("provider present: writes the core anchor and passes {userId, usedCents, holdsCents, atIso, inserted}", async () => {
    const res = await resetCostQuota("u1", "manual");
    expect(quotaReset.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ userId: "u1", kind: COST_KIND }) }),
    );
    const input = enforcement.resetCostQuota.mock.calls[0]![0] as Record<string, unknown>;
    expect(input).toEqual(
      expect.objectContaining({
        tiersRaw: RAW.tiersRaw,
        presetRaw: RAW.presetRaw,
        userId: "u1",
        usedCents: 0,
        holdsCents: 0,
        inserted: true,
      }),
    );
    expect(typeof input.atIso).toBe("string");
    expect(res).toEqual({ inserted: true, at: new Date("2026-12-12T00:00:00.000Z") });
  });

  it("a seam throw returns the core anchor result (fail-open, one warn)", async () => {
    enforcement.resetCostQuota.mockRejectedValue(new Error("provider down"));
    const res = await resetCostQuota("u1", "manual");
    expect(res.inserted).toBe(true);
    expect(res.at).toBeInstanceOf(Date);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Balance reconcile after reset failed"));
  });
});

// ── voidExpiredHolds (cutoff ISO) ───────────────────────────────────────────

describe("voidExpiredHolds (delegation)", () => {
  it("P1: sweeps nothing", async () => {
    hasProvider.mockReturnValue(false);
    await expect(voidExpiredHolds(new Date())).resolves.toBe(0);
    expect(seam).not.toHaveBeenCalled();
  });

  it("passes the cutoff as an ISO string to the seam", async () => {
    const cutoff = new Date("2026-12-12T10:00:00.000Z");
    await expect(voidExpiredHolds(cutoff)).resolves.toBe(3);
    expect(enforcement.voidExpiredHolds).toHaveBeenCalledTimes(1);
    expect(enforcement.voidExpiredHolds).toHaveBeenCalledWith("2026-12-12T10:00:00.000Z");
  });
});

// ── attachHoldToDocument / findPendingHoldByDocumentId ──────────────────────

describe("attachHoldToDocument (delegation)", () => {
  it("empty hold id: no seam call", async () => {
    await attachHoldToDocument("", "doc-1");
    expect(seam).not.toHaveBeenCalled();
  });

  it("delegates the pair to the seam", async () => {
    await attachHoldToDocument("h1", "doc-1");
    expect(enforcement.attachHoldToDocument).toHaveBeenCalledWith("h1", "doc-1");
  });

  it("forwards an optional dispatchId as the third provider argument only when defined", async () => {
    await attachHoldToDocument("h1", "doc-1", "d-1");
    expect(enforcement.attachHoldToDocument).toHaveBeenCalledWith("h1", "doc-1", "d-1");
    expect(enforcement.attachHoldToDocument).toHaveBeenCalledTimes(1);
    expect(enforcement.attachHoldToDocument.mock.calls[0]).toHaveLength(3);
  });

  it("a seam throw is fail-open: one warn, no rethrow", async () => {
    enforcement.attachHoldToDocument.mockRejectedValue(new Error("provider down"));
    await expect(attachHoldToDocument("h1", "doc-1")).resolves.toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("document-attach failed"));
  });
});

describe("findPendingHoldByDocumentId (delegation)", () => {
  it("P1: null without a seam call", async () => {
    hasProvider.mockReturnValue(false);
    await expect(findPendingHoldByDocumentId("doc-1")).resolves.toBeNull();
    expect(seam).not.toHaveBeenCalled();
  });

  it("provider present: delegates with the documentId", async () => {
    await expect(findPendingHoldByDocumentId("doc-1")).resolves.toEqual({
      id: "hold-doc",
      tokenHoldId: "",
      userId: "u1",
    });
    expect(enforcement.findPendingHoldByDocumentId).toHaveBeenCalledWith("doc-1");
  });

  it("forwards an optional dispatchId as the second provider argument only when defined", async () => {
    await expect(findPendingHoldByDocumentId("doc-1", "d-1")).resolves.toEqual({
      id: "hold-doc",
      tokenHoldId: "",
      userId: "u1",
    });
    expect(enforcement.findPendingHoldByDocumentId).toHaveBeenCalledWith("doc-1", "d-1");
    expect(enforcement.findPendingHoldByDocumentId).toHaveBeenCalledTimes(1);
    expect(enforcement.findPendingHoldByDocumentId.mock.calls[0]).toHaveLength(2);
  });
});

// ── reserveIngestHold (dispatchId mint, Phase 37 MONEY-07) ──────────────────

describe("reserveIngestHold (dispatchId mint)", () => {
  const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  it("mints a UUID dispatchId, passes it in the reserve input and returns it", async () => {
    userTable.findUnique.mockResolvedValue({
      tokenQuotaLimit: 50_000,
      tokenQuotaUnlimited: false,
    } as never);

    const res = await reserveIngestHold("u1", 1024);

    expect(res.dispatchId).toBeDefined();
    expect(res.dispatchId).toMatch(UUID_SHAPE);
    expect(enforcement.reserveUsageHold).toHaveBeenCalledTimes(1);
    const [principal, input] = enforcement.reserveUsageHold.mock.calls[0]!;
    expect(principal).toBe("u1");
    expect(input).toEqual({
      tiersRaw: RAW.tiersRaw,
      presetRaw: RAW.presetRaw,
      estimateCents: expect.any(Number),
      estimateTokens: expect.any(Number),
      tokenLimit: 50_000,
      dispatchId: res.dispatchId,
    });
    expect(res.costHoldId).toBe("cost-hold");
    expect(res.tokenHoldId).toBe("token-hold");
  });

  it("mints distinct dispatchIds on two calls", async () => {
    userTable.findUnique.mockResolvedValue({
      tokenQuotaLimit: 50_000,
      tokenQuotaUnlimited: false,
    } as never);

    const first = await reserveIngestHold("u1", 1024);
    const second = await reserveIngestHold("u1", 1024);

    expect(first.dispatchId).toMatch(UUID_SHAPE);
    expect(second.dispatchId).toMatch(UUID_SHAPE);
    expect(first.dispatchId).not.toBe(second.dispatchId);
  });
});

// ── The priced ledger row survives an EMPTY hold id ──────

describe("Empty-hold ledger rows (cost-enforcement port)", () => {
  it("settleIngestHold writes ONE priced row with holdId \"\" and calls no seam settle", async () => {
    await settleIngestHold("", {
      embeddingTokens: 5,
      model: "text-embedding-3-small",
      providerId: "openai",
      documentId: "doc-1",
      userId: "u1",
      workspaceId: "ws-1",
      organizationId: "org-1",
    });

    expect(usage.create).toHaveBeenCalledTimes(1);
    expect(usage.create.mock.calls[0]![0].data).toEqual(
      expect.objectContaining({
        userId: "u1",
        workspaceId: "ws-1",
        organizationId: "org-1",
        promptTokens: 5,
        totalTokens: 5,
      }),
    );
    // No hold id: the seam settle must never be called.
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("settleIngestHold with zero tokens writes no row and calls no seam", async () => {
    await settleIngestHold("", {
      embeddingTokens: 0,
      model: "local",
      providerId: "",
      documentId: "doc-1",
      userId: "u1",
      workspaceId: "ws-1",
    });

    expect(usage.create).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("settleEmbedRunHold writes the priced row with BOTH ids empty; the owner gate is the principal", async () => {
    await settleEmbedRunHold("", "", "u1", {
      embeddingTokens: 7,
      model: "text-embedding-3-small",
      workspaceId: "archive:a1",
      organizationId: "org-embed",
    });

    expect(usage.create).toHaveBeenCalledTimes(1);
    expect(usage.create.mock.calls[0]![0].data).toEqual(
      expect.objectContaining({ userId: "u1", organizationId: "org-embed", promptTokens: 7, totalTokens: 7 }),
    );
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("settleEmbedRunHold stamps the supplied organization on the PRICED arm too (267 WR-05)", async () => {
    mockedPricing.mockResolvedValueOnce({
      inputCostPerToken: new Prisma.Decimal("0.000001"),
      outputCostPerToken: new Prisma.Decimal("0"),
      currency: "USD",
    } as never);

    await settleEmbedRunHold("cost-hold", "token-hold", "u1", {
      embeddingTokens: 10,
      model: "text-embedding-3-small",
      workspaceId: "archive:a2",
      organizationId: "org-priced",
    });

    expect(usage.create).toHaveBeenCalledTimes(1);
    expect(usage.create.mock.calls[0]![0].data).toEqual(
      expect.objectContaining({ organizationId: "org-priced", workspaceId: "archive:a2", promptTokens: 10 }),
    );
  });

  it("settleEmbedRunHold with no principal writes nothing (owner gate preserved)", async () => {
    await settleEmbedRunHold("", "", "", {
      embeddingTokens: 7,
      model: "text-embedding-3-small",
      workspaceId: "archive:a1",
      organizationId: "org-embed",
    });

    expect(usage.create).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });
});

// ── QT-4: buildTokensBalance (the token wall's core reconciler) ─────────────

describe("buildTokensBalance (QT-4)", () => {
  beforeEach(() => {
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

// ── CR-01: the image row is the consumption truth ───────────────────────────

describe("CR-01 image ledger row (core-owned, pre-delegation)", () => {
  const IMAGE_USAGE = {
    organizationId: "org-1",
    workspaceId: "ws-1",
    userId: "u1",
    chatId: "chat-1",
    model: "sd15",
    currency: "USD",
    count: 2,
  };

  it("writes the row even when the cost quota is unlimited (no hold)", async () => {
    await settleCostHold("", 4, { holdKind: "cost", imageUsage: IMAGE_USAGE });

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
    // No hold existed: no seam settle, no balance movement.
    expect(quotaBalance.updateMany).not.toHaveBeenCalled();
    expect(enforcement.settleCostHold).not.toHaveBeenCalled();
  });

  it("the written row is what getCostUsageCents prices and buildCostBalance forwards", async () => {
    await settleCostHold("hImg", 4, { holdKind: "cost", imageUsage: IMAGE_USAGE });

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
    expect(enforcement.buildCostBalance).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u1", usedCents: 4, holdsCents: 0 }),
    );
  });
});

// CR-01 (2026-12-13 review): `inputCostPerToken`/`outputCostPerToken` are
// per-token CURRENCY values; the quota is in integer cents. The priced
// estimation arms must cross that boundary through costToCents (×100) — the
// pre-fix code rounded the raw currency product and under-reserved a priced
// model by two orders of magnitude.
describe("priced estimation arms cross the currency→cents boundary (CR-01)", () => {
  it("estimateTurnCents reserves cents, not a rounded USD amount", async () => {
    mockedPricing.mockResolvedValueOnce({
      inputCostPerToken: new Prisma.Decimal("0.0000015"),
      outputCostPerToken: new Prisma.Decimal("0.000006"),
      currency: "USD",
    } as never);

    // 1000 tokens × 0.000006 USD/token = 0.006 USD = 0.6 cents → 1 cent.
    // The bug returned round(0.006) === 0.
    await expect(estimateTurnCents("u1", "provider-1", "gpt-x", 1000)).resolves.toBe(1);
  });

  it("resolveIngestEmbedding returns a per-token CENTS rate for a priced cloud provider", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => {
      if (key === "EMBEDDING_PROVIDER") return { key, value: "openai", readOnly: false } as never;
      if (key === "EMBEDDING_MODEL") return { key, value: "", readOnly: false } as never;
      return { key, value: "", readOnly: false } as never;
    });
    (mockedPrisma.provider.findFirst as jest.Mock).mockResolvedValue({
      id: "provider-1",
      type: "openai",
      models: [{ name: "text-embedding-3-small" }],
    } as never);
    mockedPricing.mockResolvedValueOnce({
      inputCostPerToken: new Prisma.Decimal("0.0000015"),
      outputCostPerToken: new Prisma.Decimal("0"),
      currency: "USD",
    } as never);

    const metering = await resolveIngestEmbedding("u1");
    expect(metering.providerId).toBe("provider-1");
    expect(metering.model).toBe("text-embedding-3-small");
    // 0.0000015 USD/token × 100 = 0.00015 cents/token (the bug: 0.0000015).
    expect(String(metering.inputRateCentsPerToken)).toBe("0.00015");
    // 4 MB → 2,000,000 estimated tokens × 0.00015 cents = 300 cents.
    expect(estimateIngestCents(4_000_000, metering.inputRateCentsPerToken)).toBe(300);
  });
});
