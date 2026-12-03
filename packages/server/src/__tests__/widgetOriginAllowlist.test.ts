// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * CONCERNS perf finding — widgetCors origin-allowlist cache.
 *
 * Drives the regression: the middleware used to run a full-table
 * `prisma.widget.findMany` + one JSON.parse per active widget on EVERY
 * request (preflights included). The union of allowedOrigins is now cached
 * (60s TTL, single-flight reload, synchronous invalidation on widget writes).
 *
 * Asserted here:
 *  - within the TTL, N requests cost exactly one DB read;
 *  - the DENY path is unchanged (403 preflight / no ACAO non-preflight);
 *  - invalidation forces a reload and a newly allowed origin is admitted;
 *  - concurrent misses single-flight into one DB read;
 *  - a DB error is never cached and fails closed without CORS headers;
 *  - malformed per-widget JSON does not poison the union;
 *  - the TTL expiry reloads.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  const mock = createMockPrisma();
  return { __esModule: true, default: mock.prisma };
});

// Default null = single-instance mode. The cross-instance cases install a fake
// client; a mocked-null default keeps the original cases hermetic.
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

import type { NextFunction, Request, Response } from "express";
import prisma from "../utils/prisma";
import { widgetCors } from "../middleware/widgetCors";
import {
  getAllowedWidgetOrigins,
  invalidateWidgetOriginCache,
} from "../services/widgetOriginAllowlistService";
import {
  __resetCacheInvalidationBusForTest,
  ensureCacheInvalidationSubscriber,
} from "../services/cacheInvalidationBus";
import {
  decideOrigin,
  normalizeOrigin,
  parseAllowedOrigins,
} from "../services/widgetOriginMatch";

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

type ResMock = {
  setHeader: jest.Mock;
  status: jest.Mock;
  json: jest.Mock;
  end: jest.Mock;
};

function makeRes(): ResMock {
  const res: ResMock = {
    setHeader: jest.fn(),
    status: jest.fn(),
    json: jest.fn(),
    end: jest.fn(),
  };
  res.status.mockReturnValue(res);
  res.json.mockReturnValue(res);
  return res;
}

function makeReq(origin: string | undefined, method: string): Request {
  return {
    headers: origin === undefined ? {} : { origin },
    method,
  } as unknown as Request;
}

async function runMiddleware(origin: string | undefined, method: string) {
  const req = makeReq(origin, method);
  const res = makeRes();
  const next = jest.fn() as unknown as NextFunction;
  await widgetCors(req, res as unknown as Response, next);
  return { res, next };
}

function headerValue(res: ResMock, name: string): unknown {
  const call = res.setHeader.mock.calls.find(([key]) => key === name);
  return call?.[1];
}

