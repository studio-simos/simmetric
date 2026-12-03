// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 248 (CORE-02 / UNMASK-01, D-18/D-20) — `DLP_UNMASK_RETENTION_DAYS`
 * contract: the shared key, the empty-string sentinel, the exported
 * default/floor, and the DB > ENV > default cascade `getSetting` already
 * implements.
 *
 * The sentinel is the load-bearing fact: `getSetting`'s global path evaluates
 * `dbValue || (hasEnvOverride ? envValue! : "")` over
 * `getDbValue(key) = entry?.value ?? CONFIG_DEFAULTS[key] ?? ""`. A non-empty
 * default would shadow every env override, which would make the air-gap
 * configuration path unreachable. `""` maps to the effective 365-day default
 * inside `resolveUnmaskRetentionDays` (plan 05) and the settings panel (plan 06).
 *
 * Mock scaffolding follows `systemConfig.precedence.test.ts`.
 */

// setupEnv loads .env.test FIRST so getEnv()-touching modules do not exit(1).
import "./helpers/setupEnv";

import fs from "fs";
import path from "path";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const drMockGetRedis = jest.fn();

jest.mock("../services/redisService", () => ({
  getRedis: drMockGetRedis,
  isRedisAvailable: jest.fn(() => drMockGetRedis() !== null),
}));

const drMockFindUnique = jest.fn();
const drMockFindFirst = jest.fn();

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    systemConfig: {
      findUnique: drMockFindUnique,
      findFirst: drMockFindFirst,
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
  },
}));

// ─── Helpers ─────────────────────────────────────────────────────────────────

const KEY = "DLP_UNMASK_RETENTION_DAYS";
const ORIGINAL_ENV = process.env[KEY];

function freshSystemConfig() {
  jest.resetModules();
  return require("../services/systemConfigService") as {
    getSetting: (key: string) => Promise<{ key: string; value: string; readOnly: boolean }>;
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.resetModules();
  drMockGetRedis.mockReturnValue(null);
  drMockFindUnique.mockResolvedValue(null);
  drMockFindFirst.mockResolvedValue(null);
  delete process.env[KEY];
});

afterAll(() => {
  if (ORIGINAL_ENV === undefined) {
    delete process.env[KEY];
  } else {
    process.env[KEY] = ORIGINAL_ENV;
  }
});

// ─── Shared contract ─────────────────────────────────────────────────────────

describe("DLP_UNMASK_RETENTION_DAYS — shared contract", () => {
  it("is a member of configKeySchema", () => {
    const { configKeySchema } = require("@simmetric-chat/shared");
    expect(configKeySchema.safeParse(KEY).success).toBe(true);
  });

  it("CONFIG_DEFAULTS seeds the empty-string sentinel (the chat_message_retention_days precedent)", () => {
    const { CONFIG_DEFAULTS } = require("@simmetric-chat/shared");
    expect(CONFIG_DEFAULTS[KEY]).toBe("");
  });

  it("exports the 365-day default and the 90-day floor through the shared barrel", () => {
    const shared = require("@simmetric-chat/shared");
    expect(shared.DLP_UNMASK_RETENTION_DEFAULT_DAYS).toBe(365);
    expect(shared.DLP_UNMASK_RETENTION_MIN_DAYS).toBe(90);
  });

  it("is NOT an env-schema key and is absent from .env.example (the uppercase ENV tier rides getSetting)", () => {
    const repoRoot = path.resolve(__dirname, "../../../..");
    const files = [
      path.join(repoRoot, ".env.example"),
      path.join(repoRoot, "packages/shared/src/schemas/env.schema.ts"),
      path.join(repoRoot, "packages/server/src/config/env.ts"),
    ];
    for (const file of files) {
      expect(fs.readFileSync(file, "utf8")).not.toContain(KEY);
    }
  });
});

// ─── getSetting cascade (DB > ENV > default) ─────────────────────────────────

describe("getSetting — DLP_UNMASK_RETENTION_DAYS resolution", () => {
  it("no DB row + no env → \"\" (the resolver maps it to 365)", async () => {
    const { getSetting } = freshSystemConfig();
    const entry = await getSetting(KEY);

    expect(entry.key).toBe(KEY);
    expect(entry.value).toBe("");
    expect(entry.readOnly).toBe(false);
  });

  it("no DB row + env \"120\" → \"120\"", async () => {
    process.env[KEY] = "120";
    const { getSetting } = freshSystemConfig();
    const entry = await getSetting(KEY);

    expect(entry.value).toBe("120");
  });

  it("stored global row \"200\" + env \"120\" → \"200\" (the DB wins)", async () => {
    process.env[KEY] = "120";
    drMockFindFirst.mockResolvedValue({ key: KEY, value: "200" });
    const { getSetting } = freshSystemConfig();
    const entry = await getSetting(KEY);

    expect(entry.value).toBe("200");
  });

  it("seeded empty global row + env \"120\" → \"120\" (the sentinel lets the ENV tier through)", async () => {
    process.env[KEY] = "120";
    drMockFindFirst.mockResolvedValue({ key: KEY, value: "" });
    const { getSetting } = freshSystemConfig();
    const entry = await getSetting(KEY);

    expect(entry.value).toBe("120");
  });
});
