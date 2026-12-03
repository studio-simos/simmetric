// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (COSTS-02/03, Plan 01 Task 1 / VALIDATION W0) — per-user pricing
 * battery: resolution chain (user row > provider/org row > N/A), per-user
 * cache keyed user:<userId>:<providerId>:<modelName>, invalidation helpers
 * (single-entry + whole-user sweep for copy), Decimal money math, and the
 * snapshot-immutability contract (historical rows never recalculated —
 * resolution is read-path only, this test pins the service never writes).
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    userModelPricing: { findUnique: jest.fn() },
    providerModel: { findUnique: jest.fn() },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import {
  getModelPricing,
  getModelPricingForUser,
  invalidatePricingCache,
  invalidatePricingCacheForUser,
  invalidatePricingCacheForUserAll,
  calculateCost,
} from "../services/modelPricingService";

const mockedFindUserPricing = prisma.userModelPricing.findUnique as jest.Mock;
const mockedFindProviderModel = prisma.providerModel.findUnique as jest.Mock;

const PROVIDER = "provider-1";
const MODEL = "gpt-x";
const USER_A = "user-aaa";
const USER_B = "user-bbb";

function dec(value: string) {
  return new Prisma.Decimal(value);
}

beforeEach(() => {
  jest.clearAllMocks();
  // Reset both cache tiers between tests (module-level Maps).
  invalidatePricingCache(PROVIDER, MODEL);
  invalidatePricingCacheForUserAll(USER_A);
  invalidatePricingCacheForUserAll(USER_B);
});

describe("getModelPricingForUser — resolution chain (D-13)", () => {
  test("user pricing row WINS over provider/org pricing", async () => {
    mockedFindProviderModel.mockResolvedValue({
      inputCostPerToken: dec("0.0000005"), // provider tier — must NOT be used
      outputCostPerToken: dec("0.0000015"),
      currency: "USD",
    });
    mockedFindUserPricing.mockResolvedValue({
      inputCostPerToken: dec("0.000001"),
      outputCostPerToken: dec("0.000003"),
      currency: "EUR",
    });

    const pricing = await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    expect(pricing).not.toBeNull();
    expect(pricing!.inputCostPerToken.toNumber()).toBe(0.000001);
    expect(pricing!.currency).toBe("EUR");
    // provider tier never consulted when a priced user row exists
    expect(mockedFindProviderModel).not.toHaveBeenCalled();
  });

  test("user WITHOUT rows falls back to provider/org pricing (D-13)", async () => {
    mockedFindUserPricing.mockResolvedValue(null);
    mockedFindProviderModel.mockResolvedValue({
      inputCostPerToken: dec("0.0000005"),
      outputCostPerToken: dec("0.0000015"),
      currency: "USD",
    });

    const pricing = await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    expect(pricing).not.toBeNull();
    expect(pricing!.inputCostPerToken.toNumber()).toBe(0.0000005);
    expect(pricing!.currency).toBe("USD");
  });

  test("user row that exists but is UNSET falls through to provider tier", async () => {
    mockedFindUserPricing.mockResolvedValue({
      inputCostPerToken: null,
      outputCostPerToken: null,
      currency: null,
    });
    mockedFindProviderModel.mockResolvedValue({
      inputCostPerToken: dec("0.0000005"),
      outputCostPerToken: dec("0.0000015"),
      currency: "USD",
    });

    const pricing = await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    expect(pricing!.inputCostPerToken.toNumber()).toBe(0.0000005);
  });

  test("N/A verdict: no user row, no provider pricing → null (cached)", async () => {
    mockedFindUserPricing.mockResolvedValue(null);
    mockedFindProviderModel.mockResolvedValue({
      inputCostPerToken: null,
      outputCostPerToken: null,
      currency: null,
    });

    expect(await getModelPricingForUser(USER_A, PROVIDER, MODEL)).toBeNull();
    // second call served from cache — provider query NOT re-issued
    await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    expect(mockedFindProviderModel).toHaveBeenCalledTimes(1);
  });

  test("missing userId degrades to the provider-level path (207-era callers)", async () => {
    mockedFindProviderModel.mockResolvedValue({
      inputCostPerToken: dec("0.0000005"),
      outputCostPerToken: dec("0.0000015"),
      currency: "USD",
    });
    const pricing = await getModelPricingForUser(undefined, PROVIDER, MODEL);
    expect(pricing!.currency).toBe("USD");
    expect(mockedFindUserPricing).not.toHaveBeenCalled();
  });

  test("absent coordinates return null without DB reads", async () => {
    expect(await getModelPricingForUser(USER_A, undefined, MODEL)).toBeNull();
    expect(await getModelPricingForUser(USER_A, PROVIDER, undefined)).toBeNull();
    expect(mockedFindUserPricing).not.toHaveBeenCalled();
  });
});

