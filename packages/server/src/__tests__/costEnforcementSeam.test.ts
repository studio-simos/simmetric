// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 237 (CQ-01/CQ-02) — the cost-enforcement seam battery.
 *
 * Mirrors billingProviderRegistry.test.ts conventions: the REAL registry
 * module is deliberately NOT jest.mock-ed — the contract is proven through
 * the actual single slot. Only the ambient logger edge is mocked.
 *
 * Pins:
 *  - empty slot → the module-level Community no-op reference itself;
 *  - per-call resolution (a registration and a `null` reset take effect on
 *    the very next call);
 *  - per-member fallback for a partial provider + exactly ONE latched warn;
 *  - the structural no-op answers the core facade relies on.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import { logger } from "../utils/logger";
import { setBillingProvider } from "../services/billingProviderRegistry";
import {
  isCommercialLicense,
  resetLicensePostureForTests,
  setCommercialLicense,
} from "../services/licensePostureRegistry";
import {
  announceCostEnforcementPosture,
  getCostEnforcementPosture,
  hasCostEnforcementProvider,
  isCostEnforcementExpected,
  resetCostEnforcementStateForTests,
  resolveCostEnforcement,
} from "../services/costEnforcementSeam";

const SEAM_MEMBERS = [
  "getCostTierCatalog",
  "resolveCostQuota",
  "reserveUsageHold",
  "reserveCostQuota",
  "settleCostHold",
  "resetCostQuota",
  "voidExpiredHolds",
  "buildCostBalance",
  "attachHoldToDocument",
  "findPendingHoldByDocumentId",
] as const;

/** A complete provider double — every enforcement member is a jest.fn(). */
function makeFullProvider() {
  return {
    getCostTierCatalog: jest.fn().mockResolvedValue({ pro: 5000 }),
    resolveCostQuota: jest.fn().mockResolvedValue({ limitCents: 5000, source: "tier" }),
    reserveUsageHold: jest
      .fn()
      .mockResolvedValue({ allowed: true, costHoldId: "c1", tokenHoldId: "t1", estimateCents: 12 }),
    reserveCostQuota: jest.fn().mockResolvedValue({ allowed: true, holdId: "c1", estimateCents: 12 }),
    settleCostHold: jest.fn().mockResolvedValue(undefined),
    resetCostQuota: jest.fn().mockResolvedValue({ inserted: true, at: "2026-11-02T00:00:00.000Z" }),
    voidExpiredHolds: jest.fn().mockResolvedValue(3),
    buildCostBalance: jest
      .fn()
      .mockImplementation(async (input) => ({
        limitCents: 5000,
        spentCents: input.usedCents,
        holdsCents: input.holdsCents,
      })),
    attachHoldToDocument: jest.fn().mockResolvedValue(undefined),
    findPendingHoldByDocumentId: jest.fn().mockResolvedValue(null),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  setBillingProvider(null);
  resetCostEnforcementStateForTests();
  resetLicensePostureForTests();
});

afterEach(() => {
  setBillingProvider(null);
  resetCostEnforcementStateForTests();
  resetLicensePostureForTests();
});

