// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Unit tests for services/widgetConfigCache.ts (20261014-wrl, al-volo fix):
// - cache layers (Redis + node-local memory) — write/peek/forget;
// - resolveConfigForLimiter: Redis → memory → fresh upstream fetch on cache
//   miss, 30s negative cache on upstream failure, null as last resort;
// - clearRateLimitCounters: SCAN rl:widget:{id}:* + DEL (counter unpinning);
// - bustWidgetConfig: config key + negative marker + memory + counters.
//
// Mock strategy (mirrors rateLimit.redis.test.ts): ioredis mocked with a
// shared mutable instance; env/logger/widgetApi mocked. A per-key store backs
// get/setex so negative-marker and repopulation semantics are deterministic.

import "./helpers/setupEnv";

const mockEnv = {
  REDIS_URL: "redis://localhost:6379" as string | undefined,
  NODE_ENV: "test" as string,
  WIDGET_PORT: 3211,
  SERVER_URL: "http://localhost:3000",
  WIDGET_API_KEY: "sk-test-widget-key",
  LOG_LEVEL: "info",
};

const mockRedisInstance = {
  on: jest.fn(),
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue("OK"),
  setex: jest.fn().mockResolvedValue("OK"),
  del: jest.fn().mockResolvedValue(1),
  scan: jest.fn().mockResolvedValue(["0", []]),
  ping: jest.fn().mockResolvedValue("PONG"),
  sendCommand: jest.fn().mockResolvedValue("OK"),
  duplicate: jest.fn(),
  disconnect: jest.fn(),
};

const mockRedisConstructor = jest.fn(() => mockRedisInstance);

