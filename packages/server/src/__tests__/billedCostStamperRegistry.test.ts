// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-l47 (TB-02), TB-03 part 3 — the `billing-stamp` IoC slot.
 *
 * Pins the three things that make this seam safe:
 *
 *  - AN EMPTY SLOT IS A REAL NO-OP: the resolver returns ONE module-level
 *    no-op reference (identity assertion — and `setBilledCostStamper(null)`
 *    restores that same reference). With the license flag BOTH off (Community)
 *    and on (licensed-without-plugin) the answer is `{}` — an ABSENT
 *    `billedCost` — with no config read and no log line.
 *  - PRECEDENCE + STRUCTURAL BRIDGE: a registered stamper is invoked and its
 *    value is what callers write (any core config is not even consulted).
 *  - FAIL-OPEN: a stamper that throws or resolves nullish degrades to NO stamp
 *    (the answer is discarded, `billedCost` stays absent) with exactly one
 *    message-only warn instead of rejecting into the orchestrator's unguarded
 *    `finally`.
 *
 * The OPTIONALITY of `PluginContext.registerBilledCostStamper` is a type-level
 * property: it is proven by `pnpm --filter server typecheck` (every existing
 * plugin shape still compiles) and by the additive-posture arm of
 * billedCostStamperLoader.test.ts (a plugin calling none of the new members
 * loads).
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/licenseService", () => ({
  isFeatureEnabled: jest.fn(),
}));

import prisma from "../utils/prisma";
import { Prisma } from "@prisma/client";
import { logger } from "../utils/logger";
import { isFeatureEnabled } from "../services/licenseService";
import {
  getBilledCostStamper,
  resolveBilledCostStamper,
  setBilledCostStamper,
} from "../services/billedCostStamperRegistry";

const mockIsEnabled = isFeatureEnabled as jest.Mock;
const mockWarn = logger.warn as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  prisma.saasMarkupConfig.findUnique.mockReset();
  prisma.saasMarkupConfig.upsert.mockReset();
  setBilledCostStamper(null);
  mockIsEnabled.mockReturnValue(false);
});

afterEach(() => {
  setBilledCostStamper(null);
});

describe("empty slot — a module-level NO-OP, the plugin is the provider", () => {
  it("resolve returns the SAME module-level no-op reference on every call (identity)", () => {
    expect(getBilledCostStamper()).toBeNull();

    // Captured while empty — this is the reference teardown must restore.
    const fallback = resolveBilledCostStamper();
    expect(resolveBilledCostStamper()).toBe(fallback);

    setBilledCostStamper(async () => ({ billedCost: new Prisma.Decimal("9") }));
    expect(resolveBilledCostStamper()).not.toBe(fallback);

    setBilledCostStamper(null);
    expect(resolveBilledCostStamper()).toBe(fallback);
  });

  it("community: null cost and a priced cost both yield {}, with NO config read and NO log", async () => {
    const stamp = resolveBilledCostStamper();

    expect(await stamp(null)).toEqual({});
    expect(await stamp(new Prisma.Decimal("0.0075"))).toEqual({});

    expect(prisma.saasMarkupConfig.findUnique).not.toHaveBeenCalled();
    expect(prisma.saasMarkupConfig.upsert).not.toHaveBeenCalled();
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it("licensed WITHOUT the plugin: flag ON, no registered stamper → {} (no billedCost) and the config is never read", async () => {
    // TB-03 part 3 — the deliberate contract: the plugin is the stamping
    // provider, so a licensed deployment that does not install it records no
    // billed amount. A core formula no longer takes over.
    mockIsEnabled.mockReturnValue(true);

    const out = await resolveBilledCostStamper()(new Prisma.Decimal("0.0075"));

    expect(out).toEqual({});
    expect(out.billedCost).toBeUndefined();
    expect(prisma.saasMarkupConfig.findUnique).not.toHaveBeenCalled();
    expect(prisma.saasMarkupConfig.upsert).not.toHaveBeenCalled();
    expect(mockWarn).not.toHaveBeenCalled();
  });
});

describe("occupied slot — precedence, structural bridge, reset", () => {
  it("invokes the registered stamper and returns exactly its value, bypassing any core config", async () => {
    // Licensed, with the flag ON: the plugin's answer must not be shadowed.
    mockIsEnabled.mockReturnValue(true);
    const fallback = resolveBilledCostStamper();
    const stamper = jest.fn().mockResolvedValue({ billedCost: new Prisma.Decimal("0.5") });
    setBilledCostStamper(stamper);

    const resolved = resolveBilledCostStamper();
    expect(resolved).not.toBe(fallback);

    const out = await resolved(new Prisma.Decimal("0.0075"));

    expect(stamper).toHaveBeenCalledTimes(1);
    expect(String(stamper.mock.calls[0][0])).toBe("0.0075");
    expect(Number(out.billedCost)).toBe(0.5);
    // The no-op is BYPASSED, not merely overshadowed.
    expect(prisma.saasMarkupConfig.findUnique).not.toHaveBeenCalled();
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("accepts a structural (non-Decimal) answer — the shared contract has no @prisma/client", async () => {
    setBilledCostStamper((cost) => ({ billedCost: { toString: () => `stamped:${String(cost)}` } }));

    const out = await resolveBilledCostStamper()(new Prisma.Decimal("0.25"));

    expect(String(out.billedCost)).toBe("stamped:0.25");
  });

  it("a nullish answer is contained to {} instead of reaching the finalizer's spread", async () => {
    setBilledCostStamper(async () => undefined as unknown as { billedCost?: unknown });

    expect(await resolveBilledCostStamper()(new Prisma.Decimal("1"))).toEqual({});
  });

  it("setBilledCostStamper(null) restores the no-op reference (no stale closure)", () => {
    const fallback = resolveBilledCostStamper();
    setBilledCostStamper(async () => ({ billedCost: new Prisma.Decimal("9") }));
    expect(resolveBilledCostStamper()).not.toBe(fallback);
    expect(getBilledCostStamper()).not.toBeNull();

    setBilledCostStamper(null);

    expect(getBilledCostStamper()).toBeNull();
    expect(resolveBilledCostStamper()).toBe(fallback);
  });
});

describe("fail-open — a throwing stamper cannot break the caller", () => {
  it("a rejecting stamper degrades to NO stamp (absent billedCost) with exactly one warn", async () => {
    // Flag ON: previously the core formula took over. Now nothing does.
    mockIsEnabled.mockReturnValue(true);
    setBilledCostStamper(async () => {
      throw new Error("plugin exploded");
    });

    const out = await resolveBilledCostStamper()(new Prisma.Decimal("0.0075"));

    // The answer is discarded — no core formula can silently bill instead.
    expect(out).toEqual({});
    expect(out.billedCost).toBeUndefined();
    expect(prisma.saasMarkupConfig.findUnique).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledTimes(1);
    const message = String(mockWarn.mock.calls[0][0]);
    expect(message).toContain("plugin exploded");
    // T-quick-261026-ns6-02: never the cost amount, never a stack.
    expect(message).not.toContain("0.0075");
    expect(message).not.toContain("at ");
  });

  it("a SYNCHRONOUS throw is contained the same way", async () => {
    setBilledCostStamper(() => {
      throw new Error("sync boom");
    });

    await expect(resolveBilledCostStamper()(new Prisma.Decimal("1"))).resolves.toEqual({});
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(String(mockWarn.mock.calls[0][0])).toContain("sync boom");
  });
});
