// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 26 (F-01b, plan 26-02, ENFORCE-02/03) — the leaf settings reader that
 * feeds the seam: both raw cost-resolution strings, the "" sentinel for an
 * absent value, and the additive `ttlMs` widening on the shared contract.
 */

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(),
}));

jest.mock("../utils/logger", () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

import type { BillingProvider } from "@simmetric-chat/shared";
import { getSetting } from "../services/systemConfigService";
import { logger } from "../utils/logger";
import { readCostResolutionInput } from "../services/costResolutionInput";

const mockedGetSetting = getSetting as unknown as jest.Mock;
const warn = logger.warn as unknown as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
});

describe("readCostResolutionInput — the raw settings the seam hands the provider", () => {
  it("resolves both configured raw values", async () => {
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "QUOTA_COST_TIERS"
        ? { key, value: '{"pro":{"limitEur":20}}', readOnly: false }
        : { key, value: "12.50", readOnly: false },
    );

    await expect(readCostResolutionInput()).resolves.toEqual({
      tiersRaw: '{"pro":{"limitEur":20}}',
      presetRaw: "12.50",
    });
    expect(mockedGetSetting).toHaveBeenCalledWith("QUOTA_COST_TIERS");
    expect(mockedGetSetting).toHaveBeenCalledWith("QUOTA_COST_EUR_DEFAULT");
  });

  it("coerces a null and an undefined setting value to the empty string", async () => {
    mockedGetSetting.mockImplementation(async (key: string) =>
      key === "QUOTA_COST_TIERS"
        ? { key, value: null, readOnly: false }
        : { key, value: undefined, readOnly: false },
    );

    await expect(readCostResolutionInput()).resolves.toEqual({
      tiersRaw: "",
      presetRaw: "",
    });
  });

  it("accepts an additive ttlMs on reserveCostQuota's third argument", () => {
    type ReserveInput = Parameters<NonNullable<BillingProvider["reserveCostQuota"]>>[2];
    const input: ReserveInput = { tiersRaw: "", presetRaw: "", ttlMs: 5_400_000 };
    expect(input?.ttlMs).toBe(5_400_000);
  });

  it("fails open with the empty-string sentinels when one settings read rejects", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => {
      if (key === "QUOTA_COST_TIERS") throw new Error("redis://internal-host:6379");
      return { key, value: "12.50", readOnly: false };
    });

    await expect(readCostResolutionInput()).resolves.toEqual({
      tiersRaw: "",
      presetRaw: "",
    });
  });

  it("emits exactly one boundary warn naming the stable code", async () => {
    mockedGetSetting.mockRejectedValue(new Error("settings store unavailable"));

    await expect(readCostResolutionInput()).resolves.toEqual({
      tiersRaw: "",
      presetRaw: "",
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("cost_resolution_settings_failed");
  });

  it("never logs a setting value or the raw error message", async () => {
    mockedGetSetting.mockImplementation(async (key: string) => {
      if (key === "QUOTA_COST_TIERS") throw new Error("redis://user:pass@internal-host/0");
      return { key, value: "12.50", readOnly: false };
    });

    await readCostResolutionInput();
    const text = String(warn.mock.calls[0]?.[0] ?? "");
    expect(text).not.toContain("internal-host");
    expect(text).not.toContain("user:pass");
    expect(text).not.toContain("12.50");
    expect(text).toContain("class=Error");
  });
});