describe("costEnforcementSeam — Community no-op (CQ-02, D-08)", () => {
  it("resolves the SAME module-level no-op object on repeated calls with an empty slot", () => {
    const first = resolveCostEnforcement();
    const second = resolveCostEnforcement();
    expect(first).toBe(second);
    expect(hasCostEnforcementProvider()).toBe(false);
  });

  it("the no-op answers unlimited resolution, empty holds, zero reaper and no pending hold", async () => {
    const seam = resolveCostEnforcement();

    await expect(seam.resolveCostQuota({ tiersRaw: "", presetRaw: "", userId: "user-1" })).resolves.toEqual({
      limitCents: null,
      source: "unset",
    });
    await expect(
      seam.reserveCostQuota("user-1", 500),
    ).resolves.toEqual({ allowed: true, holdId: "", estimateCents: 0 });
    await expect(
      seam.reserveUsageHold("user-1", {
        tiersRaw: "",
        presetRaw: "",
        estimateCents: 500,
        estimateTokens: 100,
        tokenLimit: null,
      }),
    ).resolves.toEqual({
      allowed: true,
      costHoldId: "",
      tokenHoldId: "",
      estimateCents: 0,
    });
    await expect(seam.voidExpiredHolds()).resolves.toBe(0);
    await expect(seam.findPendingHoldByDocumentId("doc-1")).resolves.toBeNull();
    await expect(
      seam.buildCostBalance({
        tiersRaw: "",
        presetRaw: "",
        userId: "user-1",
        usedCents: 700,
        holdsCents: 30,
      }),
    ).resolves.toEqual({ limitCents: null, spentCents: 730, holdsCents: 30 });
    await expect(seam.getCostTierCatalog()).resolves.toEqual({});
  });

  it("latches exactly ONE warning across repeated resolutions, and the reset restores it", () => {
    expect(getCostEnforcementPosture().warningLatched).toBe(false);

    resolveCostEnforcement();
    resolveCostEnforcement();
    resolveCostEnforcement();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(getCostEnforcementPosture().warningLatched).toBe(true);

    resetCostEnforcementStateForTests();
    expect(getCostEnforcementPosture().warningLatched).toBe(false);
    resolveCostEnforcement();
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });
});

describe("costEnforcementSeam — per-call resolution (CQ-01, D-05)", () => {
  it("a registration takes effect on the NEXT call, and a null reset restores the no-op reference", async () => {
    const before = resolveCostEnforcement();
    const provider = makeFullProvider();

    setBillingProvider(provider);
    const withProvider = resolveCostEnforcement();
    expect(withProvider).not.toBe(before);
    expect(hasCostEnforcementProvider()).toBe(true);

    await withProvider.reserveCostQuota("user-1", 900);
    expect(provider.reserveCostQuota).toHaveBeenCalledWith("user-1", 900);

    setBillingProvider(null);
    const afterReset = resolveCostEnforcement();
    expect(afterReset).toBe(before);
  });

  it("a complete provider resolves mode provider with no missing members and no warning", async () => {
    const provider = makeFullProvider();
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    expect(getCostEnforcementPosture()).toEqual({
      mode: "provider",
      providerPresent: true,
      missingMembers: [],
      warningLatched: false,
    });
    await expect(seam.resolveCostQuota({ tiersRaw: "", presetRaw: "", userId: "user-1" })).resolves.toEqual({
      limitCents: 5000,
      source: "tier",
    });
    expect(provider.resolveCostQuota).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("the provider object is preserved as `this` for a method that reads it", async () => {
    const provider = {
      ...makeFullProvider(),
      marker: "kept",
    };
    provider.resolveCostQuota = jest.fn(function () {
      return Promise.resolve({ limitCents: this.marker === "kept" ? 1 : 2, source: "tier" });
    });
    setBillingProvider(provider);

    await expect(
      resolveCostEnforcement().resolveCostQuota({ tiersRaw: "", presetRaw: "", userId: "user-1" }),
    ).resolves.toEqual({ limitCents: 1, source: "tier" });
  });
});

describe("costEnforcementSeam — partial degradation (CQ-02, D-06)", () => {
  it("a partial provider reports mode partial and names the missing members", () => {
    const partial = { reserveUsageHold: jest.fn() };
    setBillingProvider(partial);

    const posture = getCostEnforcementPosture();
    expect(posture.mode).toBe("partial");
    expect(posture.providerPresent).toBe(true);
    expect(posture.missingMembers).toEqual(
      SEAM_MEMBERS.filter((member) => member !== "reserveUsageHold"),
    );
  });

  it("a partial provider warns exactly ONCE across repeated resolutions", () => {
    setBillingProvider({ reserveUsageHold: jest.fn() });

    resolveCostEnforcement();
    resolveCostEnforcement();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0][0])).toContain("partial");
    expect(String(logger.warn.mock.calls[0][0])).toContain("resolveCostQuota");
  });

  it("missing members fall back to the no-op while present members delegate", async () => {
    const provider = {
      reserveUsageHold: jest.fn().mockResolvedValue({
        allowed: true,
        costHoldId: "c",
        tokenHoldId: "t",
        estimateCents: 5,
      }),
    };
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(
      seam.reserveUsageHold("user-1", {
        tiersRaw: "",
        presetRaw: "",
        estimateCents: 5,
        estimateTokens: 1,
        tokenLimit: 10,
      }),
    ).resolves.toEqual({ allowed: true, costHoldId: "c", tokenHoldId: "t", estimateCents: 5 });
    expect(provider.reserveUsageHold).toHaveBeenCalledTimes(1);

    // A missing member resolves the Community no-op behaviour.
    await expect(seam.findPendingHoldByDocumentId("doc-1")).resolves.toBeNull();
  });
});

