// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * dlpPatternService unit tests (quick 260829-ony).
 *
 * Covers: getActivePatterns TTL cache, compileRegex validation failures,
 * testPattern (no persist + zero-length guard), invalidateCache clearing both
 * caches, and the §4.9 max-custom constant.
 */
import "./helpers/setupEnv";

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    dlpPattern: {
      findMany: jest.fn(),
      count: jest.fn(),
    },
  },
}));

// Default null = single-instance mode. The cross-instance cases install a fake
// client; a mocked-null default keeps the original cases hermetic.
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

import prisma from "../utils/prisma";
import {
  compileRegex,
  getActivePatterns,
  getActiveCompiledPatterns,
  invalidateCache,
  testPattern,
  countCustomPatterns,
  MAX_CUSTOM_PATTERNS,
  isCacheWarmForTest,
  expireCacheForTest,
  listPatterns,
} from "../services/dlpPatternService";
import {
  __resetCacheInvalidationBusForTest,
  ensureCacheInvalidationSubscriber,
} from "../services/cacheInvalidationBus";

const { getRedis: mockGetRedis } = jest.requireMock("../services/redisService") as {
  getRedis: jest.Mock;
};

type MessageHandler = (channel: string, message: string) => void;

interface FakeSubscriber {
  handlers: Map<string, MessageHandler>;
  subscribe: jest.Mock;
  disconnect: jest.Mock;
}

const subscribers: FakeSubscriber[] = [];
const publish = jest.fn();

function latestSubscriber(): FakeSubscriber {
  const subscriber = subscribers.at(-1);
  if (!subscriber) throw new Error("no subscriber was created");
  return subscriber;
}

function relay(topic: string): void {
  const handler = latestSubscriber().handlers.get("message");
  if (!handler) throw new Error("no message handler");
  handler("cache:invalidate", JSON.stringify({ topic }));
}

function fakeRedis(present: boolean) {
  if (!present) return null;
  return {
    publish,
    duplicate: () => {
      const handlers = new Map<string, MessageHandler>();
      const subscriber = {
        on: (event: string, handler: MessageHandler) => {
          handlers.set(event, handler);
          return subscriber;
        },
        subscribe: jest.fn(async () => 1),
        disconnect: jest.fn(),
      };
      subscribers.push({
        handlers,
        subscribe: subscriber.subscribe,
        disconnect: subscriber.disconnect,
      });
      return subscriber;
    },
  };
}

const findMany = prisma.dlpPattern.findMany as jest.Mock;
const count = prisma.dlpPattern.count as jest.Mock;

const row = (over: Partial<Record<string, unknown>> = {}) => ({
  id: "row-1",
  name: "email",
  displayName: "Email",
  pattern: "[a-z]+@example\\.com",
  patternFlags: "gu",
  replacement: "[REDACTED]",
  isEnabled: true,
  isBuiltIn: true,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockGetRedis.mockReturnValue(null);
  __resetCacheInvalidationBusForTest();
  subscribers.length = 0;
  publish.mockReset();
  publish.mockResolvedValue(1);
  invalidateCache();
});

describe("compileRegex", () => {
  it("compiles a valid regex", () => {
    expect(() => compileRegex("[A-Z]{6}", "g")).not.toThrow();
    expect(compileRegex("[A-Z]{6}", "g")).toBeInstanceOf(RegExp);
  });

  it("throws (routes map to 400) on an invalid regex — spec §4.2 mitigate", () => {
    expect(() => compileRegex("([unclosed", "g")).toThrow(/Invalid regex pattern/);
  });

  it("rejects dangerous flag letters via RegExp constructor throw", () => {
    expect(() => compileRegex("abc", "x!")).toThrow(/Invalid regex pattern/);
  });
});

describe("getActivePatterns cache", () => {
  it("queries DB once for repeated calls within the TTL", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns();
    await getActivePatterns();
    await getActivePatterns();
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(isCacheWarmForTest()).toBe(true);
  });

  it("re-queries after invalidateCache", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns();
    await getActivePatterns();
    invalidateCache();
    await getActivePatterns();
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it("re-queries after the TTL expires (5-min cross-instance window — spec §4.5)", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns();
    await getActivePatterns();
    // Force-expire the TTL without touching the rows cache.
    expireCacheForTest();
    await getActivePatterns();
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it("returns only enabled rows (where isEnabled: true) for the ABSENT-org arm (pre-185 equivalence)", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns();
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { isEnabled: true },
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      }),
    );
  });

  // ─── CR-02 (185-05): org-explicit reads keep the built-ins as global rails ───
  it("orgId provided → where merges the org's customs WITH the built-ins (isEnabled AND (org OR isBuiltIn))", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns("org-b");
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          isEnabled: true,
          OR: [{ organizationId: "org-b" }, { isBuiltIn: true }],
        },
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      }),
    );
  });

  it("cache is keyed PER-ORG — org-a and org-b reads hit the DB independently (no cross-org cache contamination)", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns("org-a");
    await getActivePatterns("org-b");
    await getActivePatterns("org-a"); // org-a arm cached
    await getActivePatterns("org-b"); // org-b arm cached
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany.mock.calls[0][0].where.OR[0].organizationId).toBe("org-a");
    expect(findMany.mock.calls[1][0].where.OR[0].organizationId).toBe("org-b");
  });

  it("the ABSENT-org arm (null key) is a DISTINCT cache entry from any org arm", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns();
    await getActivePatterns("org-a");
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});

