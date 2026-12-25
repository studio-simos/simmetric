// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 282 (CFG-03, D-04/D-10) — pins the 12 promoted runtime keys end to
 * end:
 *   - configKeySchema accepts every key and CONFIG_DEFAULTS seeds "" (the
 *     load-bearing empty sentinel that keeps the process.env tier reachable);
 *   - getSetting resolves DB > ENV > empty default;
 *   - the shared resolvers and runtimeSettingsService getters map the empty
 *     sentinel and malformed stored values to the documented defaults;
 *   - "" is accepted as a reset, valid values are stored, invalid bulk values
 *     are rejected;
 *   - every organizationId-scoped write for a promoted key is rejected with
 *     no row written and a key-name-only warning;
 *   - ALWAYS_READONLY still contains exactly the six shared keys.
 *
 * Mock scaffolding follows systemConfig.precedence.test.ts (fresh module +
 * prisma/redis mocks).
 */

import "./helpers/setupEnv";

import {
  CONFIG_DEFAULTS,
  ENV_ALWAYS_READONLY_KEYS,
  RUNTIME_SETTING_KEYS,
  configKeySchema,
  resolveAllowWebSearch,
  resolveChatMaxConcurrentPerUser,
  resolveCollectorIngestTimeoutMs,
  resolveConnectorPollIntervalMs,
  resolveLlmTimeout,
  resolveOcrNumCtx,
  resolveOcrNumPredict,
  resolveOcrTimeout,
  resolveOpenrouterBaseUrl,
  resolveOpenrouterModel,
  resolvePrivacyLedgerRetentionDays,
  resolveWikiEmbedTimeoutMs,
  type RuntimeSettingKey,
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

// ─── Fixtures ────────────────────────────────────────────────────────────────

const DB_VALUES: Record<RuntimeSettingKey, string> = {
  LLM_TIMEOUT: "7000",
  CHAT_MAX_CONCURRENT_PER_USER: "3",
  OCR_TIMEOUT: "120000",
  OCR_NUM_PREDICT: "1024",
  OCR_NUM_CTX: "2048",
  PRIVACY_LEDGER_RETENTION_DAYS: "14",
  COLLECTOR_INGEST_TIMEOUT_MS: "2500",
  WIKI_EMBED_TIMEOUT_MS: "60000",
  CONNECTOR_POLL_INTERVAL_MS: "5000",
  ALLOW_WEB_SEARCH: "true",
  OPENROUTER_BASE_URL: "https://db.example/api",
  OPENROUTER_MODEL: "db/model",
};

const ENV_VALUES: Record<RuntimeSettingKey, string> = {
  LLM_TIMEOUT: "9000",
  CHAT_MAX_CONCURRENT_PER_USER: "7",
  OCR_TIMEOUT: "180000",
  OCR_NUM_PREDICT: "2048",
  OCR_NUM_CTX: "4096",
  PRIVACY_LEDGER_RETENTION_DAYS: "21",
  COLLECTOR_INGEST_TIMEOUT_MS: "3500",
  WIKI_EMBED_TIMEOUT_MS: "90000",
  CONNECTOR_POLL_INTERVAL_MS: "7000",
  ALLOW_WEB_SEARCH: "false",
  OPENROUTER_BASE_URL: "https://env.example/api",
  OPENROUTER_MODEL: "env/model",
};

/** Invalid non-empty samples (OPENROUTER_MODEL accepts any string). */
const INVALID_SAMPLES: Partial<Record<RuntimeSettingKey, string>> = {
  LLM_TIMEOUT: "-5",
  CHAT_MAX_CONCURRENT_PER_USER: "0",
  OCR_TIMEOUT: "-1",
  OCR_NUM_PREDICT: "10",
  OCR_NUM_CTX: "-1",
  PRIVACY_LEDGER_RETENTION_DAYS: "-1",
  COLLECTOR_INGEST_TIMEOUT_MS: "-1",
  WIKI_EMBED_TIMEOUT_MS: "-1",
  CONNECTOR_POLL_INTERVAL_MS: "50",
  ALLOW_WEB_SEARCH: "maybe",
  OPENROUTER_BASE_URL: "not a url",
};

/** Values above each numeric key's upper bound (WR-03). */
const OVERFLOW_SAMPLES: Partial<Record<RuntimeSettingKey, string>> = {
  LLM_TIMEOUT: "2147483648",
  CHAT_MAX_CONCURRENT_PER_USER: "1001",
  OCR_TIMEOUT: "2147483648",
  OCR_NUM_PREDICT: "1048577",
  OCR_NUM_CTX: "1048577",
  PRIVACY_LEDGER_RETENTION_DAYS: "36501",
  COLLECTOR_INGEST_TIMEOUT_MS: "2147483648",
  WIKI_EMBED_TIMEOUT_MS: "2147483648",
  CONNECTOR_POLL_INTERVAL_MS: "3600001",
};

const EXPECTED_DEFAULTS: Record<
  RuntimeSettingKey,
  number | boolean | string | undefined
> = {
  LLM_TIMEOUT: 0,
  CHAT_MAX_CONCURRENT_PER_USER: 5,
  OCR_TIMEOUT: 600000,
  OCR_NUM_PREDICT: 8192,
  OCR_NUM_CTX: 0,
  PRIVACY_LEDGER_RETENTION_DAYS: 30,
  COLLECTOR_INGEST_TIMEOUT_MS: undefined,
  WIKI_EMBED_TIMEOUT_MS: 1800000,
  CONNECTOR_POLL_INTERVAL_MS: 3000,
  ALLOW_WEB_SEARCH: false,
  OPENROUTER_BASE_URL: "https://openrouter.ai/api",
  OPENROUTER_MODEL: "",
};

const RESOLVED_DB_VALUES: Record<
  RuntimeSettingKey,
  number | boolean | string | undefined
> = {
  LLM_TIMEOUT: 7000,
  CHAT_MAX_CONCURRENT_PER_USER: 3,
  OCR_TIMEOUT: 120000,
  OCR_NUM_PREDICT: 1024,
  OCR_NUM_CTX: 2048,
  PRIVACY_LEDGER_RETENTION_DAYS: 14,
  COLLECTOR_INGEST_TIMEOUT_MS: 2500,
  WIKI_EMBED_TIMEOUT_MS: 60000,
  CONNECTOR_POLL_INTERVAL_MS: 5000,
  ALLOW_WEB_SEARCH: true,
  OPENROUTER_BASE_URL: "https://db.example/api",
  OPENROUTER_MODEL: "db/model",
};

const GETTER_BY_KEY: Record<RuntimeSettingKey, string> = {
  LLM_TIMEOUT: "getLlmTimeout",
  CHAT_MAX_CONCURRENT_PER_USER: "getChatMaxConcurrentPerUser",
  OCR_TIMEOUT: "getOcrTimeout",
  OCR_NUM_PREDICT: "getOcrNumPredict",
  OCR_NUM_CTX: "getOcrNumCtx",
  PRIVACY_LEDGER_RETENTION_DAYS: "getPrivacyLedgerRetentionDays",
  COLLECTOR_INGEST_TIMEOUT_MS: "getCollectorIngestTimeoutMs",
  WIKI_EMBED_TIMEOUT_MS: "getWikiEmbedTimeoutMs",
  CONNECTOR_POLL_INTERVAL_MS: "getConnectorPollIntervalMs",
  ALLOW_WEB_SEARCH: "getAllowWebSearch",
  OPENROUTER_BASE_URL: "getOpenrouterBaseUrl",
  OPENROUTER_MODEL: "getOpenrouterModel",
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

function freshServices() {
  jest.resetModules();
  const systemConfig = require("../services/systemConfigService");
  const runtimeSettings = require("../services/runtimeSettingsService");
  const loggerMod = require("../utils/logger");
  return { systemConfig, runtimeSettings, logger: loggerMod.logger };
}

/** The value handed to the create arm for a given key, if any. */
function createdValue(key: string): string | undefined {
  const call = (
    scMockCreate.mock.calls as Array<[{ data: { key: string; value: string } }]>
  ).find((c) => c[0]?.data?.key === key);
  return call?.[0].data.value;
}

// ─── ENV hygiene ─────────────────────────────────────────────────────────────

const ORIGINAL_RUNTIME_ENV: Record<string, string | undefined> = {};
for (const key of RUNTIME_SETTING_KEYS) {
  ORIGINAL_RUNTIME_ENV[key] = process.env[key];
}

afterEach(() => {
  for (const key of RUNTIME_SETTING_KEYS) {
    if (ORIGINAL_RUNTIME_ENV[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = ORIGINAL_RUNTIME_ENV[key];
    }
  }
});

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
  for (const key of RUNTIME_SETTING_KEYS) {
    delete process.env[key];
  }
});

// ─── Key contract ────────────────────────────────────────────────────────────

describe("runtimeSettingsPrecedence — key contract (D-04)", () => {
  it.each([...RUNTIME_SETTING_KEYS])(
    "%s is accepted by configKeySchema and seeded with the empty sentinel",
    (key) => {
      expect(configKeySchema.safeParse(key).success).toBe(true);
      expect(CONFIG_DEFAULTS[key]).toBe("");
    },
  );
});

// ─── getSetting precedence matrix ────────────────────────────────────────────

describe.each([...RUNTIME_SETTING_KEYS])(
  "getSetting precedence — %s",
  (key) => {
    it("returns the DB value when a global row exists even when ENV has a value", async () => {
      process.env[key] = ENV_VALUES[key];
      scMockFindFirst.mockResolvedValue({ key, value: DB_VALUES[key] });

      const { systemConfig } = freshServices();
      const entry = await systemConfig.getSetting(key);

      expect(entry.value).toBe(DB_VALUES[key]);
    });

    it("returns the ENV value when the DB row is absent", async () => {
      process.env[key] = ENV_VALUES[key];
      scMockFindFirst.mockResolvedValue(null);

      const { systemConfig } = freshServices();
      const entry = await systemConfig.getSetting(key);

      expect(entry.value).toBe(ENV_VALUES[key]);
    });

    it("returns the ENV value when the DB row is the empty sentinel", async () => {
      process.env[key] = ENV_VALUES[key];
      scMockFindFirst.mockResolvedValue({ key, value: "" });

      const { systemConfig } = freshServices();
      const entry = await systemConfig.getSetting(key);

      expect(entry.value).toBe(ENV_VALUES[key]);
    });

    it("returns the empty string when neither DB nor ENV is set", async () => {
      scMockFindFirst.mockResolvedValue(null);

      const { systemConfig } = freshServices();
      const entry = await systemConfig.getSetting(key);

      expect(entry.value).toBe("");
    });
  },
);

// ─── Resolvers and runtimeSettingsService defaults ──────────────────────────

describe("runtimeSettingsPrecedence — resolver defaults and fallbacks", () => {
  it("resolver functions map the empty sentinel and malformed values to documented defaults", () => {
    expect(resolveLlmTimeout("")).toBe(0);
    expect(resolveLlmTimeout("abc")).toBe(0);
    expect(resolveChatMaxConcurrentPerUser("")).toBe(5);
    expect(resolveChatMaxConcurrentPerUser("0")).toBe(5);
    expect(resolveOcrTimeout("")).toBe(600000);
    expect(resolveOcrTimeout("abc")).toBe(600000);
    expect(resolveOcrNumPredict("")).toBe(8192);
    expect(resolveOcrNumPredict("10")).toBe(8192);
    expect(resolveOcrNumCtx("")).toBe(0);
    expect(resolveOcrNumCtx("-1")).toBe(0);
    expect(resolvePrivacyLedgerRetentionDays("")).toBe(30);
    expect(resolvePrivacyLedgerRetentionDays("abc")).toBe(30);
    expect(resolveCollectorIngestTimeoutMs("")).toBeUndefined();
    expect(resolveCollectorIngestTimeoutMs("abc")).toBeUndefined();
    expect(resolveWikiEmbedTimeoutMs("")).toBe(1800000);
    expect(resolveWikiEmbedTimeoutMs("abc")).toBe(1800000);
    expect(resolveConnectorPollIntervalMs("")).toBe(3000);
    expect(resolveConnectorPollIntervalMs("50")).toBe(3000);
    expect(resolveAllowWebSearch("")).toBe(false);
    // Documented envBoolean truth table: only the falsey set is false.
    expect(resolveAllowWebSearch("garbage")).toBe(true);
    expect(resolveOpenrouterBaseUrl("")).toBe("https://openrouter.ai/api");
    expect(resolveOpenrouterBaseUrl("not a url")).toBe(
      "https://openrouter.ai/api",
    );
    expect(resolveOpenrouterModel("")).toBe("");
  });

  it.each([...RUNTIME_SETTING_KEYS])(
    "getter %s returns the documented default when no value is configured",
    async (key) => {
      const { runtimeSettings } = freshServices();
      const getter = runtimeSettings[GETTER_BY_KEY[key]];
      expect(typeof getter).toBe("function");

      await expect(getter()).resolves.toEqual(EXPECTED_DEFAULTS[key]);
    },
  );

  it.each([...RUNTIME_SETTING_KEYS])(
    "getter %s resolves a valid DB value through the shared resolver",
    async (key) => {
      scMockFindFirst.mockResolvedValue({ key, value: DB_VALUES[key] });
      const { runtimeSettings } = freshServices();
      const getter = runtimeSettings[GETTER_BY_KEY[key]];

      await expect(getter()).resolves.toEqual(RESOLVED_DB_VALUES[key]);
    },
  );

  it.each(
    Object.keys(INVALID_SAMPLES) as RuntimeSettingKey[],
  )(
    "getter %s logs key-name-only warning and returns the default on an invalid stored value",
    async (key) => {
      const invalid = INVALID_SAMPLES[key]!;
      scMockFindFirst.mockResolvedValue({ key, value: invalid });
      const { runtimeSettings, logger } = freshServices();
      const getter = runtimeSettings[GETTER_BY_KEY[key]];

      await expect(getter()).resolves.toEqual(EXPECTED_DEFAULTS[key]);
      expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { key });
      // The logged object carries the key name only, never the value.
      expect(logger.warn.mock.calls[0]?.[1]).toEqual({ key });
    },
  );

  it.each(
    Object.keys(OVERFLOW_SAMPLES) as RuntimeSettingKey[],
  )(
    "getter %s treats an out-of-range stored value as invalid and returns the default (WR-03)",
    async (key) => {
      scMockFindFirst.mockResolvedValue({ key, value: OVERFLOW_SAMPLES[key]! });
      const { runtimeSettings, logger } = freshServices();
      const getter = runtimeSettings[GETTER_BY_KEY[key]];

      await expect(getter()).resolves.toEqual(EXPECTED_DEFAULTS[key]);
      expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { key });
    },
  );
});