describe("costEnforcementSeam — read argument forwarding (Phase 37 MONEY-07)", () => {
  it("findPendingHoldByDocumentId forwards both documentId and dispatchId to the provider", async () => {
    const provider = makeFullProvider();
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(seam.findPendingHoldByDocumentId("doc-1", "d-1")).resolves.toBeNull();

    expect(provider.findPendingHoldByDocumentId).toHaveBeenCalledTimes(1);
    expect(provider.findPendingHoldByDocumentId).toHaveBeenCalledWith("doc-1", "d-1");
  });

  it("a throwing findPendingHoldByDocumentId fails open to null with code=cost_read_failed and no id value in the log", async () => {
    const provider = makeFullProvider();
    provider.findPendingHoldByDocumentId = jest
      .fn()
      .mockRejectedValue(new Error("boom dispatch-d-1 doc-1"));
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(seam.findPendingHoldByDocumentId("doc-1", "d-1")).resolves.toBeNull();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const line = String(logger.warn.mock.calls[0][0]);
    expect(line).toContain("code=cost_read_failed");
    expect(line).not.toContain("doc-1");
    expect(line).not.toContain("d-1");
    expect(line).not.toContain("boom");
  });

  it("a partial provider missing findPendingHoldByDocumentId still resolves null through the no-op", async () => {
    const provider = makeFullProvider();
    delete (provider as Record<string, unknown>).findPendingHoldByDocumentId;
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(seam.findPendingHoldByDocumentId("doc-1", "d-1")).resolves.toBeNull();
  });
});

describe("costEnforcementSeam — boot posture declaration (D-10)", () => {
  it("announces once per process and names the Community no-op", () => {
    announceCostEnforcementPosture();
    announceCostEnforcementPosture();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0][0])).toContain("Community no-op");
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("announces one info line when a complete provider is present", () => {
    setBillingProvider(makeFullProvider());
    announceCostEnforcementPosture();
    announceCostEnforcementPosture();

    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("announces one warn line naming missing members for a partial provider", () => {
    setBillingProvider({ reserveUsageHold: jest.fn() });
    announceCostEnforcementPosture();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0][0])).toContain("partial");
    expect(String(logger.warn.mock.calls[0][0])).toContain("buildCostBalance");
  });
});

// ─── Phase 18 HARDEN-01 (D-01/D-02): fail-closed reserves ──────────────
//
// The licence distinguishes a legitimate Community no-op from a commercial
// deployment running without enforcement. ONLY the two reserve members deny;
// every read stays fail-open.

const DENY = {
  allowed: false,
  breach: { kind: "cost", message: "Cost enforcement unavailable" },
} as const;

function usageInput() {
  return {
    tiersRaw: "",
    presetRaw: "",
    estimateCents: 5,
    estimateTokens: 10,
    tokenLimit: null,
  };
}