describe("getActiveCompiledPatterns", () => {
  it("compiles each row and reuses the compiled cache across calls", async () => {
    findMany.mockResolvedValue([row({ id: "r1" }), row({ id: "r2", name: "ssn", pattern: "\\d{3}-\\d{2}-\\d{4}" })]);
    const first = await getActiveCompiledPatterns();
    const second = await getActiveCompiledPatterns();
    expect(first).toHaveLength(2);
    expect(first[0]!.regex).toBe(second[0]!.regex); // same RegExp instance
    expect(first[1]!.regex).not.toBe(first[0]!.regex);
  });

  it("invalidateCache clears the compiled cache (new RegExp instances after)", async () => {
    findMany.mockResolvedValue([row({ id: "r1" })]);
    const first = await getActiveCompiledPatterns();
    invalidateCache();
    findMany.mockResolvedValue([row({ id: "r1" })]);
    const second = await getActiveCompiledPatterns();
    expect(second[0]!.regex).not.toBe(first[0]!.regex);
  });
});

describe("testPattern", () => {
  it("returns matches + redacted preview without persisting", () => {
    const res = testPattern("[a-z]+@example\\.com", "g", "mail me at bob@example.com now");
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0]!.matchedText).toBe("bob@example.com");
    expect(res.redactedText).toBe("mail me at [REDACTED] now");
  });

  it("throws on invalid regex (caller maps to 400)", () => {
    expect(() => testPattern("([bad", "g", "sample")).toThrow(/Invalid regex pattern/);
  });

  it("guards against zero-length-match infinite loops", () => {
    // `a*` matches zero chars everywhere — exec loop must terminate (guard
    // advances lastIndex). String.replace itself inserts the replacement at
    // every zero-width boundary — standard JS semantics; we only pin that the
    // call RETURNS rather than hanging.
    const res = testPattern("a*", "g", "bbb");
    expect(typeof res.redactedText).toBe("string");
    expect(res.matches.every((m) => m.length === 0 || m.matchedText.length === m.length)).toBe(true);
  });

  it("returns empty matches for a clean sample", () => {
    const res = testPattern("\\d{5}", "g", "no digits");
    expect(res.matches).toEqual([]);
    expect(res.redactedText).toBe("no digits");
  });
});

describe("countCustomPatterns", () => {
  it("counts only non built-in rows", async () => {
    count.mockResolvedValue(7);
    await expect(countCustomPatterns()).resolves.toBe(7);
    expect(count).toHaveBeenCalledWith({ where: { isBuiltIn: false } });
  });
});

describe("MAX_CUSTOM_PATTERNS", () => {
  it("is 50 per spec §4.9", () => {
    expect(MAX_CUSTOM_PATTERNS).toBe(50);
  });
});

describe("listPatterns", () => {
  it("lists ALL rows (no isEnabled filter) ordered createdAt then name for the ABSENT-org arm", async () => {
    findMany.mockResolvedValue([row(), row({ id: "r2", isEnabled: false })]);
    const all = await listPatterns();
    expect(all).toHaveLength(2);
    expect(findMany).toHaveBeenCalledWith({
      where: {},
      orderBy: [{ createdAt: "asc" }, { name: "asc" }],
    });
  });

  // CR-02 (185-05): the admin list shows the org's customs PLUS the built-ins.
  it("orgId provided → admin list merges org customs with built-ins (same OR filter)", async () => {
    findMany.mockResolvedValue([row()]);
    await listPatterns("org-b");
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { OR: [{ organizationId: "org-b" }, { isBuiltIn: true }] },
        orderBy: [{ createdAt: "asc" }, { name: "asc" }],
      }),
    );
  });
});

describe("cross-instance invalidation", () => {
  it("clears locally and publishes one dlp-patterns topic on a write", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns();
    expect(isCacheWarmForTest()).toBe(true);

    mockGetRedis.mockReturnValue(fakeRedis(true));
    invalidateCache();

    expect(isCacheWarmForTest()).toBe(false);
    expect(publish).toHaveBeenCalledTimes(1);
    const call = publish.mock.calls[0] as [string, string];
    expect(call[0]).toBe("cache:invalidate");
    expect(JSON.parse(call[1])).toEqual({ topic: "dlp-patterns" });
  });

  it("clears on a relayed message without republishing", async () => {
    __resetCacheInvalidationBusForTest();
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();
    findMany.mockResolvedValue([row()]);
    const first = await getActiveCompiledPatterns();
    expect(isCacheWarmForTest()).toBe(true);

    publish.mockClear();
    relay("dlp-patterns");

    expect(isCacheWarmForTest()).toBe(false);
    const second = await getActiveCompiledPatterns();
    expect(second[0]!.regex).not.toBe(first[0]!.regex);
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
  });

  it("clears locally and publishes nothing without Redis", async () => {
    findMany.mockResolvedValue([row()]);
    await getActivePatterns();
    expect(isCacheWarmForTest()).toBe(true);

    mockGetRedis.mockReturnValue(null);
    expect(() => invalidateCache()).not.toThrow();

    expect(isCacheWarmForTest()).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });

  it("installs the subscriber on the first cache miss, exactly once", async () => {
    __resetCacheInvalidationBusForTest();
    mockGetRedis.mockReturnValue(fakeRedis(true));
    findMany.mockResolvedValue([row()]);

    await getActivePatterns();
    await getActivePatterns();

    expect(subscribers).toHaveLength(1);
    expect(latestSubscriber().subscribe).toHaveBeenCalledTimes(1);
    expect(latestSubscriber().subscribe).toHaveBeenCalledWith("cache:invalidate");
  });
});