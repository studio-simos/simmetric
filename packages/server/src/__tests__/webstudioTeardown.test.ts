// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 2 (CORE-02, D-05) — webstudio teardown tests.
 *
 * The defect this file pins: before Phase 2 every per-item teardown race in
 * `pluginLoaderCore.shutdown()` used its own 5000 ms timer, EQUAL to the
 * outer cap in `gracefulShutdown` (`Promise.race([shutdownSequence, timeout])`).
 * A single pending `onShutdown` callback therefore consumed the whole budget
 * and `prisma.$disconnect()` was never reached.
 *
 * Two independent assertions:
 *  (a) the slice is REAL — `loader.shutdown(50)` resolves in ~50 ms even with a
 *      callback that never settles, and the default (no argument) stays 5000
 *      and still resolves immediately for a well-behaved callback;
 *  (b) `$disconnect()` is REACHED — the full teardown sequence runs
 *      managed → detach → webstudio → saas → enterprise → $disconnect and the
 *      webstudio call receives exactly `WEBSTUDIO_TEARDOWN_BUDGET_MS`.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

// Ordered call log shared by the mocks below. The `mock` prefix is required:
// jest.mock factories may only close over `mock`-prefixed variables.
const mockCalls: string[] = [];

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    $disconnect: jest.fn(() => {
      mockCalls.push("disconnect");
      return Promise.resolve();
    }),
  },
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
  })),
}));

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(),
  getLicenseInfo: jest.fn(() => ({ tier: "community", features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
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

// Every dependency of shutdownSequence.ts below the webstudio slot.
jest.mock("../services/webstudioLoader", () => ({
  WEBSTUDIO_TEARDOWN_BUDGET_MS: 50,
  shutdownWebStudioPlugin: jest.fn((budgetMs: number) => {
    mockCalls.push(`webstudio:${budgetMs}`);
    return Promise.resolve();
  }),
}));

jest.mock("../services/managedLoader", () => ({
  shutdownManagedPlugins: jest.fn(() => {
    mockCalls.push("managed");
    return Promise.resolve();
  }),
}));

jest.mock("../services/saasLoader", () => ({
  shutdownSaaSPlugin: jest.fn(() => {
    mockCalls.push("saas");
    return Promise.resolve();
  }),
}));

jest.mock("../services/enterpriseLoader", () => ({
  shutdownEnterprisePlugin: jest.fn(() => {
    mockCalls.push("enterprise");
    return Promise.resolve();
  }),
}));

jest.mock("../services/upgradeDispatcher", () => ({
  detachUpgradeDispatcher: jest.fn(() => {
    mockCalls.push("detach");
  }),
}));

jest.mock("../services/jobQueue", () => ({
  stopJobQueue: jest.fn(() => Promise.resolve()),
}));

jest.mock("../services/connectors/connectorPoller", () => ({
  stopConnectorPollScheduler: jest.fn(),
}));

jest.mock("../agent/mcpClient", () => ({
  shutdownMCPConnections: jest.fn(() => Promise.resolve()),
}));

import type { Express } from "express";
import {
  createPluginLoader,
  buildPluginContext,
  __pluginResolver,
} from "../services/pluginLoaderCore";
import {
  shutdownWebStudioPlugin,
  WEBSTUDIO_TEARDOWN_BUDGET_MS,
} from "../services/webstudioLoader";
import { gracefulShutdown } from "../services/shutdownSequence";

const fakeApp = { use: jest.fn() } as unknown as Express;

const realResolve = __pluginResolver.resolve.bind(__pluginResolver);
const realLoad = __pluginResolver.load.bind(__pluginResolver);

beforeEach(() => {
  jest.clearAllMocks();
  mockCalls.length = 0;
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;
});

afterEach(() => {
  jest.restoreAllMocks();
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;
});

/**
 * Create a loader whose plugin registers `onShutdown` through the OWNING
 * loader's registries. Forwarding `registries` into `buildPluginContext` is
 * what makes the callback land in the bundle `loader.shutdown()` drains —
 * omitting it (Pitfall 2) would make the measurement vacuous.
 */
function makeLoader() {
  return createPluginLoader({
    name: "webstudio-teardown-fixture",
    specifier: "@simmetric-chat/webstudio-teardown-fixture",
    acceptedApiVersions: [3],
    buildContext: (app, registries) => buildPluginContext(app, registries),
  });
}

async function loadFixture(
  loader: ReturnType<typeof createPluginLoader>,
  register: (ctx: { onShutdown: (cb: () => void | Promise<void>) => void }) => void,
): Promise<void> {
  __pluginResolver.resolve = jest.fn(() => "/fake/webstudio-teardown-fixture.js");
  __pluginResolver.load = jest.fn(() => ({
    __esModule: true,
    default: { apiVersion: 3, register },
  }));
  await loader.loadPlugin(fakeApp);
}

describe("pluginLoaderCore.shutdown(budgetMs) — the teardown slice (D-05)", () => {
  it("a callback that never settles resolves within the caller's 50 ms slice, not the 5000 ms cap", async () => {
    const loader = makeLoader();
    await loadFixture(loader, (ctx) => {
      ctx.onShutdown(() => new Promise<void>(() => {}));
    });

    const startedAt = Date.now();
    await loader.shutdown(50);
    const elapsed = Date.now() - startedAt;

    // The slice is what bounded it — not an immediate no-op drain.
    expect(elapsed).toBeGreaterThanOrEqual(40);
    expect(elapsed).toBeLessThan(500);
  });

  it("omitting the slice keeps the 5000 ms default and resolves immediately for a well-behaved callback", async () => {
    const loader = makeLoader();
    await loadFixture(loader, (ctx) => {
      ctx.onShutdown(() => Promise.resolve());
    });

    const startedAt = Date.now();
    // Fake timers keep the test fast; WR-02 clears the losing timer, so the
    // count assertion below is the proof that no arm survives the drain.
    jest.useFakeTimers();
    try {
      await loader.shutdown();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(500);
  });

  it("budgets the WHOLE drain, not each callback (WR-02 aggregate deadline)", async () => {
    const loader = makeLoader();
    await loadFixture(loader, (ctx) => {
      // Three callbacks that never settle. Per-item budgeting would take
      // 3 × budgetMs; a single deadline must stop at ~budgetMs.
      ctx.onShutdown(() => new Promise<void>(() => {}));
      ctx.onShutdown(() => new Promise<void>(() => {}));
      ctx.onShutdown(() => new Promise<void>(() => {}));
    });

    const startedAt = Date.now();
    await loader.shutdown(100);
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeGreaterThanOrEqual(90);
    // Per-item budgeting measures ~300 ms here; the aggregate deadline ~100 ms.
    expect(elapsed).toBeLessThan(250);
  });
});

describe("shutdownSequence — the webstudio slot reaches prisma.$disconnect (D-05)", () => {
  it("runs managed → detach → webstudio(slice) → saas → enterprise → $disconnect", async () => {
    const exitSpy = jest
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as unknown as (code?: number) => never);

    // The outer 5 s `Promise.race` timer in gracefulShutdown would otherwise
    // keep the Jest worker alive for 5 s after this test. The sequence itself
    // is promise-only, so faking timers does not affect it.
    jest.useFakeTimers();
    try {
      await gracefulShutdown("SIGTERM");
    } finally {
      jest.useRealTimers();
    }

    expect(mockCalls).toEqual([
      "managed",
      "detach",
      `webstudio:${WEBSTUDIO_TEARDOWN_BUDGET_MS}`,
      "saas",
      "enterprise",
      "disconnect",
    ]);
    expect(shutdownWebStudioPlugin).toHaveBeenCalledWith(50);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
