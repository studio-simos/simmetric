// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * TB-04 part 2 — the SaaS pricing surface is plugin-owned; the core keeps only
 * the fallback mounted inside mountCatchAlls.
 *
 * Every arm below pins one clause of that contract:
 *
 *  1. COMMUNITY PARITY. GET / PUT / GET summary answer 402 with the FROZEN
 *     license body. The assertion is `toEqual` on all three keys on purpose:
 *     the fallback reuses the SAME `requireFeature` middleware the deleted core
 *     router used, so any drift in wording, feature name or tier fails here.
 *  2. LICENSED WITHOUT PLUGIN. The same three requests answer the explicit
 *     501 `plugin_required` body — the documented behaviour change. A mute 404
 *     or a 402 would both fail.
 *  3. SHADOWING. A route registered BEFORE mountCatchAlls wins for its path,
 *     proving registration order is the ownership mechanism: a plugin that
 *     mounts at the prefix is registered first and shadows the fallback.
 *
 * No 401 arm: the fallback's first link is the real `authMiddleware`, the same
 * middleware the auth suite already pins. Duplicating that chain here would
 * test the auth middleware, not this stub.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

// Mirrors e2eHelpersGate.test.ts: createApp() only needs these env keys.
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

// rateLimit calls getRedis() at module scope (this file eagerly imports
// ../index), so the factory-created mock keeps it null.
jest.mock("../services/redisService", () => {
  const mockGetRedis = jest.fn();
  return {
    getRedis: mockGetRedis,
    isRedisAvailable: jest.fn(() => mockGetRedis() !== null),
  };
});

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/hybridSearchService", () => ({
  checkCollectorHealth: jest.fn().mockResolvedValue({ reachable: true }),
  hybridSearch: jest.fn(),
  multiWorkspaceHybridSearch: jest.fn(),
}));

// Both modules are mocked with a requireActual SPREAD so import-time route
// registration never receives `undefined` for the exports we do not override
// (notably `apiKeyMiddleware`). The overrides only satisfy the chain's
// contracts; the real chain order under test is auth → tenant → feature → admin.
jest.mock("../middleware/auth", () => ({
  ...jest.requireActual("../middleware/auth"),
  authMiddleware: (req: any, _res: any, next: any) => {
    req.userId = "u-admin";
    req.user = {
      id: "u-admin",
      roles: [{ role: { permissions: [{ permissionName: "admin:settings" }] } }],
    };
    next();
  },
}));

jest.mock("../middleware/tenantContext", () => ({
  ...jest.requireActual("../middleware/tenantContext"),
  tenantContextMiddleware: (req: any, _res: any, next: any) => {
    req.organizationId = "org-default";
    next();
  },
}));

import type { Express, RequestHandler } from "express";
import request from "supertest";
import { createApp, mountCatchAlls } from "../index";
import { isFeatureEnabled, getLicenseInfo } from "../services/licenseService";

const mockIsFeatureEnabled = isFeatureEnabled as jest.Mock;
const mockGetLicenseInfo = getLicenseInfo as jest.Mock;

const PREFIX = "/api/system/saas-pricing";

/**
 * Boot one app per test. Catch-alls are NEVER mounted implicitly: the caller
 * decides whether a shadowing route is registered in between, which is exactly
 * the ordering the plugin relies on in production.
 */
function buildApp(shadow?: RequestHandler): Express {
  const app = createApp();
  if (shadow) app.get(PREFIX, shadow);
  mountCatchAlls(app);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  // Community posture is the default; the licensed arm overrides it.
  mockIsFeatureEnabled.mockReturnValue(false);
  mockGetLicenseInfo.mockReturnValue({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true });
});

describe("Community parity — the frozen 402 (payload drift fails)", () => {
  it("GET, PUT and GET /summary all answer the exact three-key license body", async () => {
    const app = buildApp();
    const expected = {
      error: "This feature requires an Enterprise license",
      feature: "saas_pricing_markup",
      tier: "community",
    };

    const get = await request(app).get(PREFIX);
    expect(get.status).toBe(402);
    expect(get.body).toEqual(expected);

    const put = await request(app).put(PREFIX).send({ markupPercent: 10, fixedFeePerRequest: 0 });
    expect(put.status).toBe(402);
    expect(put.body).toEqual(expected);

    const summary = await request(app).get(`${PREFIX}/summary`);
    expect(summary.status).toBe(402);
    expect(summary.body).toEqual(expected);
  });
});

describe("Licensed without the plugin — explicit 501 plugin_required", () => {
  beforeEach(() => {
    mockIsFeatureEnabled.mockReturnValue(true);
    mockGetLicenseInfo.mockReturnValue({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true });
  });

  it("GET, PUT and GET /summary all answer the explicit plugin_required body", async () => {
    const app = buildApp();
    const expected = {
      error: "SaaS pricing is provided by the plugin",
      feature: "saas_pricing_markup",
      code: "plugin_required",
    };

    const get = await request(app).get(PREFIX);
    expect(get.status).toBe(501);
    expect(get.body).toEqual(expected);

    const put = await request(app).put(PREFIX).send({ markupPercent: 10, fixedFeePerRequest: 0 });
    expect(put.status).toBe(501);
    expect(put.body).toEqual(expected);

    const summary = await request(app).get(`${PREFIX}/summary`);
    expect(summary.status).toBe(501);
    expect(summary.body).toEqual(expected);
  });

  it("an unknown sub-path under the prefix is answered by the fallback too (never a mute 404)", async () => {
    const res = await request(buildApp()).delete(`${PREFIX}/anything`);
    expect(res.status).toBe(501);
    expect(res.body.code).toBe("plugin_required");
  });
});

describe("A plugin mount wins by registration order", () => {
  it("a route registered BEFORE mountCatchAlls shadows the fallback", async () => {
    // Licensed is the interesting posture: with the flag on, only ordering can
    // decide who answers, so the sentinel can only win if the fallback is
    // registered later.
    mockIsFeatureEnabled.mockReturnValue(true);
    mockGetLicenseInfo.mockReturnValue({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true });

    const app = buildApp((_req, res) => {
      res.json({ owner: "plugin" });
    });

    const res = await request(app).get(PREFIX);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ owner: "plugin" });
  });
});
