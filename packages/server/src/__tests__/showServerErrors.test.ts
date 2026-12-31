// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 290 (DIAG-01, D-01/D-02) — pins the SHOW_SERVER_ERRORS contract end to
 * end on the shared/server layers:
 *   - resolveShowServerErrors is the single boolean truth table (false only for
 *     "false", "0", "no", "off", "" after trim+lowercase; absent/null false;
 *     every other value true);
 *   - CONFIG_DEFAULTS seeds "false", configKeySchema accepts the key and the
 *     non-admin read whitelist excludes it;
 *   - isShowServerErrorsEnabled reads getSetting per request and delegates to
 *     the shared truth table;
 *   - updateSettings rejects the key (defence in depth) without writing a row.
 *
 * Mock scaffolding follows runtimeSettingsPrecedence.test.ts (fresh module +
 * prisma/redis mocks).
 */

import "./helpers/setupEnv";

import {
  CONFIG_DEFAULTS,
  NON_ADMIN_SETTINGS_READ_KEYS,
  configKeySchema,
  resolveShowServerErrors,
} from "@simmetric-chat/shared";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const scMockRedis = {
  on: jest.fn(),
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue("OK"),
  setex: jest.fn().mockResolvedValue("OK"),
  del: jest.fn().mockResolvedValue(1),
  eval: jest.fn().mockResolvedValue(1),
  ping: jest.fn().mockResolvedValue("PONG"),
  disconnect: jest.fn(),
  sadd: jest.fn().mockResolvedValue(1),
};

const scMockGetRedis = jest.fn();

jest.mock("../services/redisService", () => ({
  getRedis: scMockGetRedis,
  isRedisAvailable: jest.fn(() => scMockGetRedis() !== null),
}));

const scMockFindUnique = jest.fn();
const scMockFindFirst = jest.fn();
const scMockFindMany = jest.fn();
const scMockUpsert = jest.fn();
const scMockCreate = jest.fn();
const scMockUpdate = jest.fn();

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    systemConfig: {
      findUnique: scMockFindUnique,
      findFirst: scMockFindFirst,
      findMany: scMockFindMany,
      upsert: scMockUpsert,
      create: scMockCreate,
      update: scMockUpdate,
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

// ─── Helpers ─────────────────────────────────────────────────────────────────

function freshServices() {
  jest.resetModules();
  const systemConfig = require("../services/systemConfigService");
  return { systemConfig };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.resetModules();
  scMockRedis.get.mockResolvedValue(null);
  scMockGetRedis.mockReturnValue(scMockRedis);
  scMockFindUnique.mockResolvedValue(null);
  scMockFindFirst.mockResolvedValue(null);
  scMockFindMany.mockResolvedValue([]);
  scMockUpsert.mockResolvedValue({});
  scMockCreate.mockImplementation(
    async ({ data }: { data: { key: string; value: string } }) => data,
  );
  scMockUpdate.mockImplementation(
    async ({ data }: { data: { value: string } }) => data,
  );
  delete process.env.SHOW_SERVER_ERRORS;
});

// ─── Truth table ─────────────────────────────────────────────────────────────

describe("resolveShowServerErrors — truth table (D-02)", () => {
  it.each([
    ["false", false],
    ["FALSE", false],
    [" 0 ", false],
    ["no", false],
    ["OFF", false],
    ["", false],
    [null, false],
    [undefined, false],
    ["true", true],
    ["1", true],
    ["yes", true],
    ["on", true],
    ["true ", true],
    ["anything-else", true],
  ] as const)(
    "resolveShowServerErrors(%j) === %s",
    (raw, expected) => {
      expect(resolveShowServerErrors(raw)).toBe(expected);
    },
  );
});

// ─── Shared contract ─────────────────────────────────────────────────────────

describe("SHOW_SERVER_ERRORS — shared key contract (D-01)", () => {
  it("CONFIG_DEFAULTS seeds the non-empty \"false\" default", () => {
    expect(CONFIG_DEFAULTS.SHOW_SERVER_ERRORS).toBe("false");
  });

  it("configKeySchema accepts SHOW_SERVER_ERRORS", () => {
    expect(configKeySchema.safeParse("SHOW_SERVER_ERRORS").success).toBe(true);
  });

  it("NON_ADMIN_SETTINGS_READ_KEYS excludes SHOW_SERVER_ERRORS", () => {
    expect(NON_ADMIN_SETTINGS_READ_KEYS as readonly string[]).not.toContain(
      "SHOW_SERVER_ERRORS",
    );
  });
});

// ─── Per-request resolver ────────────────────────────────────────────────────

describe("isShowServerErrorsEnabled — per-request resolver (D-02)", () => {
  it.each([
    ["true", true],
    ["1", true],
    ["yes", true],
    ["off", false],
    [" 0 ", false],
    ["false", false],
  ] as const)(
    "resolves a stored row value %j through the shared truth table → %s",
    async (stored, expected) => {
      scMockFindFirst.mockResolvedValue({
        key: "SHOW_SERVER_ERRORS",
        value: stored,
      });
      const { systemConfig } = freshServices();

      await expect(systemConfig.isShowServerErrorsEnabled()).resolves.toBe(
        expected,
      );
    },
  );

  it("yields false when no stored row exists (seeded default \"false\")", async () => {
    scMockFindFirst.mockResolvedValue(null);
    const { systemConfig } = freshServices();

    await expect(systemConfig.isShowServerErrorsEnabled()).resolves.toBe(false);
  });

  it("reads the setting per request (a change on the next read is observed)", async () => {
    const { systemConfig } = freshServices();
    scMockFindFirst.mockResolvedValue({
      key: "SHOW_SERVER_ERRORS",
      value: "false",
    });
    await expect(systemConfig.isShowServerErrorsEnabled()).resolves.toBe(false);

    scMockFindFirst.mockResolvedValue({
      key: "SHOW_SERVER_ERRORS",
      value: "true",
    });
    await expect(systemConfig.isShowServerErrorsEnabled()).resolves.toBe(true);
  });
});

// ─── Service rejection (defence in depth) ────────────────────────────────────

describe("updateSettings — SHOW_SERVER_ERRORS rejection (D-01)", () => {
  it("rejects the key and never writes a row", async () => {
    const { systemConfig } = freshServices();
    const result = await systemConfig.updateSettings([
      { key: "SHOW_SERVER_ERRORS", value: "true" },
    ]);

    expect(result.rejected).toContain("SHOW_SERVER_ERRORS");
    expect(result.updated).toHaveLength(0);
    expect(scMockUpsert).not.toHaveBeenCalled();
    expect(scMockCreate).not.toHaveBeenCalled();
    expect(scMockUpdate).not.toHaveBeenCalled();
  });
});
