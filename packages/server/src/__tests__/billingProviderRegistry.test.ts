// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 4 saas-plugin (04-01, D-01) — the BillingProvider forward contract
 * battery.
 *
 * Mirrors the 02-01 tenantProvisioner battery (saasLoader.test.ts bottom
 * describe block) THROUGH the actual modules — never jest mocks of the slot:
 *  1. before any registration getBillingProvider() === null (community default)
 *  2. ctx.registerBillingProvider(fakeProvider) → getBillingProvider()
 *     returns the SAME object reference (identity, not clone)
 *  3. a second registration OVERWRITES (plain-overwrite, last-write-wins —
 *     no duplicate-throw, mirrors setTenantProvisioner/setQuotaEnforcer)
 *  4. ctx.registerBillingProvider(null) RESETS the slot
 *  5. register() does NOT throw — the pre-change stub threw
 *     "not wired until Parte II" (D-07); the forward is total (void storage),
 *     so a registration can never exit(1) the platform
 *
 * The fake provider is `{}` cast `as BillingProvider` — the shared EMPTY
 * marker: the plugin's widened BillingProviderV1 object is structurally
 * compatible (Phase 4 D-02 — additive widening, no shared bump).
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    prismaUnscoped: { __unscoped: true },
  };
});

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

import type { Express } from "express";
import { buildSaaSPluginContext } from "../services/pluginLoaderCore";
// The REAL registry module — deliberately NOT jest.mock-ed: the contract is
// proven through the actual slot, not a mock (02-01 battery conventions).
import {
  setBillingProvider,
  getBillingProvider,
} from "../services/billingProviderRegistry";

const fakeApp = { use: jest.fn() } as unknown as Express;
const fakeProviderOne = {} as BillingProvider;
const fakeProviderTwo = {} as BillingProvider;

// Slot reset hygiene — the registry is a real module-level slot, so it must
// be cleared around every test to keep the suite order-independent.
beforeEach(() => {
  jest.clearAllMocks();
  setBillingProvider(null);
});

afterEach(() => {
  setBillingProvider(null);
});

describe("billingProviderRegistry — single-slot contract (Phase 4 saas-plugin 04-01, D-01)", () => {
  it("getBillingProvider() === null before any registration (community default)", () => {
    expect(getBillingProvider()).toBeNull();
  });

  it("ctx.registerBillingProvider stores the provider — getBillingProvider() returns the SAME reference (identity, not clone)", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    expect(() => ctx.registerBillingProvider(fakeProviderOne)).not.toThrow();
    expect(getBillingProvider()).toBe(fakeProviderOne);
  });

  it("ctx.prismaUnscoped is forwarded and is NOT the tenant-scoped ctx.prisma (Phase 11)", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    const { prismaUnscoped } = jest.requireMock("../utils/prisma") as {
      prismaUnscoped: unknown;
    };
    expect(ctx.prismaUnscoped).toBe(prismaUnscoped);
    expect(ctx.prismaUnscoped).not.toBe(ctx.prisma);
  });

  it("a second registration OVERWRITES the slot (last-write-wins — no duplicate-throw)", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    ctx.registerBillingProvider(fakeProviderOne);
    expect(() => ctx.registerBillingProvider(fakeProviderTwo)).not.toThrow();
    expect(getBillingProvider()).toBe(fakeProviderTwo);
  });

  it("ctx.registerBillingProvider(null) resets the slot (getter returns null afterwards)", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    ctx.registerBillingProvider(fakeProviderOne);
    expect(getBillingProvider()).toBe(fakeProviderOne);

    ctx.registerBillingProvider(null);
    expect(getBillingProvider()).toBeNull();
  });

  it("register() does NOT throw — the Phase 186 D-07 stub ('not wired until Parte II') is retired", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    expect(() => ctx.registerBillingProvider(fakeProviderOne)).not.toThrow(
      "not wired until Parte II",
    );
  });

  it("setBillingProvider(null) clears the slot directly (test-reset hygiene seam)", () => {
    setBillingProvider(fakeProviderOne);
    expect(getBillingProvider()).toBe(fakeProviderOne);

    setBillingProvider(null);
    expect(getBillingProvider()).toBeNull();
  });
});