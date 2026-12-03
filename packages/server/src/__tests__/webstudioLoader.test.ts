// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 2 (CORE-02) — webstudioLoader unit tests.
 *
 * The fourth facade is `saasLoader.ts` with different parameterized fields, so
 * this suite is the twin of `saasLoader.test.ts`:
 *  1. Community no-op: `@simmetric-chat/web-studio` not installed →
 *     logger.info with "community" + "no-op" + reason MODULE_NOT_FOUND,
 *     register NOT called, NO error logged.
 *  2. Broken install: resolve OK but load throws → logger.error +
 *     process.exit(1); MUST NOT log the community no-op.
 *  3. Missing/invalid register → exit(1).
 *  4. Version guard, both directions: an apiVersion 2 plugin AND an
 *     apiVersion 1 plugin handed to the webstudio loader → exit(1) with
 *     expected "3". The acceptance list is exactly [3] — never API_VERSION.
 *  5. Register-throw → exit(1) BEFORE loadPlugin resolves.
 *  6. Success path (apiVersion 3): the ctx is `buildPluginContext(app)` PLUS
 *     `registerUpgradeHandler` and `registerSkill`, member-for-member, with
 *     the core identity anchors.
 *  7. The registered upgrade route lands in the OWNING loader's bundle (read
 *     through `collectUpgradeRoutes()` — the facade does not export its
 *     loader instance) and its disposer removes exactly that route.
 *
 * Mock strategy replicates `saasLoader.test.ts` WHOLESALE —
 * resolver-override on the `__pluginResolver` seam, NEVER env vars.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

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
    ALLOW_REGISTRATION: true,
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
  initLicense: jest.fn(() => ({
    tier: "enterprise",
    licensee: "Acme Corp",
    expiresAt: null,
    features: {},
    valid: true,
  })),
  getLicenseInfo: jest.fn(() => ({
    tier: "enterprise",
    licensee: "Acme Corp",
    expiresAt: null,
    features: {},
    valid: true,
  })),
  // quick 261026-1yv (decision 3A): the loader now reads the tier flag before
  // touching the resolver. Default TRUE here so every pre-existing scenario
  // (community no-op, broken install, version guard, register throw, success,
  // upgrade route) keeps exercising the path it was written for; the
  // flag-off describe below drives it to false explicitly.
  isFeatureEnabled: jest.fn(() => true),
  setLimitOverride: jest.fn(),
}));

jest.mock("../middleware/license", () => ({
  setQuotaEnforcer: jest.fn(),
  requireFeature: jest.fn(),
  requireFeatureLimit: jest.fn(),
}));

jest.mock("../services/eventLogService", () => ({
  setAuditLogDelegate: jest.fn(),
}));

jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  registerConfigKeyValidator: jest.fn(),
}));

import { logger } from "../utils/logger";
import type { Express } from "express";
import {
  loadWebStudioPlugin,
  __pluginResolver,
  WEBSTUDIO_TEARDOWN_BUDGET_MS,
} from "../services/webstudioLoader";
import {
  buildPluginContext,
  collectUpgradeRoutes,
} from "../services/pluginLoaderCore";
import {
  attachUpgradeDispatcher,
  detachUpgradeDispatcher,
} from "../services/upgradeDispatcher";
import { isFeatureEnabled } from "../services/licenseService";

type PluginShape = {
  apiVersion: number;
  register?: jest.Mock;
};

const fakeApp = { use: jest.fn() } as unknown as Express;

/** The two v3 members added on top of the shared PluginContext surface. */
const V3_MEMBERS = ["registerUpgradeHandler", "registerSkill"] as const;

/** Save the real resolver so each test can restore it. */
const realResolve = __pluginResolver.resolve.bind(__pluginResolver);
const realLoad = __pluginResolver.load.bind(__pluginResolver);

beforeEach(() => {
  jest.clearAllMocks();
  // quick 261026-1yv: the tier flag defaults ON for the pre-existing
  // scenarios. Set explicitly (not only in the module factory) so a previous
  // flag-off test can never leak its return value into the next scenario.
  (isFeatureEnabled as jest.Mock).mockReturnValue(true);
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;
});

afterEach(() => {
  jest.restoreAllMocks();
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;
});

/** Mock process.exit to throw (so we can catch it and assert it was called). */
function mockProcessExit(): jest.SpyInstance {
  return jest
    .spyOn(process, "exit")
    .mockImplementation((() => {
      throw new Error("__PROCESS_EXIT__");
    }) as unknown as (code?: number) => never);
}

