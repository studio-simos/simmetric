// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-27y (TB-05) — the optional `frontend` block on the modules
 * response, attached at the ONE protected mount seam.
 *
 * Pins the community byte-identity and the per-request filtering:
 *  - no registration → the body is the exact original object (NO `frontend`
 *    key) and NO Set-Cookie is emitted;
 *  - one visible entry → `modules` is byte-identical and `frontend` carries
 *    seamVersion 1 + the entry, with the signed HttpOnly path-scoped cookie;
 *  - permission-gated entries are omitted for a caller who lacks the
 *    permission and kept for an admin;
 *  - feature-gated entries follow `isFeatureEnabled`;
 *  - a moduleUrl outside every registered same-origin prefix is rejected and
 *    logged;
 *  - when everything is filtered the block is absent and no cookie is minted.
 *
 * The fake route uses a neutral path — the real manifest route belongs to the
 * private sibling and must not appear in community src (enterpriseModulesGuard).
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import request from "supertest";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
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

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  setLimitOverride: jest.fn(),
  clearLimitOverrides: jest.fn(),
}));

// The auth chain is exercised through the real authMiddleware; the tenant
// slot is not the subject of this suite (it has its own coverage) and would
// need a live membership, so it passes through.
jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../services/authService", () => {
  const actual = jest.requireActual("../services/authService");
  return {
    ...actual,
    verifyToken: jest.fn(() => ({ userId: "u1" })),
    getCachedUserWithRoles: jest.fn(async () => ({
      roles: [{ role: { permissions: [] } }],
    })),
    invalidateAuthCache: jest.fn(async () => undefined),
  };
});

import {
  buildPluginContext,
  createPluginLoader,
  __pluginResolver,
} from "../services/pluginLoaderCore";
import { isFeatureEnabled } from "../services/licenseService";
import { getCachedUserWithRoles } from "../services/authService";
import { logger } from "../utils/logger";

const ADMIN_USER = {
  roles: [{ role: { permissions: [{ permissionName: "admin:settings" }] } }],
};

const realResolve = __pluginResolver.resolve.bind(__pluginResolver);
const realLoad = __pluginResolver.load.bind(__pluginResolver);

/** Registrations the stub plugin installs on the NEXT load. */
let pendingEntries: Array<Record<string, unknown>> = [];
let pendingMount: { prefix: string; dir: string } | null = null;
/** Loaders created by this suite — drained between tests (module-level registry). */
const createdLoaders: Array<{ shutdown(budgetMs?: number): Promise<void> }> = [];

function installStubPlugin() {
  __pluginResolver.resolve = jest.fn(() => "/fake/node_modules/stub-plugin/index.js");
  __pluginResolver.load = jest.fn(() => ({
    __esModule: true,
    default: {
      apiVersion: 3,
      register: (ctx: any) => {
        for (const entry of pendingEntries) ctx.registerFrontendModule(entry);
        if (pendingMount) ctx.mountPluginAssets(pendingMount.prefix, pendingMount.dir);
        const router = express.Router();
        router.get("/", (_req: unknown, res: any) => res.json({ modules: ["x"] }));
        ctx.mountProtected("/api/plugin-manifest-probe", router);
      },
    },
  }));
}

async function buildApp(entries: Array<Record<string, unknown>>, dir: string): Promise<Express> {
  pendingEntries = entries;
  pendingMount = entries.length > 0 ? { prefix: "/api/plugin-assets/stub", dir } : null;

  const app = express();
  // `req.secure` must be controllable from the request (the production
  // deployment configures `trust proxy` the same way when it sits behind TLS).
  app.set("trust proxy", true);
  app.use(cookieParser("test-jwt-secret-for-unit-tests-32ch"));

  const loader = createPluginLoader({
    name: "manifest",
    specifier: "stub-plugin",
    acceptedApiVersions: [3],
    buildContext: buildPluginContext,
  });
  installStubPlugin();
  await loader.loadPlugin(app);
  createdLoaders.push(loader);
  return app;
}

