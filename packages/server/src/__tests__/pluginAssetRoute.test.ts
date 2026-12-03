// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-27y (TB-05) — the authenticated same-origin asset route.
 *
 * Pins the threat-register mitigations:
 *  - no credential → 401 (T-27y-02);
 *  - the cookie minted by the authenticated manifest response → 200 with
 *    PRIVATE same-origin caching headers only (no public/CDN header);
 *  - a forged/unsigned cookie → 401;
 *  - `..` and percent-encoded traversal → 404 with no read outside the
 *    registered directory (T-27y-01);
 *  - a missing file → 404;
 *  - each mount is prefix-scoped: prefix A cannot reach prefix B's files
 *    through a traversal path.
 *
 * Tenant dimension: plugin assets are instance-global CODE with no
 * tenant-owned data, so the tenant boundary is covered by the authentication
 * chain (cookie/Bearer) plus prefix scoping, not by a tenant filter — adding
 * one would require a tenant column the asset route has no reason to carry.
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

import {
  buildPluginContext,
  createPluginLoader,
  withFrontendManifest,
  __pluginResolver,
} from "../services/pluginLoaderCore";
import { installPluginAssetRoutes } from "../routes/pluginAssets";

const SECRET = "test-jwt-secret-for-unit-tests-32ch";
const ADMIN_USER = {
  roles: [{ role: { permissions: [{ permissionName: "admin:settings" }] } }],
};

const realResolve = __pluginResolver.resolve.bind(__pluginResolver);
const realLoad = __pluginResolver.load.bind(__pluginResolver);

let tempRoot: string;
let loader: { shutdown(budgetMs?: number): Promise<void> } | null = null;

function seedUser(req: any, _res: unknown, next: () => void) {
  req.userId = "u1";
  req.user = ADMIN_USER;
  next();
}

/** Mint the asset cookie exactly as production does, from the manifest path. */
async function mintCookie(app: Express): Promise<string> {
  const res = await request(app).get("/manifest");
  expect(res.status).toBe(200);
  const cookies = res.headers["set-cookie"] as unknown as string[];
  const minted = cookies?.find((cookie) => cookie.startsWith("plugin_assets="));
  expect(minted).toBeDefined();
  return minted.split(";")[0];
}

beforeEach(async () => {
  jest.clearAllMocks();
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;

  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tb05-assets-route-"));
  const dirA = path.join(tempRoot, "a");
  const dirB = path.join(tempRoot, "b");
  fs.mkdirSync(dirA);
  fs.mkdirSync(dirB);
  fs.writeFileSync(path.join(dirA, "hello.txt"), "hello-a");
  fs.writeFileSync(path.join(dirB, "other.txt"), "hello-b");
  fs.writeFileSync(path.join(tempRoot, "secret.txt"), "outside");

  loader = createPluginLoader({
    name: "assets",
    specifier: "stub-plugin",
    acceptedApiVersions: [3],
    buildContext: buildPluginContext,
  });

  __pluginResolver.resolve = jest.fn(() => "/fake/node_modules/stub-plugin/index.js");
  __pluginResolver.load = jest.fn(() => ({
    __esModule: true,
    default: {
      apiVersion: 3,
      register: (ctx: any) => {
        ctx.mountPluginAssets("/api/plugin-assets/a", dirA);
        ctx.mountPluginAssets("/api/plugin-assets/b", dirB);
        ctx.registerFrontendModule({
          id: "a-entry",
          pluginId: "stub-plugin",
          slot: "settings.section",
          moduleUrl: "/api/plugin-assets/a/hello.txt",
        });
      },
    },
  }));
  await loader.loadPlugin(express());
});

afterEach(async () => {
  await loader?.shutdown(1000);
  loader = null;
  fs.rmSync(tempRoot, { recursive: true, force: true });
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;
});

/** App with the manifest mint route + the installed asset routes. */
function buildApp(): Express {
  const app = express();
  app.use(cookieParser(SECRET));
  app.get("/manifest", seedUser, withFrontendManifest(), (_req, res) => {
    res.json({ modules: ["x"] });
  });
  installPluginAssetRoutes(app as Express);
  return app;
}

describe("TB-05 — asset route authentication", () => {
  it("returns 401 without any credential", async () => {
    const app = buildApp();
    const res = await request(app).get("/api/plugin-assets/a/hello.txt");
    expect(res.status).toBe(401);
  });

  it("serves a registered file with the minted cookie and private caching headers", async () => {
    const app = buildApp();
    const cookie = await mintCookie(app);

    const res = await request(app)
      .get("/api/plugin-assets/a/hello.txt")
      .set("Cookie", cookie);

    expect(res.status).toBe(200);
    expect(res.text).toBe("hello-a");
    expect(res.headers["cache-control"]).toBe("private, max-age=300");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["cache-control"]).not.toMatch(/public/i);
  });

  it("rejects a forged/unsigned cookie", async () => {
    const app = buildApp();
    const res = await request(app)
      .get("/api/plugin-assets/a/hello.txt")
      .set("Cookie", `plugin_assets=${encodeURIComponent(JSON.stringify({ u: "u1", e: 9999999999999 }))}`);
    expect(res.status).toBe(401);
  });
});

describe("TB-05 — asset route path safety", () => {
  it("rejects `..` and percent-encoded traversal with 404 and never reads outside", async () => {
    const app = buildApp();
    const cookie = await mintCookie(app);

    for (const url of [
      "/api/plugin-assets/a/..%2fsecret.txt",
      "/api/plugin-assets/a/%2e%2e%2fsecret.txt",
      "/api/plugin-assets/a/..%2f..%2fsecret.txt",
      "/api/plugin-assets/a/%2e%2e/secret.txt",
    ]) {
      const res = await request(app).get(url).set("Cookie", cookie);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain("outside");
    }
  });

  it("returns 404 for a missing file", async () => {
    const app = buildApp();
    const cookie = await mintCookie(app);
    const res = await request(app)
      .get("/api/plugin-assets/a/missing.txt")
      .set("Cookie", cookie);
    expect(res.status).toBe(404);
  });

  it("prefix A cannot reach prefix B's files through a traversal path", async () => {
    const app = buildApp();
    const cookie = await mintCookie(app);

    const viaA = await request(app)
      .get("/api/plugin-assets/a/..%2fb%2fother.txt")
      .set("Cookie", cookie);
    expect(viaA.status).toBe(404);
    expect(viaA.text).not.toContain("hello-b");

    // The file itself is reachable only through its own registered prefix.
    const viaB = await request(app)
      .get("/api/plugin-assets/b/other.txt")
      .set("Cookie", cookie);
    expect(viaB.status).toBe(200);
    expect(viaB.text).toBe("hello-b");
  });
});

describe("TB-05 — community build mounts nothing", () => {
  it("installPluginAssetRoutes is a no-op when no mount is registered", async () => {
    await loader?.shutdown(1000);
    loader = null;

    const app = express();
    installPluginAssetRoutes(app);
    const res = await request(app).get("/api/plugin-assets/a/hello.txt");
    // No route installed → Express's default 404 (not the route's 401).
    expect(res.status).toBe(404);
  });
});