/** Simulate "package not installed" — resolve throws MODULE_NOT_FOUND. */
function mockResolveNotFound(): void {
  __pluginResolver.resolve = jest.fn(() => {
    const err = new Error("Cannot find module '@simmetric-chat/web-studio'");
    (err as { code?: string }).code = "MODULE_NOT_FOUND";
    throw err;
  });
}

/** Simulate a successfully-installed plugin package. */
function mockResolveAndLoad(plugin: PluginShape): void {
  const fakePath = "/fake/node_modules/@simmetric-chat/web-studio/index.js";
  __pluginResolver.resolve = jest.fn(() => fakePath);
  __pluginResolver.load = jest.fn(() => ({
    __esModule: true,
    default: plugin,
  }));
}

describe("webstudioLoader — the teardown slice constant (CORE-02, D-05)", () => {
  it("exposes a 1 s slice of the core's 5 s teardown cap", () => {
    expect(WEBSTUDIO_TEARDOWN_BUDGET_MS).toBe(1000);
  });
});

describe("webstudioLoader — community no-op (CORE-02)", () => {
  it("logs info 'community' + 'no-op' with reason MODULE_NOT_FOUND and does NOT call register when package is absent", async () => {
    mockResolveNotFound();
    // WR-10: observe the function the HARNESS would call. The previous local
    // `jest.fn()` was never handed to the loader (resolve throws before load),
    // so `not.toHaveBeenCalled()` could not fail. The resolver's load arm and
    // the aggregate route list are both real observables.
    const loadSpy = jest.fn();
    __pluginResolver.load = loadSpy;
    const routesBefore = collectUpgradeRoutes().length;

    await loadWebStudioPlugin(fakeApp);

    expect(logger.info).toHaveBeenCalledWith(
      expect.stringMatching(/community/i),
      expect.objectContaining({ reason: "MODULE_NOT_FOUND" }),
    );
    // The info message must ALSO contain "no-op".
    const infoCalls = (logger.info as jest.Mock).mock.calls;
    const communityNoOpCall = infoCalls.find(
      (c) => typeof c[0] === "string" && /community/i.test(c[0]) && /no-op/.test(c[0]),
    );
    expect(communityNoOpCall).toBeDefined();
    expect(logger.error).not.toHaveBeenCalled();
    // A community no-op loads nothing and registers no upgrade route.
    expect(loadSpy).not.toHaveBeenCalled();
    expect(collectUpgradeRoutes()).toHaveLength(routesBefore);
  });
});

describe("webstudioLoader — tier flag gate (quick 261026-1yv, decision 3A)", () => {
  it("flag false + package installed → info tier-flag message, no resolve/load/register, no exit, no new upgrade route", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    const exitSpy = mockProcessExit();
    const resolveSpy = jest.fn();
    const loadSpy = jest.fn();
    const register = jest.fn();
    // Both seams ARE installed: the skip must come from the flag, not from a
    // missing package.
    __pluginResolver.resolve = resolveSpy;
    __pluginResolver.load = loadSpy;
    const routesBefore = collectUpgradeRoutes().length;

    await loadWebStudioPlugin(fakeApp);

    expect(isFeatureEnabled).toHaveBeenCalledWith("web_studio_enabled");
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringMatching(/tier flag/i),
      expect.objectContaining({ feature: "web_studio_enabled" }),
    );
    // Distinct from the shared loader's community no-op wording.
    const infoCalls = (logger.info as jest.Mock).mock.calls;
    const tierCall = infoCalls.find(
      (c) => typeof c[0] === "string" && /tier flag/i.test(c[0]),
    );
    expect(tierCall).toBeDefined();
    expect(tierCall![0]).not.toMatch(/community|no-op/i);
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(loadSpy).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(exitSpy).not.toHaveBeenCalled();
    expect(collectUpgradeRoutes()).toHaveLength(routesBefore);
  });

  it("flag false + package absent → the tier-flag message, NOT the MODULE_NOT_FOUND community no-op", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(false);
    mockResolveNotFound();

    await loadWebStudioPlugin(fakeApp);

    expect(logger.info).toHaveBeenCalledWith(
      expect.stringMatching(/tier flag/i),
      expect.objectContaining({ feature: "web_studio_enabled" }),
    );
    const infoCalls = (logger.info as jest.Mock).mock.calls;
    const communityCall = infoCalls.find(
      (c) => typeof c[0] === "string" && /community/i.test(c[0]),
    );
    expect(communityCall).toBeUndefined();
    expect(
      infoCalls.some(
        (c) =>
          typeof c[1] === "object" &&
          c[1] !== null &&
          (c[1] as { reason?: string }).reason === "MODULE_NOT_FOUND",
      ),
    ).toBe(false);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("flag true + package absent → the pre-existing community no-op behavior is unchanged", async () => {
    (isFeatureEnabled as jest.Mock).mockReturnValue(true);
    mockResolveNotFound();
    const loadSpy = jest.fn();
    __pluginResolver.load = loadSpy;

    await loadWebStudioPlugin(fakeApp);

    expect(logger.info).toHaveBeenCalledWith(
      expect.stringMatching(/community/i),
      expect.objectContaining({ reason: "MODULE_NOT_FOUND" }),
    );
    // No tier-flag message on the flag-on path.
    expect(
      (logger.info as jest.Mock).mock.calls.some(
        (c) => typeof c[0] === "string" && /tier flag/i.test(c[0]),
      ),
    ).toBe(false);
    expect(loadSpy).not.toHaveBeenCalled();
  });
});