// ─── Write seam: reset, valid, invalid, org-scoped ─────────────────────────

describe("runtimeSettingsPrecedence — write seam (D-04 / T-282-12)", () => {
  it.each([...RUNTIME_SETTING_KEYS])(
    "%s accepts the empty sentinel as a reset",
    async (key) => {
      const { systemConfig } = freshServices();
      const result = await systemConfig.updateSettings([{ key, value: "" }]);

      expect(result.rejected).not.toContain(key);
      expect(result.updated).toEqual([
        { key, value: "", readOnly: false, organizationId: null },
      ]);
      expect(createdValue(key)).toBe("");
    },
  );

  it.each([...RUNTIME_SETTING_KEYS])(
    "%s stores a valid non-empty value through the bulk seam",
    async (key) => {
      const { systemConfig } = freshServices();
      const result = await systemConfig.updateSettings([
        { key, value: DB_VALUES[key] },
      ]);

      expect(result.rejected).not.toContain(key);
      expect(result.updated).toEqual([
        {
          key,
          value: DB_VALUES[key],
          readOnly: false,
          organizationId: null,
        },
      ]);
      expect(createdValue(key)).toBe(DB_VALUES[key]);
    },
  );

  it.each(
    Object.keys(INVALID_SAMPLES) as RuntimeSettingKey[],
  )("%s rejects an invalid non-empty bulk value without writing a row", async (key) => {
    const { systemConfig } = freshServices();
    const result = await systemConfig.updateSettings([
      { key, value: INVALID_SAMPLES[key]! },
    ]);

    expect(result.rejected).toContain(key);
    expect(result.updated).toEqual([]);
    expect(createdValue(key)).toBeUndefined();
    expect(scMockUpdate).not.toHaveBeenCalled();
  });

  it.each(
    Object.keys(OVERFLOW_SAMPLES) as RuntimeSettingKey[],
  )("%s rejects a value above its upper bound without writing a row (WR-03)", async (key) => {
    const { systemConfig } = freshServices();
    const result = await systemConfig.updateSettings([
      { key, value: OVERFLOW_SAMPLES[key]! },
    ]);

    expect(result.rejected).toContain(key);
    expect(result.updated).toEqual([]);
    expect(createdValue(key)).toBeUndefined();
    expect(scMockUpdate).not.toHaveBeenCalled();
  });

  it.each([...RUNTIME_SETTING_KEYS])(
    "%s rejects an organizationId-scoped write and persists no row",
    async (key) => {
      const { systemConfig, logger } = freshServices();
      const result = await systemConfig.updateSettings([
        { key, value: "1", organizationId: "org-a" },
      ]);

      expect(result.rejected).toContain(key);
      expect(result.updated).toEqual([]);
      expect(scMockCreate).not.toHaveBeenCalled();
      expect(scMockUpdate).not.toHaveBeenCalled();
      expect(scMockUpsert).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(expect.any(String), { key });
      expect(logger.warn.mock.calls[0]?.[1]).toEqual({ key });
    },
  );
});

// ─── ALWAYS_READONLY stays the shared six keys ──────────────────────────────

describe("runtimeSettingsPrecedence — ALWAYS_READONLY", () => {
  it("reports exactly the six shared always-readonly keys as readOnly", async () => {
    const { systemConfig } = freshServices();
    const settings = await systemConfig.getAllSettings();
    const readOnlyKeys = settings
      .filter((s: { readOnly: boolean }) => s.readOnly)
      .map((s: { key: string }) => s.key)
      .sort();

    expect(readOnlyKeys).toEqual([...ENV_ALWAYS_READONLY_KEYS].sort());
    expect(readOnlyKeys.length).toBe(6);

    const entry = await systemConfig.getSetting("JWT_SECRET");
    expect(entry.readOnly).toBe(true);
  });
});