describe("costEnforcementSeam — commercial fail-closed reserves (HARDEN-01, D-01/D-02)", () => {
  it("Community + no provider keeps the SAME no-op object, allows reserves and warns once", async () => {
    const first = resolveCostEnforcement();
    const second = resolveCostEnforcement();

    expect(first).toBe(second);
    await expect(first.reserveCostQuota("user-1", 10)).resolves.toEqual({
      allowed: true,
      holdId: "",
      estimateCents: 0,
    });
    await expect(first.reserveUsageHold("user-1", usageInput())).resolves.toEqual({
      allowed: true,
      costHoldId: "",
      tokenHoldId: "",
      estimateCents: 0,
    });
    expect(hasCostEnforcementProvider()).toBe(false);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("commercial + no provider denies BOTH reserves, keeps every read no-op, reports expected and logs one error", async () => {
    setCommercialLicense(true);
    expect(isCommercialLicense()).toBe(true);
    expect(isCostEnforcementExpected()).toBe(true);

    const seam = resolveCostEnforcement();

    await expect(seam.reserveCostQuota("user-1", 10)).resolves.toEqual(DENY);
    await expect(seam.reserveUsageHold("user-1", usageInput())).resolves.toEqual(DENY);

    // Reads keep their Community no-op answers (D-02 — reads never deny).
    await expect(
      seam.resolveCostQuota({ tiersRaw: "", presetRaw: "", userId: "user-1" }),
    ).resolves.toEqual({ limitCents: null, source: "unset" });
    await expect(seam.getCostTierCatalog()).resolves.toEqual({});
    await expect(seam.voidExpiredHolds()).resolves.toBe(0);
    await expect(seam.findPendingHoldByDocumentId("doc-1")).resolves.toBeNull();
    await expect(
      seam.buildCostBalance({
        tiersRaw: "",
        presetRaw: "",
        userId: "user-1",
        usedCents: 700,
        holdsCents: 30,
      }),
    ).resolves.toEqual({ limitCents: null, spentCents: 730, holdsCents: 30 });

    expect(hasCostEnforcementProvider()).toBe(true);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(String(logger.error.mock.calls[0][0])).toContain("code=cost_enforcement_unavailable");
  });

  it("does not mutate the Community no-op: switching back to Community restores unlimited reserves", async () => {
    setCommercialLicense(true);
    const commercial = resolveCostEnforcement();
    await expect(commercial.reserveCostQuota("user-1", 10)).resolves.toEqual(DENY);

    setCommercialLicense(false);
    const community = resolveCostEnforcement();
    await expect(community.reserveCostQuota("user-1", 10)).resolves.toEqual({
      allowed: true,
      holdId: "",
      estimateCents: 0,
    });
  });

  it("commercial + provider exposing ONLY reserveUsageHold denies reserveCostQuota and delegates reserveUsageHold", async () => {
    setCommercialLicense(true);
    const provider = {
      reserveUsageHold: jest.fn().mockResolvedValue({
        allowed: true,
        costHoldId: "c",
        tokenHoldId: "t",
        estimateCents: 5,
      }),
    };
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(seam.reserveUsageHold("user-1", usageInput())).resolves.toEqual({
      allowed: true,
      costHoldId: "c",
      tokenHoldId: "t",
      estimateCents: 5,
    });
    expect(provider.reserveUsageHold).toHaveBeenCalledTimes(1);

    await expect(seam.reserveCostQuota("user-1", 5)).resolves.toEqual(DENY);
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(String(logger.error.mock.calls[0][0])).toContain("reserveCostQuota");
  });

  it("mirror: commercial + provider exposing ONLY reserveCostQuota denies reserveUsageHold and delegates reserveCostQuota", async () => {
    setCommercialLicense(true);
    const provider = {
      reserveCostQuota: jest.fn().mockResolvedValue({
        allowed: true,
        holdId: "h",
        estimateCents: 3,
      }),
    };
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(seam.reserveCostQuota("user-1", 3)).resolves.toEqual({
      allowed: true,
      holdId: "h",
      estimateCents: 3,
    });
    expect(provider.reserveCostQuota).toHaveBeenCalledTimes(1);

    await expect(seam.reserveUsageHold("user-1", usageInput())).resolves.toEqual(DENY);
  });

  it("a throwing reserve returns the deny payload and logs code + class, never the thrown message", async () => {
    const provider = makeFullProvider();
    provider.reserveCostQuota = jest
      .fn()
      .mockRejectedValue(new Error("host=db.internal password=secret"));
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(seam.reserveCostQuota("user-1", 10)).resolves.toEqual(DENY);

    expect(logger.error).toHaveBeenCalledTimes(1);
    const line = String(logger.error.mock.calls[0][0]);
    expect(line).toContain("code=cost_enforcement_unavailable");
    expect(line).toContain("class=Error");
    expect(line).not.toContain("host=db.internal");
    expect(line).not.toContain("password=secret");
  });
});

// ─── Phase 18 HARDEN-01 (D-03): the boot posture line ──────────────────
describe("costEnforcementSeam — boot posture declaration under a licence", () => {
  it("emits exactly one error when a commercial licence has no provider", () => {
    setCommercialLicense(true);
    announceCostEnforcementPosture();
    announceCostEnforcementPosture();

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(String(logger.error.mock.calls[0][0])).toContain("code=cost_enforcement_unavailable");
  });

  it("emits one warn (never an error) under Community with no provider", () => {
    announceCostEnforcementPosture();
    announceCostEnforcementPosture();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(String(logger.warn.mock.calls[0][0])).toContain("Community no-op");
  });

  it("emits one error for a commercial partial provider missing a reserve member", () => {
    setCommercialLicense(true);
    setBillingProvider({ reserveUsageHold: jest.fn() });
    announceCostEnforcementPosture();

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(String(logger.error.mock.calls[0][0])).toContain("mode=partial");
  });
});

// ─── Phase 46 MONEY-12 (D-05): malformed usedCents Community no-op contract ──
//
// The provider validates `usedCents` with `assertEstimate` before any read or
// write and rejects a malformed value with an error whose `name` is
// `InvalidCostEstimateError` (the provider class is never imported here — IP
// boundary). `containRead` intentionally absorbs that throw and answers the
// member's declared `communityNoOp` default with zero provider writes.
describe("costEnforcementSeam — malformed usedCents Community no-op contract (MONEY-12, D-05)", () => {
  const malformedUsedCentsError = () =>
    Object.assign(new Error("usedCents must be a non-negative safe integer"), {
      name: "InvalidCostEstimateError",
    });

  const OTHER_MEMBERS = [
    "reserveCostQuota",
    "reserveUsageHold",
    "settleCostHold",
    "attachHoldToDocument",
    "findPendingHoldByDocumentId",
    "voidExpiredHolds",
    "resolveCostQuota",
    "getCostTierCatalog",
  ] as const;

  it("buildCostBalance on a malformed usedCents answers { limitCents: null, spentCents, holdsCents } with one cost_read_failed warn and zero provider writes", async () => {
    const provider = makeFullProvider();
    provider.buildCostBalance = jest.fn().mockRejectedValue(malformedUsedCentsError());
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(
      seam.buildCostBalance({
        tiersRaw: "",
        presetRaw: "",
        userId: "user-1",
        usedCents: 700,
        holdsCents: 30,
      }),
    ).resolves.toEqual({ limitCents: null, spentCents: 730, holdsCents: 30 });

    expect(provider.buildCostBalance).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const line = String(logger.warn.mock.calls[0]?.[0]);
    expect(line).toContain("code=cost_read_failed");
    expect(line).toContain("buildCostBalance");
    for (const member of OTHER_MEMBERS) {
      expect(provider[member]).not.toHaveBeenCalled();
    }
    expect(provider.resetCostQuota).not.toHaveBeenCalled();
  });

  it("resetCostQuota on a malformed usedCents answers { inserted: false, at: ISO } with one cost_read_failed warn and zero provider writes", async () => {
    const provider = makeFullProvider();
    provider.resetCostQuota = jest.fn().mockRejectedValue(malformedUsedCentsError());
    setBillingProvider(provider);

    const seam = resolveCostEnforcement();
    await expect(
      seam.resetCostQuota({
        tiersRaw: "",
        presetRaw: "",
        userId: "user-1",
        usedCents: 700,
        holdsCents: 30,
        atIso: "2026-11-02T00:00:00.000Z",
        inserted: true,
      }),
    ).resolves.toEqual({ inserted: false, at: expect.any(String) });

    expect(provider.resetCostQuota).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const line = String(logger.warn.mock.calls[0]?.[0]);
    expect(line).toContain("code=cost_read_failed");
    expect(line).toContain("resetCostQuota");
    for (const member of OTHER_MEMBERS) {
      expect(provider[member]).not.toHaveBeenCalled();
    }
    expect(provider.buildCostBalance).not.toHaveBeenCalled();
  });
});