const findMany = prisma.widget.findMany as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetRedis.mockReturnValue(null);
  __resetCacheInvalidationBusForTest();
  subscribers.length = 0;
  publish.mockReset();
  publish.mockResolvedValue(1);
  invalidateWidgetOriginCache();
  findMany.mockReset();
  findMany.mockResolvedValue([]);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("widget origin allowlist cache (service)", () => {
  it("reads the DB once and caches the union of every active widget", async () => {
    findMany.mockResolvedValue([
      { allowedOrigins: '["https://a.example","https://shared.example"]' },
      { allowedOrigins: '["https://b.example","https://shared.example"]' },
      { allowedOrigins: null },
    ]);

    const first = await getAllowedWidgetOrigins();
    const second = await getAllowedWidgetOrigins();

    expect(prisma.widget.findMany).toHaveBeenCalledTimes(1);
    // Same cached instance — no per-request rebuild.
    expect(second).toBe(first);
    expect([...first].sort()).toEqual([
      "https://a.example",
      "https://b.example",
      "https://shared.example",
    ]);
  });

  it("skips malformed / non-array / non-string blobs without poisoning the union", async () => {
    findMany.mockResolvedValue([
      { allowedOrigins: "{not json" },
      { allowedOrigins: '"https://string-not-array.example"' },
      { allowedOrigins: '["https://ok.example", 42, null]' },
    ]);

    const origins = await getAllowedWidgetOrigins();

    expect([...origins]).toEqual(["https://ok.example"]);
  });

  it("invalidation drops the cache and forces a fresh read", async () => {
    findMany.mockResolvedValue([{ allowedOrigins: '["https://old.example"]' }]);
    expect((await getAllowedWidgetOrigins()).has("https://old.example")).toBe(true);

    findMany.mockResolvedValue([{ allowedOrigins: '["https://new.example"]' }]);
    // Still cached — the write has not invalidated yet.
    expect((await getAllowedWidgetOrigins()).has("https://new.example")).toBe(false);

    invalidateWidgetOriginCache();

    expect((await getAllowedWidgetOrigins()).has("https://new.example")).toBe(true);
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(2);
  });

  it("single-flights concurrent misses into exactly one DB read", async () => {
    let resolveLoad!: (rows: unknown) => void;
    findMany.mockImplementation(
      () => new Promise((resolve) => { resolveLoad = resolve; }),
    );

    const pending = Promise.all(
      Array.from({ length: 5 }, () => getAllowedWidgetOrigins()),
    );

    // The first caller reaches findMany synchronously; the rest join its flight.
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(1);

    resolveLoad([{ allowedOrigins: '["https://a.example"]' }]);
    const results = await pending;

    expect(prisma.widget.findMany).toHaveBeenCalledTimes(1);
    for (const origins of results) {
      expect(origins.has("https://a.example")).toBe(true);
    }
  });

  it("does not cache a DB failure — the next request retries", async () => {
    findMany.mockRejectedValueOnce(new Error("db down"));

    await expect(getAllowedWidgetOrigins()).rejects.toThrow("db down");

    findMany.mockResolvedValue([{ allowedOrigins: '["https://a.example"]' }]);
    const origins = await getAllowedWidgetOrigins();

    expect(origins.has("https://a.example")).toBe(true);
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(2);
  });

  it("reloads after the TTL expiry", async () => {
    const now = jest.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    findMany.mockResolvedValue([{ allowedOrigins: '["https://a.example"]' }]);

    await getAllowedWidgetOrigins();
    await getAllowedWidgetOrigins();
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(1);

    // At exactly the TTL boundary the entry is expired (freshness is < TTL).
    now.mockReturnValue(1_000_000 + 60_000);
    await getAllowedWidgetOrigins();
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(2);
  });
});