jest.mock("ioredis", () => ({
  __esModule: true,
  default: mockRedisConstructor,
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => mockEnv),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const mockGetWidgetConfig = jest.fn();
jest.mock("../services/widgetApi", () => ({
  getWidgetConfig: mockGetWidgetConfig,
  validateSession: jest.fn(),
  createSession: jest.fn(),
  incrementSessionCounters: jest.fn(),
  searchWidgetWorkspaces: jest.fn(),
  submitLead: jest.fn(),
}));

// ─── Helpers ──────────────────────────────────────────────────────────────────

interface CacheModule {
  peekCachedConfig: (id: string) => Promise<any | undefined>;
  peekMemoryConfig: (id: string) => any | undefined;
  forgetMemoryConfig: (id: string) => void;
  cacheConfig: (id: string, config: any) => Promise<void>;
  loadWidgetConfigCached: (id: string) => Promise<any>;
  resolveConfigForLimiter: (id: string) => Promise<any | null>;
  clearRateLimitCounters: (id: string) => Promise<number>;
  bustWidgetConfig: (id: string) => Promise<number>;
  configRedisKey: (id: string) => string;
}

/** Per-key store backing the redis get/setex mocks — makes the negative
 * marker + repopulation semantics deterministic across resolutions. */
let keyStore: Record<string, string>;

/** Reset modules and re-require the cache module with fresh state. */
function freshCache(): CacheModule {
  jest.resetModules();
  return require("../services/widgetConfigCache") as CacheModule;
}

beforeEach(() => {
  jest.clearAllMocks();
  keyStore = {};
  mockRedisInstance.get.mockImplementation(async (key: string) => keyStore[key] ?? null);
  mockRedisInstance.setex.mockImplementation(
    async (key: string, _ttl: number, value: string) => {
      keyStore[key] = value;
      return "OK";
    },
  );
  mockRedisInstance.del.mockImplementation(async (...keys: string[]) => {
    let removed = 0;
    for (const key of keys) {
      if (key in keyStore) {
        delete keyStore[key];
        removed++;
      }
    }
    return removed;
  });
  mockRedisInstance.scan.mockResolvedValue(["0", []]);
  mockGetWidgetConfig.mockReset();
  mockEnv.REDIS_URL = "redis://localhost:6379";
});

// ─── Cache layers ─────────────────────────────────────────────────────────────

describe("cache layers (Redis + memory)", () => {
  it("peekCachedConfig returns the parsed Redis payload on a hit", async () => {
    keyStore["widget:config:wid-1"] = JSON.stringify({ id: "wid-1", name: "W" });
    const mod = freshCache();
    await expect(mod.peekCachedConfig("wid-1")).resolves.toMatchObject({ id: "wid-1" });
    expect(mockGetWidgetConfig).not.toHaveBeenCalled();
  });

  it("peekCachedConfig returns undefined on a cache miss", async () => {
    const mod = freshCache();
    await expect(mod.peekCachedConfig("wid-missing")).resolves.toBeUndefined();
    expect(mockGetWidgetConfig).not.toHaveBeenCalled();
  });

  it("peekCachedConfig never touches Redis when REDIS_URL is unset from the start", async () => {
    // REDIS_URL must be flipped BEFORE the first getRedis() call — the
    // singleton memoizes its init state per module instance.
    mockEnv.REDIS_URL = undefined;
    const mod = freshCache();
    await expect(mod.peekCachedConfig("wid-1")).resolves.toBeUndefined();
    expect(mockRedisInstance.get).not.toHaveBeenCalled();
  });

  it("cacheConfig writes Redis with the pinned 5-min TTL and warms node-local memory", async () => {
    const mod = freshCache();
    const config = { id: "wid-cc", sessionLimitPerDay: 0 };
    await mod.cacheConfig("wid-cc", config);

    expect(mockRedisInstance.setex).toHaveBeenCalledWith(
      "widget:config:wid-cc",
      300,
      JSON.stringify(config),
    );
    expect(mod.peekMemoryConfig("wid-cc")).toMatchObject({ id: "wid-cc" });
    // Redis-only peek sees the persisted payload too (round-trip)
    await expect(mod.peekCachedConfig("wid-cc")).resolves.toMatchObject({ id: "wid-cc" });
  });

  it("cacheConfig is a no-op for falsy payloads and skips Redis writes when unavailable", async () => {
    const mod = freshCache();
    await mod.cacheConfig("wid-none", undefined as any);
    await mod.cacheConfig("wid-none", null);
    expect(mockRedisInstance.setex).not.toHaveBeenCalled();

    mockEnv.REDIS_URL = undefined;
    await mod.cacheConfig("wid-cc", { id: "wid-cc" });
    expect(mod.peekMemoryConfig("wid-cc")).toMatchObject({ id: "wid-cc" });
    expect(mockRedisInstance.setex).not.toHaveBeenCalled();
  });
});

// ─── resolveConfigForLimiter ──────────────────────────────────────────────────

describe("resolveConfigForLimiter (al-volo fetch chain)", () => {
  it("returns the Redis hit and never touches the upstream API", async () => {
    keyStore["widget:config:wid-hit"] = JSON.stringify({ id: "wid-hit", rateLimitPerMinute: 50 });
    const mod = freshCache();

    const config = await mod.resolveConfigForLimiter("wid-hit");
    expect(config).toMatchObject({ rateLimitPerMinute: 50 });
    expect(mockGetWidgetConfig).not.toHaveBeenCalled();
  });

  it("falls back to the node-local memory layer when the Redis key is absent", async () => {
    const mod = freshCache();
    await mod.cacheConfig("wid-mem", { id: "wid-mem", sessionLimitPerDay: 25 });
    delete keyStore["widget:config:wid-mem"]; // simulate Redis eviction

    const config = await mod.resolveConfigForLimiter("wid-mem");
    expect(config).toMatchObject({ sessionLimitPerDay: 25 });
    expect(mockGetWidgetConfig).not.toHaveBeenCalled();
  });

  it("refreshes from the server API on a full cache miss and repopulates the Redis key", async () => {
    const mod = freshCache();
    mockGetWidgetConfig.mockResolvedValue({ id: "wid-aov", sessionLimitPerDay: 0 });

    const config = await mod.resolveConfigForLimiter("wid-aov");
    expect(config).toMatchObject({ sessionLimitPerDay: 0 });
    expect(mockGetWidgetConfig).toHaveBeenCalledWith("wid-aov");
    expect(mockRedisInstance.setex).toHaveBeenCalledWith(
      "widget:config:wid-aov",
      300,
      JSON.stringify({ id: "wid-aov", sessionLimitPerDay: 0 }),
    );
    expect(keyStore["widget:config:wid-aov"]).toBe(
      JSON.stringify({ id: "wid-aov", sessionLimitPerDay: 0 }),
    );
  });

  it("negative-caches an upstream failure for 30s and returns null meanwhile", async () => {
    const mod = freshCache();
    mockGetWidgetConfig.mockRejectedValue(
      Object.assign(new Error("Not found"), { response: { status: 404 } }),
    );

    await expect(mod.resolveConfigForLimiter("wid-nf")).resolves.toBeNull();
    expect(mockRedisInstance.setex).toHaveBeenCalledWith("widget:config:nf:wid-nf", 30, "1");
    expect(keyStore["widget:config:nf:wid-nf"]).toBe("1");

    // Second resolution within the marker TTL: NO upstream retry
    mockGetWidgetConfig.mockClear();
    await expect(mod.resolveConfigForLimiter("wid-nf")).resolves.toBeNull();
    expect(mockGetWidgetConfig).not.toHaveBeenCalled();
  });

  it("retries the upstream fetch after the marker is busted away", async () => {
    const mod = freshCache();
    mockGetWidgetConfig.mockRejectedValueOnce(
      Object.assign(new Error("Not found"), { response: { status: 404 } }),
    );
    await expect(mod.resolveConfigForLimiter("wid-heal")).resolves.toBeNull();

    mockGetWidgetConfig.mockResolvedValue({ id: "wid-heal", sessionLimitPerDay: 0 });
    await mod.bustWidgetConfig("wid-heal"); // marker dropped by the bust

    await expect(mod.resolveConfigForLimiter("wid-heal")).resolves.toMatchObject({
      sessionLimitPerDay: 0,
    });
  });
});

// ─── Rate counter clearing + bust ─────────────────────────────────────────────

describe("clearRateLimitCounters (via bustWidgetConfig) + bust", () => {
  it("bust scans the widget rl: keys (with cursor pagination) and DELs each batch", async () => {
    keyStore["rl:widget:w:1.2.3.4"] = "10";
    keyStore["rl:widget:w:5.6.7.8"] = "20"; // del mock removes seeded keys → count 2
    mockRedisInstance.scan
      .mockResolvedValueOnce(["1", ["rl:widget:w:1.2.3.4"]])
      .mockResolvedValueOnce(["0", ["rl:widget:w:5.6.7.8"]]);
    const mod = freshCache();

    const removed = await mod.bustWidgetConfig("w");
    expect(removed).toBe(2);
    expect(mockRedisInstance.scan).toHaveBeenCalledWith(
      "0",
      "MATCH",
      "rl:widget:w:*",
      "COUNT",
      200,
    );
    expect(mockRedisInstance.del).toHaveBeenCalledWith("rl:widget:w:1.2.3.4");
    expect(mockRedisInstance.del).toHaveBeenCalledWith("rl:widget:w:5.6.7.8");
  });

  it("bustWidgetConfig drops the Redis keys + memory entry and reports removed counters", async () => {
    const mod = freshCache();
    await mod.cacheConfig("wid-bust", { id: "wid-bust" });
    expect(mod.peekMemoryConfig("wid-bust")).toMatchObject({ id: "wid-bust" });
    keyStore["rl:widget:wid-bust:9.9.9.9"] = "3";
    mockRedisInstance.scan.mockResolvedValue(["0", ["rl:widget:wid-bust:9.9.9.9"]]);

    const removed = await mod.bustWidgetConfig("wid-bust");

    expect(mockRedisInstance.del).toHaveBeenCalledWith("widget:config:wid-bust");
    expect(mockRedisInstance.del).toHaveBeenCalledWith("widget:config:nf:wid-bust");
    expect(mockRedisInstance.del).toHaveBeenCalledWith("rl:widget:wid-bust:9.9.9.9");
    expect(mod.peekMemoryConfig("wid-bust")).toBeUndefined();
    expect(removed).toBe(1);
  });

  it("bustWidgetConfig is a safe no-op without Redis (memory-only cleanup)", async () => {
    const mod = freshCache();
    mockEnv.REDIS_URL = undefined;
    await mod.cacheConfig("wid-noredis", { id: "wid-noredis" });
    expect(memCacheSeedsMemory(mod, "wid-noredis")).toBe(true);

    const removed = await mod.bustWidgetConfig("wid-noredis");
    expect(removed).toBe(0);
    expect(mockRedisInstance.del).not.toHaveBeenCalled();
    expect(mockRedisInstance.scan).not.toHaveBeenCalled();
  });
});

/** Helper: with Redis off, cacheConfig only seeds the node-local layer. */
function memCacheSeedsMemory(mod: CacheModule, id: string): boolean {
  return mod.peekMemoryConfig(id) !== undefined;
}