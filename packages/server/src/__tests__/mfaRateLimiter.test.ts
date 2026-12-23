// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck

/**
 * Phase 279 (SEC-02/SEC-03, D-15) — dedicated MFA rate limiter battery.
 *
 * Covers the mfaRateLimiter configuration (60s window, 10/min production,
 * 100/min development, distinct MFA message, standard headers, rl:mfa: Redis
 * store prefix), the E2E_RUN=1 skip gated on isDev, the real production and
 * development limits (10 then 429 / 100 then 429), and the per-route mount on
 * every MFA verify/enroll/status/disable/regenerate route.
 */

import "./helpers/setupEnv";

const MFA_MESSAGE = "Too many MFA requests, please try again later";

function findMfaOptions(captured: Array<Record<string, unknown>>): Record<string, unknown> {
  const options = captured.find(
    (opts) =>
      typeof opts.message === "object" &&
      opts.message !== null &&
      (opts.message as { error?: unknown }).error === MFA_MESSAGE,
  );
  if (!options) throw new Error("mfaRateLimiter options were not captured");
  return options;
}

interface CaptureResult {
  capturedOptions: Array<Record<string, unknown>>;
  redisStoreCalls: Array<Record<string, unknown>>;
  mfaOptions: Record<string, unknown>;
}

function loadCapturedRateLimit(opts: {
  nodeEnv?: string;
  e2e?: boolean;
  redis?: boolean;
} = {}): CaptureResult {
  jest.resetModules();
  if (opts.e2e) {
    process.env.E2E_RUN = "1";
  } else {
    delete process.env.E2E_RUN;
  }
  const capturedOptions: Array<Record<string, unknown>> = [];
  const redisStoreCalls: Array<Record<string, unknown>> = [];
  jest.doMock("../config/env", () => ({
    getEnv: jest.fn(() => ({ NODE_ENV: opts.nodeEnv ?? "test", REDIS_URL: undefined })),
  }));
  jest.doMock("../services/redisService", () => ({
    getRedis: jest.fn(() => (opts.redis ? { call: jest.fn() } : null)),
    isRedisAvailable: jest.fn(() => Boolean(opts.redis)),
  }));
  jest.doMock("rate-limit-redis", () => ({
    __esModule: true,
    default: jest.fn((config: Record<string, unknown>) => {
      redisStoreCalls.push(config);
      return {};
    }),
  }));
  jest.doMock("express-rate-limit", () => ({
    __esModule: true,
    default: jest.fn((options: Record<string, unknown>) => {
      capturedOptions.push(options);
      return jest.fn((_req: unknown, _res: unknown, next: unknown) => {
        if (typeof next === "function") next();
      });
    }),
  }));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("../middleware/rateLimit");
  return {
    capturedOptions,
    redisStoreCalls,
    mfaOptions: findMfaOptions(capturedOptions),
  };
}

function loadRealMfaLimiter(nodeEnv: string, e2e = false) {
  jest.resetModules();
  if (e2e) {
    process.env.E2E_RUN = "1";
  } else {
    delete process.env.E2E_RUN;
  }
  jest.dontMock("express-rate-limit");
  jest.dontMock("rate-limit-redis");
  jest.doMock("../config/env", () => ({
    getEnv: jest.fn(() => ({ NODE_ENV: nodeEnv, REDIS_URL: undefined })),
  }));
  jest.doMock("../services/redisService", () => ({
    getRedis: jest.fn(() => null),
    isRedisAvailable: jest.fn(() => false),
  }));
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("../middleware/rateLimit").mfaRateLimiter;
}

afterEach(() => {
  delete process.env.E2E_RUN;
});

describe("mfaRateLimiter — configuration (D-15)", () => {
  it("production configures 60s window, max 10, distinct message and standard headers", () => {
    const { mfaOptions } = loadCapturedRateLimit({ nodeEnv: "production" });

    expect(mfaOptions.windowMs).toBe(60 * 1000);
    expect(mfaOptions.max).toBe(10);
    expect(mfaOptions.message).toEqual({ error: MFA_MESSAGE });
    expect(mfaOptions.standardHeaders).toBe(true);
    expect(mfaOptions.legacyHeaders).toBe(false);
    expect(mfaOptions.store).toBeUndefined();
  });

  it("development configures 100 requests per window", () => {
    const { mfaOptions } = loadCapturedRateLimit({ nodeEnv: "development" });
    expect(mfaOptions.max).toBe(100);
    expect(mfaOptions.windowMs).toBe(60 * 1000);
  });

  it("E2E_RUN=1 with dev skips the limiter", () => {
    const { mfaOptions } = loadCapturedRateLimit({ nodeEnv: "development", e2e: true });
    const skip = mfaOptions.skip as (req: { method: string; headers: Record<string, string> }) => boolean;
    expect(skip({ method: "POST", headers: {} })).toBe(true);
    expect(skip({ method: "GET", headers: {} })).toBe(true);
  });

  it("E2E_RUN=1 with production does NOT skip the limiter", () => {
    const { mfaOptions } = loadCapturedRateLimit({ nodeEnv: "production", e2e: true });
    const skip = mfaOptions.skip as (req: { method: string; headers: Record<string, string> }) => boolean;
    expect(skip({ method: "POST", headers: {} })).toBe(false);
    expect(skip({ method: "GET", headers: {} })).toBe(false);
  });

  it("E2E_RUN unset keeps the limiter active in dev and production", () => {
    for (const nodeEnv of ["development", "production"]) {
      const { mfaOptions } = loadCapturedRateLimit({ nodeEnv });
      const skip = mfaOptions.skip as (req: { method: string; headers: Record<string, string> }) => boolean;
      expect(skip({ method: "POST", headers: {} })).toBe(false);
    }
  });

  it("passes the rl:mfa: prefix to the Redis store when Redis is configured", () => {
    const { mfaOptions, redisStoreCalls } = loadCapturedRateLimit({
      nodeEnv: "production",
      redis: true,
    });
    expect(mfaOptions.store).toBeDefined();
    expect(redisStoreCalls.length).toBeGreaterThanOrEqual(1);
    const mfaStoreCall = redisStoreCalls.find((config) => config.prefix === "rl:mfa:");
    expect(mfaStoreCall).toBeDefined();
    expect(typeof mfaStoreCall?.sendCommand).toBe("function");
  });
});