describe("widgetOriginMatch pure helper (quick 261117-fqz)", () => {
  it("normalizes scheme/host case, default port, path, query, hash and trailing slash", () => {
    expect(normalizeOrigin("HTTPS://A.Example:443/")).toBe("https://a.example");
    expect(normalizeOrigin("https://customer.example/page?q=1#frag")).toBe(
      "https://customer.example",
    );
    expect(normalizeOrigin("http://localhost:3000/x")).toBe("http://localhost:3000");
    expect(normalizeOrigin("  https://padded.example  ")).toBe("https://padded.example");
  });

  it("rejects non-http(s), the opaque-origin literal, blanks and non-strings", () => {
    expect(normalizeOrigin("null")).toBeNull();
    expect(normalizeOrigin("javascript:alert(1)")).toBeNull();
    expect(normalizeOrigin("ftp://files.example")).toBeNull();
    expect(normalizeOrigin("")).toBeNull();
    expect(normalizeOrigin("   ")).toBeNull();
    expect(normalizeOrigin(42)).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();
    expect(normalizeOrigin("{not a url")).toBeNull();
  });

  it("normalizeOrigin rejects origins that are not plain CSP sources (parser differential)", () => {
    // `new URL().origin` accepts `;` and `*` in the host, and the value is
    // serialized into frame-ancestors: it must never survive normalization.
    expect(normalizeOrigin("https://evil.example;x")).toBeNull();
    expect(normalizeOrigin("https://evil.example;upgrade-insecure-requests")).toBeNull();
    expect(normalizeOrigin("https://*.example.com")).toBeNull();
    // Plain origins, explicit ports and bracketed IPv6 stay accepted.
    expect(normalizeOrigin("https://ok.example")).toBe("https://ok.example");
    expect(normalizeOrigin("http://ok.example:8080")).toBe("http://ok.example:8080");
    expect(normalizeOrigin("https://[::1]:8443/")).toBe("https://[::1]:8443");
  });

  it("parseAllowedOrigins returns configured with the normalized, deduplicated valid entries", () => {
    // A mixed array keeps the usable entries and skips the rest (never throws).
    expect(
      parseAllowedOrigins('["HTTPS://A.Example:443/", 42, null, "javascript:x", "https://a.example"]'),
    ).toEqual({ kind: "configured", origins: ["https://a.example"] });
  });

  it("parseAllowedOrigins returns unconfigured for absent / blank / legacy empty-array blobs", () => {
    expect(parseAllowedOrigins(null)).toEqual({ kind: "unconfigured" });
    expect(parseAllowedOrigins(undefined)).toEqual({ kind: "unconfigured" });
    expect(parseAllowedOrigins("")).toEqual({ kind: "unconfigured" });
    expect(parseAllowedOrigins("  ")).toEqual({ kind: "unconfigured" });
    // The legacy "[]" spelling means the same as null: unrestricted, NOT deny.
    expect(parseAllowedOrigins("[]")).toEqual({ kind: "unconfigured" });
  });

  it("parseAllowedOrigins returns malformed for unparseable / non-array / all-invalid blobs", () => {
    expect(parseAllowedOrigins("{not json")).toEqual({ kind: "malformed" });
    expect(parseAllowedOrigins('"https://string-not-array.example"')).toEqual({ kind: "malformed" });
    // A non-empty array where every entry is unusable is a corrupt config,
    // not an absent one — the session path must deny until it is fixed.
    expect(parseAllowedOrigins('["javascript:x", 7]')).toEqual({ kind: "malformed" });
    // A non-plain origin (`;`/`*` in the host, a path) is unusable too.
    expect(parseAllowedOrigins('["https://evil.example;x"]')).toEqual({ kind: "malformed" });
    expect(parseAllowedOrigins('["https://*.example.com"]')).toEqual({ kind: "malformed" });
  });

  it("decideOrigin: a configured list denies an undecidable candidate on the session policy but admits it on render", () => {
    const blob = '["https://customer.example"]';
    for (const candidate of [null, undefined, "null", "not a url"]) {
      expect(decideOrigin(blob, candidate, "session")).toEqual({
        allowed: false,
        reason: "undecidable",
      });
      expect(decideOrigin(blob, candidate, "render")).toEqual({
        allowed: true,
        reason: "undecidable",
      });
    }
  });

  it("decideOrigin: a malformed allowlist denies on session and only renders on render", () => {
    for (const blob of ["{not json", '"not an array"', '["javascript:x"]']) {
      expect(decideOrigin(blob, "https://customer.example", "session")).toEqual({
        allowed: false,
        reason: "malformed-allowlist",
      });
      expect(decideOrigin(blob, "https://customer.example", "render")).toEqual({
        allowed: true,
        reason: "malformed-allowlist",
      });
    }
  });

  it("decideOrigin: null / [] are unrestricted on both policies", () => {
    for (const blob of [null, undefined, "", "[]"]) {
      expect(decideOrigin(blob, "https://evil.example", "session")).toEqual({
        allowed: true,
        reason: "unrestricted",
      });
      expect(decideOrigin(blob, "https://evil.example", "render")).toEqual({
        allowed: true,
        reason: "unrestricted",
      });
    }
  });

  it("decideOrigin matches a stored trailing-slash entry against its canonical candidate and denies a mismatch", () => {
    const blob = '["https://customer.example/"]';
    expect(decideOrigin(blob, "https://customer.example", "session")).toEqual({
      allowed: true,
      reason: "match",
    });
    expect(decideOrigin(blob, "https://CUSTOMER.example:443", "session")).toEqual({
      allowed: true,
      reason: "match",
    });
    expect(decideOrigin(blob, "https://evil.example", "session")).toEqual({
      allowed: false,
      reason: "mismatch",
    });
    // A PRESENT non-matching origin is denied even on the permissive render
    // policy — "render" only relaxes the undecidable/malformed arms.
    expect(decideOrigin(blob, "https://evil.example", "render")).toEqual({
      allowed: false,
      reason: "mismatch",
    });
  });

  it("the union cache stores the normalized form", async () => {
    findMany.mockResolvedValue([{ allowedOrigins: '["HTTPS://A.Example:443/"]' }]);

    const origins = await getAllowedWidgetOrigins();

    expect([...origins]).toEqual(["https://a.example"]);
  });
});

