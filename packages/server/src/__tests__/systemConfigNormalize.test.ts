// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 248 (CORE-02 / UNMASK-05, D-20) — the write seam normalizes
 * `DLP_UNMASK_RETENTION_DAYS` before persisting and echoes the STORED value.
 *
 * The failure this pins: a bulk PUT of `30` that stores `30` and echoes `30`
 * while the prune job applies 90. The panel would report a window that never
 * runs. Every case therefore asserts BOTH the persisted value (the write
 * helper's argument) and `updated[].value` (the response echo).
 *
 * Mock scaffolding follows `systemConfigRedis.test.ts`; handles live inside
 * the factories to avoid @swc/jest TDZ on hoisted imports.
 */

import "./helpers/setupEnv";

// ─── Mocks ───────────────────────────────────────────────────────────────────

jest.mock("../services/redisService", () => ({
  getRedis: jest.fn(() => null),
  isRedisAvailable: jest.fn(() => false),
}));

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    systemConfig: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
    },
  },
}));

jest.mock("../services/licenseService", () => ({
  getLicenseInfo: jest.fn(() => ({
    tier: "community",
    licensee: "Test",
    expiresAt: null,
    features: {},
    valid: true,
  })),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { updateSettings } from "../services/systemConfigService";

const mockFindMany = prisma.systemConfig.findMany as jest.Mock;
const mockFindFirst = prisma.systemConfig.findFirst as jest.Mock;
const mockCreate = prisma.systemConfig.create as jest.Mock;
const mockUpdate = prisma.systemConfig.update as jest.Mock;
const mockWarn = logger.warn as jest.Mock;

const KEY = "DLP_UNMASK_RETENTION_DAYS";

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env[KEY];
  delete process.env.LLM_PROVIDER;
  // No global rows exist → readOnlyKeys is empty, so the key is writable.
  mockFindMany.mockResolvedValue([]);
  mockFindFirst.mockResolvedValue(null);
  mockCreate.mockImplementation(async ({ data }: { data: { key: string; value: string } }) => data);
  mockUpdate.mockImplementation(async ({ data }: { data: { value: string } }) => data);
});

/** The value handed to the create arm for a given key, if any. */
function createdValue(key: string): string | undefined {
  const call = (mockCreate.mock.calls as Array<[{ data: { key: string; value: string } }]>).find(
    (c) => c[0]?.data?.key === key,
  );
  return call?.[0].data.value;
}

describe("DLP_UNMASK_RETENTION_DAYS — normalize before persisting", () => {
  it("submitted 30 is stored as 90 and echoed as 90", async () => {
    const result = await updateSettings([{ key: KEY, value: "30" }]);

    expect(createdValue(KEY)).toBe("90");
    expect(result.updated).toEqual([{ key: KEY, value: "90", readOnly: false, organizationId: null }]);
    expect(result.rejected).toEqual([]);
    expect(mockWarn).toHaveBeenCalledTimes(1);
  });

  it("submitted 0 is stored as 90 (no off switch)", async () => {
    const result = await updateSettings([{ key: KEY, value: "0" }]);

    expect(createdValue(KEY)).toBe("90");
    expect(result.updated[0]!.value).toBe("90");
    expect(result.rejected).toEqual([]);
  });

  it("submitted -5 is stored as 90", async () => {
    const result = await updateSettings([{ key: KEY, value: "-5" }]);

    expect(createdValue(KEY)).toBe("90");
    expect(result.updated[0]!.value).toBe("90");
  });

  it("submitted empty string preserves the sentinel so an ENV override stays reachable", async () => {
    const result = await updateSettings([{ key: KEY, value: "" }]);

    expect(createdValue(KEY)).toBe("");
    expect(result.updated[0]!.value).toBe("");
    expect(result.rejected).toEqual([]);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("submitted prose is stored as 365", async () => {
    const result = await updateSettings([{ key: KEY, value: "ninety days" }]);

    expect(createdValue(KEY)).toBe("365");
    expect(result.updated[0]!.value).toBe("365");
  });

  it("submitted 120 is stored and echoed as 120 (no warning)", async () => {
    const result = await updateSettings([{ key: KEY, value: "120" }]);

    expect(createdValue(KEY)).toBe("120");
    expect(result.updated[0]!.value).toBe("120");
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("an existing row is updated with the normalized value, not the submitted one", async () => {
    mockFindFirst.mockResolvedValue({ id: "row-dlp", key: KEY, value: "365" });

    const result = await updateSettings([{ key: KEY, value: "89" }]);

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "row-dlp" },
      data: { value: "90" },
    });
    expect(result.updated[0]!.value).toBe("90");
  });

  it("an unrelated key is persisted byte-identical (no normalization)", async () => {
    const result = await updateSettings([{ key: "LLM_PROVIDER", value: "30" }]);

    expect(createdValue("LLM_PROVIDER")).toBe("30");
    expect(result.updated).toEqual([
      { key: "LLM_PROVIDER", value: "30", readOnly: false, organizationId: null },
    ]);
    expect(mockWarn).not.toHaveBeenCalled();
  });

  it("the key is accepted by the bulk route (not rejected)", async () => {
    const result = await updateSettings([{ key: KEY, value: "200" }]);

    expect(result.rejected).not.toContain(KEY);
    expect(result.updated.map((s) => s.key)).toContain(KEY);
  });

  it("a mixed batch normalizes this key and leaves the others untouched", async () => {
    const result = await updateSettings([
      { key: KEY, value: "30" },
      { key: "LLM_PROVIDER", value: "openai" },
    ]);

    expect(result.rejected).toEqual([]);
    expect(result.updated).toEqual([
      { key: KEY, value: "90", readOnly: false, organizationId: null },
      { key: "LLM_PROVIDER", value: "openai", readOnly: false, organizationId: null },
    ]);
  });
});

describe("AppliedSettingsEntry — the scope actually written (S-251-06, T-252-33)", () => {
  const ORG_A = "11111111-1111-4111-8111-111111111111";

  it("reports null for a global write and the org id for an org-scoped write", async () => {
    const result = await updateSettings([
      { key: "LLM_PROVIDER", value: "openai" },
      { key: "OCR_DEFAULT_MODE", value: "text", organizationId: ORG_A },
    ]);

    expect(result.rejected).toEqual([]);
    expect(result.updated).toEqual([
      { key: "LLM_PROVIDER", value: "openai", readOnly: false, organizationId: null },
      { key: "OCR_DEFAULT_MODE", value: "text", readOnly: false, organizationId: ORG_A },
    ]);
    // The org-scoped item is routed to a tenant row, never the global one.
    const orgCreate = (mockCreate.mock.calls as Array<[{ data: { key: string; organizationId?: string | null } }]>).find(
      (c) => c[0]?.data?.key === "OCR_DEFAULT_MODE",
    );
    expect(orgCreate?.[0].data.organizationId).toBe(ORG_A);
  });
});
