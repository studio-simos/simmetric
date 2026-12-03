// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-27y (TB-05) — per-loader frontend registry.
 *
 * Pins the approved registration semantics:
 *  - registerFrontendModule records an entry and returns an idempotent
 *    disposer that removes exactly that entry;
 *  - a duplicate id WITHIN one plugin replaces the previous entry;
 *  - a duplicate id ACROSS plugins keeps the first loader's entry and warns;
 *  - the aggregate order is `order` ascending with an `id` tie-break;
 *  - mountPluginAssets accepts only `/api/plugin-assets/<namespace>`, rejects
 *    traversal-ish prefixes / duplicates / non-directories, and records the
 *    resolved directory;
 *  - loader shutdown drains both new slices;
 *  - a plugin that calls neither optional member still registers.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express, { type Express } from "express";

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
  isFeatureEnabled: jest.fn(() => false),
  setLimitOverride: jest.fn(),
  clearLimitOverrides: jest.fn(),
}));

import {
  buildPluginContext,
  collectFrontendRegistrations,
  collectAssetMounts,
  createPluginLoader,
  __pluginResolver,
  type PluginRegistries,
} from "../services/pluginLoaderCore";
import { logger } from "../utils/logger";

function freshRegistries(): PluginRegistries {
  return {
    schedulers: new Map(),
    shutdownCallbacks: [],
    upgradeRoutes: [],
    frontendModules: new Map(),
    assetMounts: new Map(),
  };
}

const realResolve = __pluginResolver.resolve.bind(__pluginResolver);
const realLoad = __pluginResolver.load.bind(__pluginResolver);

afterEach(() => {
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;
});

/** Inject a stub plugin package through the two-step resolver seam. */
function installStubPlugin(plugin: { apiVersion?: number; register: (ctx: unknown) => void | Promise<void> }) {
  __pluginResolver.resolve = jest.fn(() => "/fake/node_modules/stub-plugin/index.js");
  __pluginResolver.load = jest.fn(() => ({ __esModule: true, default: plugin }));
}

function makeEntry(overrides: Record<string, unknown> = {}) {
  return {
    id: "entry-default",
    pluginId: "stub-plugin",
    slot: "settings.section",
    moduleUrl: "/api/plugin-assets/stub/entry.js",
    ...overrides,
  };
}

describe("registerFrontendModule — one plugin, one loader", () => {
  it("registers an entry and the disposer removes exactly it and is idempotent", () => {
    const registries = freshRegistries();
    const ctx = buildPluginContext(express() as Express, registries);

    const dispose = ctx.registerFrontendModule!(makeEntry({ id: "a" }));
    expect(registries.frontendModules.has("a")).toBe(true);

    dispose();
    expect(registries.frontendModules.has("a")).toBe(false);
    dispose(); // second call — no throw, no effect
    expect(registries.frontendModules.size).toBe(0);
  });

  it("a duplicate id within one plugin replaces the previous entry (size unchanged)", () => {
    const registries = freshRegistries();
    const ctx = buildPluginContext(express() as Express, registries);

    ctx.registerFrontendModule!(makeEntry({ id: "dup", order: 1 }));
    ctx.registerFrontendModule!(makeEntry({ id: "dup", order: 2 }));

    expect(registries.frontendModules.size).toBe(1);
    expect(registries.frontendModules.get("dup")?.order).toBe(2);
  });

  it("a stale disposer (replaced entry) is a no-op; the current one removes the entry", () => {
    const registries = freshRegistries();
    const ctx = buildPluginContext(express() as Express, registries);

    const disposeFirst = ctx.registerFrontendModule!(makeEntry({ id: "dup", order: 1 }));
    const disposeSecond = ctx.registerFrontendModule!(makeEntry({ id: "dup", order: 2 }));

    disposeFirst();
    expect(registries.frontendModules.has("dup")).toBe(true);

    disposeSecond();
    expect(registries.frontendModules.has("dup")).toBe(false);
  });

  it("rejects an invalid entry shape (unknown slot, bad app.route routePath)", () => {
    const registries = freshRegistries();
    const ctx = buildPluginContext(express() as Express, registries);

    expect(() => ctx.registerFrontendModule!(makeEntry({ slot: "nope" }))).toThrow(/unknown slot/);
    expect(() =>
      ctx.registerFrontendModule!(makeEntry({ slot: "app.route" })),
    ).toThrow(/routePath/);
    expect(registries.frontendModules.size).toBe(0);
  });
});