describe("per-user cache + invalidation (COSTS-03, D-12)", () => {
  test("user-level cache hit avoids a second DB read", async () => {
    mockedFindUserPricing.mockResolvedValue({
      inputCostPerToken: dec("0.000001"),
      outputCostPerToken: dec("0.000003"),
      currency: "EUR",
    });
    await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    expect(mockedFindUserPricing).toHaveBeenCalledTimes(1);
  });

  test("different users have INDEPENDENT cache entries (no cross-user bleed)", async () => {
    mockedFindUserPricing.mockImplementation((args) => {
      const where = args?.where?.userId_providerId_modelName ?? {};
      return Promise.resolve(
        where.userId === USER_A
          ? { inputCostPerToken: dec("0.000001"), outputCostPerToken: dec("0.000003"), currency: "EUR" }
          : null,
      );
    });
    mockedFindProviderModel.mockResolvedValue({
      inputCostPerToken: dec("0.0000005"),
      outputCostPerToken: dec("0.0000015"),
      currency: "USD",
    });

    const a = await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    const b = await getModelPricingForUser(USER_B, PROVIDER, MODEL);
    expect(a!.currency).toBe("EUR");
    expect(b!.currency).toBe("USD");
  });

  test("invalidatePricingCacheForUser clears exactly the one entry", async () => {
    mockedFindUserPricing.mockResolvedValue({
      inputCostPerToken: dec("0.000001"), outputCostPerToken: dec("0.000003"), currency: "EUR",
    });
    await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    invalidatePricingCacheForUser(USER_A, PROVIDER, MODEL);
    await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    expect(mockedFindUserPricing).toHaveBeenCalledTimes(2);
  });

  test("invalidatePricingCacheForUserAll sweeps the whole user (copy contract, D-11)", async () => {
    mockedFindUserPricing.mockResolvedValue({
      inputCostPerToken: dec("0.000001"), outputCostPerToken: dec("0.000003"), currency: "EUR",
    });
    await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    await getModelPricingForUser(USER_A, "provider-2", "other-model");
    invalidatePricingCacheForUserAll(USER_A);
    await getModelPricingForUser(USER_A, PROVIDER, MODEL);
    expect(mockedFindUserPricing).toHaveBeenCalledTimes(3); // 2 initial reads + re-read after sweep
  });
});

describe("Decimal money math (203 D1 — never float)", () => {
  test("calculateCost stays exact on tiny per-token rates", () => {
    const cost = calculateCost(
      { inputCostPerToken: dec("0.0000015"), outputCostPerToken: dec("0.0000025"), currency: "USD" },
      1_000_000,
      2_000_000,
    );
    expect(cost.promptCost.toNumber()).toBe(1.5);
    expect(cost.completionCost.toNumber()).toBe(5);
    expect(cost.totalCost.toNumber()).toBe(6.5);
    expect(cost.currency).toBe("USD");
  });
});

describe("provider-level path unchanged (fallback tier)", () => {
  test("getModelPricing still resolves the provider row directly", async () => {
    mockedFindProviderModel.mockResolvedValue({
      inputCostPerToken: dec("0.0000005"), outputCostPerToken: dec("0.0000015"), currency: "USD",
    });
    const pricing = await getModelPricing(PROVIDER, MODEL);
    expect(pricing!.currency).toBe("USD");
  });
});