describe("TB-05 — modules response decorator", () => {
  let tempDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    pendingEntries = [];
    pendingMount = null;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tb05-manifest-"));
    fs.writeFileSync(path.join(tempDir, "entry.js"), "export default 1;");
  });

  afterEach(async () => {
    for (const loader of createdLoaders.splice(0)) {
      await loader.shutdown(1000);
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
    __pluginResolver.resolve = realResolve;
    __pluginResolver.load = realLoad;
  });

  it("no registration → the exact original body (no frontend key) and no Set-Cookie", async () => {
    const app = await buildApp([], tempDir);
    const res = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ modules: ["x"] });
    expect(res.body).not.toHaveProperty("frontend");
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("one visible entry → modules byte-identical, frontend block present, cookie minted", async () => {
    const app = await buildApp(
      [{ id: "pricing", pluginId: "stub-plugin", slot: "settings.section", moduleUrl: "/api/plugin-assets/stub/entry.js" }],
      tempDir,
    );
    (getCachedUserWithRoles as jest.Mock).mockResolvedValue(ADMIN_USER);

    const res = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");

    expect(res.status).toBe(200);
    expect(res.body.modules).toEqual(["x"]);
    expect(res.body.frontend).toEqual({
      seamVersion: 1,
      assetsBase: "/api/plugin-assets",
      modules: [
        {
          id: "pricing",
          pluginId: "stub-plugin",
          slot: "settings.section",
          moduleUrl: "/api/plugin-assets/stub/entry.js",
        },
      ],
    });

    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(cookies).toBeDefined();
    const assetCookie = cookies.find((cookie) => cookie.startsWith("plugin_assets="));
    expect(assetCookie).toBeDefined();
    expect(assetCookie).toMatch(/Path=\/api\/plugin-assets/i);
    expect(assetCookie).toMatch(/HttpOnly/i);
  });

  it("round-trips an optional breadcrumbParent through buildFrontendManifest", async () => {
    const breadcrumbParent = {
      routePath: "/saas-admin",
      labels: { en: "Admin dashboard" },
    };
    const app = await buildApp(
      [
        {
          id: "saas-members",
          pluginId: "stub-plugin",
          slot: "app.route",
          moduleUrl: "/api/plugin-assets/stub/entry.js",
          routePath: "/saas-members",
          breadcrumbParent,
        },
      ],
      tempDir,
    );
    (getCachedUserWithRoles as jest.Mock).mockResolvedValue(ADMIN_USER);

    const res = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");

    expect(res.status).toBe(200);
    expect(res.body.frontend.modules).toHaveLength(1);
    expect(res.body.frontend.modules[0].breadcrumbParent).toEqual(breadcrumbParent);
  });

  it("sets Cookie Secure only when the request itself arrived over TLS", async () => {
    const app = await buildApp(
      [{ id: "pricing", pluginId: "stub-plugin", slot: "settings.section", moduleUrl: "/api/plugin-assets/stub/entry.js" }],
      tempDir,
    );
    (getCachedUserWithRoles as jest.Mock).mockResolvedValue(ADMIN_USER);

    const tls = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token")
      .set("X-Forwarded-Proto", "https");
    const tlsCookie = (tls.headers["set-cookie"] as unknown as string[]).find((cookie) =>
      cookie.startsWith("plugin_assets="),
    );
    expect(tlsCookie).toMatch(/; Secure/i);

    const plain = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");
    const plainCookie = (plain.headers["set-cookie"] as unknown as string[]).find((cookie) =>
      cookie.startsWith("plugin_assets="),
    );
    expect(plainCookie).toBeDefined();
    expect(plainCookie).not.toMatch(/; Secure/i);
  });

  it("omits an entry whose permission the caller lacks, and keeps it for an admin", async () => {
    const app = await buildApp(
      [
        {
          id: "pricing",
          pluginId: "stub-plugin",
          slot: "settings.section",
          moduleUrl: "/api/plugin-assets/stub/entry.js",
          permission: "admin:settings",
        },
      ],
      tempDir,
    );

    // Non-admin caller: everything filtered → no block, no cookie.
    (getCachedUserWithRoles as jest.Mock).mockResolvedValue({
      roles: [{ role: { permissions: [] } }],
    });
    const filtered = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");
    expect(filtered.status).toBe(200);
    expect(filtered.body).toEqual({ modules: ["x"] });
    expect(filtered.headers["set-cookie"]).toBeUndefined();

    // Admin caller: the entry survives.
    (getCachedUserWithRoles as jest.Mock).mockResolvedValue(ADMIN_USER);
    const admin = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");
    expect(admin.body.frontend.modules.map((entry: { id: string }) => entry.id)).toEqual(["pricing"]);
  });

  it("follows isFeatureEnabled for a feature-gated entry", async () => {
    const app = await buildApp(
      [
        {
          id: "pricing",
          pluginId: "stub-plugin",
          slot: "settings.section",
          moduleUrl: "/api/plugin-assets/stub/entry.js",
          feature: "saas_pricing_markup",
        },
      ],
      tempDir,
    );
    (getCachedUserWithRoles as jest.Mock).mockResolvedValue(ADMIN_USER);

    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    const disabled = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");
    expect(disabled.body).toEqual({ modules: ["x"] });

    (isFeatureEnabled as jest.Mock).mockReturnValue(true);
    const enabled = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");
    expect(enabled.body.frontend.modules[0].id).toBe("pricing");
    expect(isFeatureEnabled).toHaveBeenCalledWith("saas_pricing_markup");
  });

  it("rejects a moduleUrl outside every registered same-origin prefix and logs it", async () => {
    const app = await buildApp(
      [
        {
          id: "external",
          pluginId: "stub-plugin",
          slot: "settings.section",
          moduleUrl: "/somewhere/else/entry.js",
        },
        {
          id: "other-origin",
          pluginId: "stub-plugin",
          slot: "settings.section",
          moduleUrl: "https://cdn.example/entry.js",
        },
      ],
      tempDir,
    );
    (getCachedUserWithRoles as jest.Mock).mockResolvedValue(ADMIN_USER);

    const res = await request(app)
      .get("/api/plugin-manifest-probe")
      .set("Authorization", "Bearer token");

    expect(res.body).toEqual({ modules: ["x"] });
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("not under a registered same-origin prefix"),
      expect.objectContaining({ actorId: "u1" }),
    );
  });
});