describe("webstudioLoader — broken install (fail-loud)", () => {
  it("load throws (ERR_REQUIRE_ESM) → logger.error + process.exit(1), NOT community no-op", async () => {
    const exitSpy = mockProcessExit();
    // resolve succeeds (package is "installed"), but load throws.
    __pluginResolver.resolve = jest.fn(() => "/fake/path/webstudio.js");
    __pluginResolver.load = jest.fn(() => {
      throw new Error("ERR_REQUIRE_ESM");
    });

    await expect(loadWebStudioPlugin(fakeApp)).rejects.toThrow("__PROCESS_EXIT__");
    expect(logger.error).toHaveBeenCalledWith(
      "[webstudio] Web Studio package found but failed to load",
      expect.objectContaining({ error: "ERR_REQUIRE_ESM" }),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    // Must NOT have logged the community no-op.
    const infoCalls = (logger.info as jest.Mock).mock.calls;
    const communityCall = infoCalls.find(
      (c) => typeof c[0] === "string" && /community/.test(c[0]),
    );
    expect(communityCall).toBeUndefined();
  });

  it("missing/invalid register → exit(1) with the 'missing register' error (fail-loud)", async () => {
    const exitSpy = mockProcessExit();
    // A module that exports NO plugin (empty object) — register missing.
    mockResolveAndLoad({ apiVersion: 3 });

    await expect(loadWebStudioPlugin(fakeApp)).rejects.toThrow("__PROCESS_EXIT__");
    expect(logger.error).toHaveBeenCalledWith(
      "[webstudio] Web Studio package did not export a valid plugin (missing register)",
      {},
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

describe("webstudioLoader — per-loader apiVersion acceptance (v3 guard, both directions)", () => {
  it("an apiVersion 2 plugin handed to the webstudio loader → exit(1) with expected '3'", async () => {
    const exitSpy = mockProcessExit();
    const register = jest.fn();
    mockResolveAndLoad({ apiVersion: 2, register });

    await expect(loadWebStudioPlugin(fakeApp)).rejects.toThrow("__PROCESS_EXIT__");
    expect(logger.error).toHaveBeenCalledWith(
      "[webstudio] API version mismatch",
      expect.objectContaining({ expected: "3", got: 2 }),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(register).not.toHaveBeenCalled();
  });

  it("an apiVersion 1 plugin → exit(1) with expected '3' (acceptance list is exactly [3])", async () => {
    const exitSpy = mockProcessExit();
    mockResolveAndLoad({ apiVersion: 1, register: jest.fn() });

    await expect(loadWebStudioPlugin(fakeApp)).rejects.toThrow("__PROCESS_EXIT__");
    expect(logger.error).toHaveBeenCalledWith(
      "[webstudio] API version mismatch",
      expect.objectContaining({ expected: "3", got: 1 }),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

describe("webstudioLoader — register throws (fail-loud)", () => {
  it("register throws → '[webstudio] Plugin registration failed' + process.exit(1) BEFORE loadPlugin resolves", async () => {
    const exitSpy = mockProcessExit();
    mockResolveAndLoad({
      apiVersion: 3,
      register: jest.fn(() => {
        throw new Error("boom");
      }),
    });

    await expect(loadWebStudioPlugin(fakeApp)).rejects.toThrow("__PROCESS_EXIT__");
    expect(logger.error).toHaveBeenCalledWith(
      "[webstudio] Plugin registration failed",
      expect.objectContaining({ error: "boom" }),
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});

describe("webstudioLoader — success path (apiVersion 3, ctx parity)", () => {
  it("logs success and register receives the FULL shared surface + the two v3 members", async () => {
    const register = jest.fn();
    mockResolveAndLoad({ apiVersion: 3, register });

    await loadWebStudioPlugin(fakeApp);

    expect(register).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith("[webstudio] Plugin registered successfully");
    expect(logger.error).not.toHaveBeenCalled();

    const webstudioCtx = register.mock.calls[0]![0] as Record<string, unknown>;
    // Parity baseline: the shared ctx factory output.
    const baseCtx = buildPluginContext(fakeApp) as unknown as Record<string, unknown>;

    // 1. EVERY shared-surface member is present with the same runtime type.
    const baseKeys = Object.keys(baseCtx).sort();
    const webstudioKeys = Object.keys(webstudioCtx).sort();
    const sharedKeys = webstudioKeys.filter(
      (k) => !(V3_MEMBERS as readonly string[]).includes(k),
    );
    expect(sharedKeys).toEqual(baseKeys);
    for (const key of baseKeys) {
      expect(typeof webstudioCtx[key]).toBe(typeof baseCtx[key]);
    }

    // 2. The two v3 members are present and callable.
    for (const member of V3_MEMBERS) {
      expect(typeof webstudioCtx[member]).toBe("function");
    }

    // 3. Core identity anchors.
    expect(webstudioCtx.app).toBe(fakeApp);
    expect(webstudioCtx.logger).toBe(logger);
  });
});

describe("webstudioLoader — upgrade route registration (CORE-01 seam reachability)", () => {
  it("registers a /webstudio/preview/ route in the owning loader's bundle and the disposer removes it", async () => {
    const handler = jest.fn();
    let dispose: (() => void) | undefined;

    mockResolveAndLoad({
      apiVersion: 3,
      register: jest.fn((ctx: { registerUpgradeHandler: (m: unknown, h: unknown) => () => void }) => {
        dispose = ctx.registerUpgradeHandler("/webstudio/preview/", handler);
      }),
    });

    await loadWebStudioPlugin(fakeApp);

    // The facade does not export its loader instance: read the aggregate the
    // boot sequencer reads. Compare by route IDENTITY, never by array length —
    // `allLoaders` is module-level and other suites in this file may register.
    const findRoute = () =>
      collectUpgradeRoutes().find((r) => r.match === "/webstudio/preview/");
    expect(findRoute()).toBeDefined();
    expect(findRoute()!.handler).toBe(handler);

    expect(typeof dispose).toBe("function");
    dispose!();

    expect(findRoute()).toBeUndefined();
  });

  // WR-04: the registry assertion above cannot see the divergence that
  // matters — the dispatcher used to close over a snapshot array, so
  // `dispose()` unsubscribed nothing. Drive the real dispatcher.
  it("the disposer removes the route from the attached DISPATCHER, not just the registry", async () => {
    const handler = jest.fn(() => true);
    let dispose: (() => void) | undefined;

    mockResolveAndLoad({
      apiVersion: 3,
      register: jest.fn(
        (ctx: { registerUpgradeHandler: (m: unknown, h: unknown) => () => void }) => {
          dispose = ctx.registerUpgradeHandler(
            "/webstudio/wr04-preview/",
            handler,
          );
        },
      ),
    });

    await loadWebStudioPlugin(fakeApp);

    // Minimal Server stand-in: `attachUpgradeDispatcher` only needs
    // on/off for the listener it owns.
    const listeners: Array<(req: unknown, socket: unknown, head: Buffer) => void> = [];
    const fakeServer = {
      on: jest.fn((_event: string, listener: never) => {
        listeners.push(listener);
      }),
      off: jest.fn((_event: string, listener: never) => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      }),
    };

    try {
      // The BOOT wiring: a resolver, never a snapshot.
      attachUpgradeDispatcher(
        fakeServer as never,
        () => collectUpgradeRoutes(),
        logger as never,
      );
      expect(listeners).toHaveLength(1);

      const request = { url: "/webstudio/wr04-preview/x" };
      const socket = {
        write: jest.fn((_chunk: string, cb?: () => void) => {
          cb?.();
        }),
        destroy: jest.fn(),
      };

      listeners[0]!(request, socket, Buffer.alloc(0));
      expect(handler).toHaveBeenCalledTimes(1);

      expect(typeof dispose).toBe("function");
      dispose!();

      listeners[0]!(request, socket, Buffer.alloc(0));
      // Gone from the DISPATCHER: the second upgrade is unclaimed and gets
      // the deterministic 404 instead of reaching the handler.
      expect(handler).toHaveBeenCalledTimes(1);
      expect(socket.write).toHaveBeenCalledTimes(1);
      expect(socket.write.mock.calls[0]![0]).toMatch(/^HTTP\/1\.1 404/);
      expect(socket.destroy).toHaveBeenCalledTimes(1);
    } finally {
      detachUpgradeDispatcher();
    }
  });
});