describe("mfaRateLimiter — real middleware behavior", () => {
  const express = require("express");
  const request = require("supertest");

  function buildTestApp(limiter: unknown) {
    const app = express();
    app.get("/test", limiter, (_req: unknown, res: { json: (body: unknown) => void }) => {
      res.json({ ok: true });
    });
    return app;
  }

  it("production allows 10 requests then answers 429 with the MFA message and standard headers", async () => {
    const limiter = loadRealMfaLimiter("production");
    const app = buildTestApp(limiter);

    for (let i = 0; i < 10; i++) {
      const res = await request(app).get("/test");
      expect(res.status).toBe(200);
    }
    const blocked = await request(app).get("/test");
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: MFA_MESSAGE });
    expect(blocked.headers["ratelimit-limit"]).toBe("10");
    expect(blocked.headers["ratelimit-remaining"]).toBeDefined();
    expect(blocked.headers["ratelimit-reset"]).toBeDefined();
    expect(blocked.headers["x-ratelimit-limit"]).toBeUndefined();
  });

  it("development allows 100 requests then answers 429", async () => {
    const limiter = loadRealMfaLimiter("development");
    const app = buildTestApp(limiter);

    for (let i = 0; i < 100; i++) {
      const res = await request(app).get("/test");
      expect(res.status).toBe(200);
    }
    const blocked = await request(app).get("/test");
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: MFA_MESSAGE });
    expect(blocked.headers["ratelimit-limit"]).toBe("100");
  });

  it("E2E_RUN=1 with dev leaves requests unthrottled past the limit", async () => {
    const limiter = loadRealMfaLimiter("development", true);
    const app = buildTestApp(limiter);

    // More than the dev cap would need 101 requests; the skip predicate is
    // already asserted above, so 5 requests suffice to prove the live wiring.
    for (let i = 0; i < 5; i++) {
      const res = await request(app).get("/test");
      expect(res.status).toBe(200);
      expect(res.headers["ratelimit-limit"]).toBeUndefined();
    }
  });
});

describe("mfaRateLimiter — route mounts (D-15)", () => {
  it("is mounted as the first handler on all six MFA routes", () => {
    jest.resetModules();
    delete process.env.E2E_RUN;
    jest.dontMock("express-rate-limit");
    jest.dontMock("rate-limit-redis");
    jest.doMock("../utils/prisma", () => {
      const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
      return { __esModule: true, default: createMockPrisma().prisma };
    });
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
        NODE_ENV: "test",
        SERVER_PORT: 3000,
        SESSION_EXPIRY: 86400000,
        ALLOW_REGISTRATION: true,
      })),
    }));
    jest.doMock("../services/redisService", () => ({
      getRedis: jest.fn(() => null),
      isRedisAvailable: jest.fn(() => false),
    }));
    jest.doMock("../services/eventLogService", () => ({
      logEvent: jest.fn(async () => undefined),
    }));

    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { mfaRateLimiter } = require("../middleware/rateLimit");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const authRouter = require("../routes/auth").default;

    type RouteLayer = {
      route?: {
        path: string;
        methods: Record<string, boolean>;
        stack: Array<{ handle: unknown }>;
      };
    };
    const routerStack = (authRouter as { stack: RouteLayer[] }).stack;

    const mounts: Array<[string, string]> = [
      ["/mfa/verify", "post"],
      ["/mfa/status", "get"],
      ["/mfa/enroll/start", "post"],
      ["/mfa/enroll/confirm", "post"],
      ["/mfa/disable", "post"],
      ["/mfa/recovery-codes/regenerate", "post"],
    ];

    for (const [path, method] of mounts) {
      const layer = routerStack.find(
        (candidate) =>
          candidate.route?.path === path && candidate.route.methods[method] === true,
      );
      expect(layer).toBeDefined();
      const handlers = layer!.route!.stack.map((entry) => entry.handle);
      expect(handlers[0]).toBe(mfaRateLimiter);
    }
  });
});