describe("widgetCors middleware on the cached union", () => {
  it("admits an allowed origin and serves the preflight from the cache", async () => {
    findMany.mockResolvedValue([
      { allowedOrigins: '["https://widget.example"]' },
    ]);

    const actual = await runMiddleware("https://widget.example", "GET");
    expect(actual.next).toHaveBeenCalledTimes(1);
    expect(headerValue(actual.res, "Access-Control-Allow-Origin")).toBe(
      "https://widget.example",
    );
    expect(headerValue(actual.res, "Access-Control-Allow-Credentials")).toBe("true");

    const preflight = await runMiddleware("https://widget.example", "OPTIONS");
    expect(preflight.res.status).toHaveBeenCalledWith(204);
    expect(preflight.res.end).toHaveBeenCalled();

    // Both requests served from one DB read.
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(1);
  });

  it("keeps the deny path byte-identical (403 preflight, no ACAO on GET)", async () => {
    findMany.mockResolvedValue([
      { allowedOrigins: '["https://allowed.example"]' },
    ]);

    const actual = await runMiddleware("https://evil.example", "GET");
    expect(actual.res.setHeader).not.toHaveBeenCalled();
    expect(actual.next).toHaveBeenCalledTimes(1);

    const preflight = await runMiddleware("https://evil.example", "OPTIONS");
    expect(preflight.res.status).toHaveBeenCalledWith(403);
    expect(preflight.res.json).toHaveBeenCalledWith({ error: "Origin not allowed" });
    expect(preflight.res.setHeader).not.toHaveBeenCalled();

    // Denials are answered from the cache too.
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(1);
  });

  it("fails closed on a DB error and recovers on the next request", async () => {
    findMany.mockRejectedValueOnce(new Error("db down"));

    const failed = await runMiddleware("https://allowed.example", "GET");
    expect(failed.res.setHeader).not.toHaveBeenCalled();
    expect(failed.next).toHaveBeenCalledTimes(1);

    findMany.mockResolvedValue([
      { allowedOrigins: '["https://allowed.example"]' },
    ]);
    const recovered = await runMiddleware("https://allowed.example", "GET");
    expect(headerValue(recovered.res, "Access-Control-Allow-Origin")).toBe(
      "https://allowed.example",
    );

    // The failure was not cached — the recovery read hit the DB again.
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(2);
  });

  it("skips the DB entirely when no Origin header is present", async () => {
    const { next } = await runMiddleware(undefined, "GET");

    expect(next).toHaveBeenCalledTimes(1);
    expect(prisma.widget.findMany).not.toHaveBeenCalled();
  });
});

describe("cross-instance invalidation", () => {
  it("publishes one widget-origins topic and the next read re-queries", async () => {
    findMany.mockResolvedValue([{ allowedOrigins: '["https://a.example"]' }]);
    await getAllowedWidgetOrigins();
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(1);

    mockGetRedis.mockReturnValue(fakeRedis(true));
    invalidateWidgetOriginCache();

    expect(publish).toHaveBeenCalledTimes(1);
    const call = publish.mock.calls[0] as [string, string];
    expect(call[0]).toBe("cache:invalidate");
    expect(JSON.parse(call[1])).toEqual({ topic: "widget-origins" });

    await getAllowedWidgetOrigins();
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(2);
  });

  it("drops the union on a relayed message without republishing", async () => {
    __resetCacheInvalidationBusForTest();
    mockGetRedis.mockReturnValue(fakeRedis(true));
    ensureCacheInvalidationSubscriber();
    findMany.mockResolvedValue([{ allowedOrigins: '["https://a.example"]' }]);
    await getAllowedWidgetOrigins();

    publish.mockClear();
    relay("widget-origins");

    await getAllowedWidgetOrigins();
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalled();
  });

  it("clears locally and publishes nothing without Redis", async () => {
    findMany.mockResolvedValue([{ allowedOrigins: '["https://a.example"]' }]);
    await getAllowedWidgetOrigins();

    mockGetRedis.mockReturnValue(null);
    expect(() => invalidateWidgetOriginCache()).not.toThrow();

    expect(publish).not.toHaveBeenCalled();
    await getAllowedWidgetOrigins();
    expect(prisma.widget.findMany).toHaveBeenCalledTimes(2);
  });

  it("installs the subscriber on the first cache miss, exactly once", async () => {
    __resetCacheInvalidationBusForTest();
    mockGetRedis.mockReturnValue(fakeRedis(true));
    findMany.mockResolvedValue([{ allowedOrigins: '["https://a.example"]' }]);

    await getAllowedWidgetOrigins();
    await getAllowedWidgetOrigins();

    expect(subscribers).toHaveLength(1);
    expect(latestSubscriber().subscribe).toHaveBeenCalledTimes(1);
    expect(latestSubscriber().subscribe).toHaveBeenCalledWith("cache:invalidate");
  });
});
