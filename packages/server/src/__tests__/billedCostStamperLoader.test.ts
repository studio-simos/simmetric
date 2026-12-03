// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-l47 (TB-02) — loader registration + teardown of the
 * `billing-stamp` slot.
 *
 * Pins the lifecycle contract (the module slot is what the six ledger write
 * sites read; the per-loader bundle is only the ownership record):
 *
 *  - a plugin calling `ctx.registerBilledCostStamper` in `register()` makes
 *    `resolveBilledCostStamper()` invoke THAT stamper;
 *  - `loader.shutdown()` clears the slot, so `resolveBilledCostStamper()` is
 *    again the module-level NO-OP reference (identity — no stale closure from
 *    an unloaded plugin, and no core stamp formula to fall back to);
 *  - a plugin that never calls the optional member still loads (additive
 *    posture — the seam is OPTIONAL, so `API_VERSION` / the acceptance lists
 *    do not move);
 *  - the OWNERSHIP GUARD: shutting down a loader whose stamper was already
 *    replaced by a newer loader's registration must not clear the newer one
 *    (T-quick-261026-l47-02).
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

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

import { Prisma } from "@prisma/client";
import { buildPluginContext, createPluginLoader, __pluginResolver } from "../services/pluginLoaderCore";
import {
  getBilledCostStamper,
  resolveBilledCostStamper,
  setBilledCostStamper,
} from "../services/billedCostStamperRegistry";

const realResolve = __pluginResolver.resolve.bind(__pluginResolver);
const realLoad = __pluginResolver.load.bind(__pluginResolver);

/** Inject a stub plugin package through the two-step resolver seam. */
function installStubPlugin(plugin: { apiVersion?: number; register: (ctx: any) => void | Promise<void> }) {
  __pluginResolver.resolve = jest.fn(() => "/fake/node_modules/stub-plugin/index.js");
  __pluginResolver.load = jest.fn(() => ({ __esModule: true, default: plugin }));
}

function makeLoader(name: string) {
  return createPluginLoader({
    name,
    specifier: "stub-plugin",
    acceptedApiVersions: [2],
    buildContext: buildPluginContext,
  });
}

/** A stamper returning a distinctive Decimal so precedence is unambiguous. */
function makeStamper(value: string) {
  return jest.fn(async () => ({ billedCost: new Prisma.Decimal(value) }));
}

beforeEach(() => {
  setBilledCostStamper(null);
});

afterEach(() => {
  setBilledCostStamper(null);
  __pluginResolver.resolve = realResolve;
  __pluginResolver.load = realLoad;
});

describe("registration → resolver precedence", () => {
  it("a stamper registered in register(ctx) is the one the resolver invokes", async () => {
    const fallback = resolveBilledCostStamper(); // empty slot — the no-op reference
    const stamper = makeStamper("0.5");
    const loader = makeLoader("stamp-register");

    installStubPlugin({
      apiVersion: 2,
      register: (ctx) => {
        ctx.registerBilledCostStamper(stamper);
      },
    });
    await loader.loadPlugin(express() as Express);

    expect(getBilledCostStamper()).toBe(stamper);
    expect(resolveBilledCostStamper()).not.toBe(fallback);

    const out = await resolveBilledCostStamper()(new Prisma.Decimal("0.0075"));

    expect(stamper).toHaveBeenCalledTimes(1);
    expect(Number(out.billedCost)).toBe(0.5);

    await loader.shutdown(1000);
  });

  it("with no registration the resolver is the no-op reference (empty-slot posture)", async () => {
    const fallback = resolveBilledCostStamper(); // empty slot — the no-op reference
    const loader = makeLoader("stamp-empty");

    installStubPlugin({ apiVersion: 2, register: () => undefined });
    await loader.loadPlugin(express() as Express);

    expect(getBilledCostStamper()).toBeNull();
    expect(resolveBilledCostStamper()).toBe(fallback);
    // A priced cost still yields {} with no config read (the license mock keeps
    // the flag off — same call the ledger sites make).
    expect(await resolveBilledCostStamper()(new Prisma.Decimal("1"))).toEqual({});

    await loader.shutdown(1000);
  });

  it("a plugin that never registers still loads (additive, optional member)", async () => {
    const loader = makeLoader("stamp-plain");
    installStubPlugin({ apiVersion: 2, register: () => undefined });

    await expect(loader.loadPlugin(express() as Express)).resolves.toBeUndefined();
    expect(getBilledCostStamper()).toBeNull();

    await loader.shutdown(1000);
  });
});

describe("teardown", () => {
  it("shutdown clears the slot and restores the no-op reference", async () => {
    const fallback = resolveBilledCostStamper(); // empty slot — the no-op reference
    const loader = makeLoader("stamp-teardown");

    installStubPlugin({
      apiVersion: 2,
      register: (ctx) => {
        ctx.registerBilledCostStamper(makeStamper("0.75"));
      },
    });
    await loader.loadPlugin(express() as Express);
    expect(getBilledCostStamper()).not.toBeNull();

    await loader.shutdown(1000);

    expect(getBilledCostStamper()).toBeNull();
    expect(resolveBilledCostStamper()).toBe(fallback);
  });

  it("a second shutdown is a no-op", async () => {
    const fallback = resolveBilledCostStamper(); // empty slot — the no-op reference
    const loader = makeLoader("stamp-double");
    installStubPlugin({
      apiVersion: 2,
      register: (ctx) => {
        ctx.registerBilledCostStamper(makeStamper("0.1"));
      },
    });
    await loader.loadPlugin(express() as Express);

    await loader.shutdown(1000);
    await expect(loader.shutdown(1000)).resolves.toBeUndefined();
    expect(resolveBilledCostStamper()).toBe(fallback);
  });

  it("OWNERSHIP GUARD: a shut-down loader never wipes a newer loader's registration", async () => {
    const fallback = resolveBilledCostStamper(); // empty slot — the no-op reference
    const first = makeLoader("stamp-first");
    const second = makeLoader("stamp-second");
    const firstStamper = makeStamper("0.25");
    const secondStamper = makeStamper("0.9");

    installStubPlugin({
      apiVersion: 2,
      register: (ctx) => {
        ctx.registerBilledCostStamper(firstStamper);
      },
    });
    await first.loadPlugin(express() as Express);

    // The second loader registers LAST: single-slot overwrite means the module
    // slot now belongs to it, while the first bundle still records its own fn.
    installStubPlugin({
      apiVersion: 2,
      register: (ctx) => {
        ctx.registerBilledCostStamper(secondStamper);
      },
    });
    await second.loadPlugin(express() as Express);
    expect(getBilledCostStamper()).toBe(secondStamper);

    // Tearing the FIRST loader down must leave the newer registration intact.
    await first.shutdown(1000);
    expect(getBilledCostStamper()).toBe(secondStamper);
    const out = await resolveBilledCostStamper()(new Prisma.Decimal("1"));
    expect(Number(out.billedCost)).toBe(0.9);

    // The owner's own teardown does clear it.
    await second.shutdown(1000);
    expect(getBilledCostStamper()).toBeNull();
    expect(resolveBilledCostStamper()).toBe(fallback);
  });
});