describe("mountPluginAssets — prefix ownership and directory validation", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tb05-assets-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("records the resolved directory for a namespaced prefix", () => {
    const registries = freshRegistries();
    const ctx = buildPluginContext(express() as Express, registries);

    ctx.mountPluginAssets!("/api/plugin-assets/stub", tempDir);
    expect(registries.assetMounts.get("/api/plugin-assets/stub")).toBe(path.resolve(tempDir));
  });

  it("rejects a prefix outside the asset base, traversal, double slash, trailing slash", () => {
    const registries = freshRegistries();
    const ctx = buildPluginContext(express() as Express, registries);

    for (const prefix of [
      "/assets/stub",
      "/api/plugin-assets/../etc",
      "/api/plugin-assets/stub//x",
      "/api/plugin-assets/stub/",
      "/api/plugin-assets/Stub",
    ]) {
      expect(() => ctx.mountPluginAssets!(prefix, tempDir)).toThrow(/prefix must match/);
    }
  });

  it("rejects a duplicate prefix and a missing/non-directory target", () => {
    const registries = freshRegistries();
    const ctx = buildPluginContext(express() as Express, registries);
    const filePath = path.join(tempDir, "file.txt");
    fs.writeFileSync(filePath, "x");

    ctx.mountPluginAssets!("/api/plugin-assets/stub", tempDir);
    expect(() => ctx.mountPluginAssets!("/api/plugin-assets/stub", tempDir)).toThrow(/already registered/);
    expect(() => ctx.mountPluginAssets!("/api/plugin-assets/other", filePath)).toThrow(/not a directory/);
    expect(() => ctx.mountPluginAssets!("/api/plugin-assets/other", path.join(tempDir, "missing"))).toThrow(
      /directory not found/,
    );
  });
});

describe("cross-loader aggregation", () => {
  it("keeps the first loader's entry and warns once for a duplicate id", async () => {
    const first = createPluginLoader({
      name: "first",
      specifier: "stub-plugin",
      acceptedApiVersions: [3],
      buildContext: buildPluginContext,
    });
    const second = createPluginLoader({
      name: "second",
      specifier: "stub-plugin",
      acceptedApiVersions: [3],
      buildContext: buildPluginContext,
    });

    installStubPlugin({
      apiVersion: 3,
      register: (ctx: any) => {
        ctx.registerFrontendModule(makeEntry({ id: "shared-id", order: 1, pluginId: "first" }));
      },
    });
    await first.loadPlugin(express() as Express);

    installStubPlugin({
      apiVersion: 3,
      register: (ctx: any) => {
        ctx.registerFrontendModule(makeEntry({ id: "shared-id", order: 9, pluginId: "second" }));
      },
    });
    await second.loadPlugin(express() as Express);

    const aggregate = collectFrontendRegistrations().filter((entry) => entry.id === "shared-id");
    expect(aggregate).toHaveLength(1);
    expect(aggregate[0].pluginId).toBe("first");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("duplicate frontend module id"),
      expect.objectContaining({ id: "shared-id", ignoredPluginId: "second" }),
    );

    await first.shutdown(1000);
    await second.shutdown(1000);
  });

  it("orders the aggregate by order ascending, then by id", async () => {
    const loader = createPluginLoader({
      name: "ordering",
      specifier: "stub-plugin",
      acceptedApiVersions: [3],
      buildContext: buildPluginContext,
    });

    installStubPlugin({
      apiVersion: 3,
      register: (ctx: any) => {
        ctx.registerFrontendModule(makeEntry({ id: "ord-c", order: 5 }));
        ctx.registerFrontendModule(makeEntry({ id: "ord-b", order: 2 }));
        ctx.registerFrontendModule(makeEntry({ id: "ord-a", order: 2 }));
        ctx.registerFrontendModule(makeEntry({ id: "ord-d" })); // order defaults to 0
      },
    });
    await loader.loadPlugin(express() as Express);

    const ids = collectFrontendRegistrations()
      .filter((entry) => entry.id.startsWith("ord-"))
      .map((entry) => entry.id);
    expect(ids).toEqual(["ord-d", "ord-a", "ord-b", "ord-c"]);

    await loader.shutdown(1000);
  });

  it("shutdown drains the frontend registrations and the asset mounts", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tb05-drain-"));
    const loader = createPluginLoader({
      name: "drain",
      specifier: "stub-plugin",
      acceptedApiVersions: [3],
      buildContext: buildPluginContext,
    });

    installStubPlugin({
      apiVersion: 3,
      register: (ctx: any) => {
        ctx.registerFrontendModule(makeEntry({ id: "drain-entry" }));
        ctx.mountPluginAssets("/api/plugin-assets/drain", tempDir);
      },
    });
    await loader.loadPlugin(express() as Express);

    expect(loader.getFrontendModules()).toHaveLength(1);
    expect(loader.getAssetMounts().size).toBe(1);

    await loader.shutdown(1000);

    expect(loader.getFrontendModules()).toHaveLength(0);
    expect(loader.getAssetMounts().size).toBe(0);
    expect(collectAssetMounts().has("/api/plugin-assets/drain")).toBe(false);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("a plugin that calls neither optional member still registers (additive posture)", async () => {
    const loader = createPluginLoader({
      name: "plain",
      specifier: "stub-plugin",
      acceptedApiVersions: [3],
      buildContext: buildPluginContext,
    });
    installStubPlugin({ apiVersion: 3, register: () => undefined });

    await expect(loader.loadPlugin(express() as Express)).resolves.toBeUndefined();
    expect(loader.getFrontendModules()).toHaveLength(0);
    expect(loader.getAssetMounts().size).toBe(0);
    await loader.shutdown(1000);
  });
});
