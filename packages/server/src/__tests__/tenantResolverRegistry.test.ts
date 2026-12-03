// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 11 (TEAM-06 — D-02/D-03) — the TenantResolver forward contract
 * battery.
 *
 * Mirrors the billingProviderRegistry battery (04-01) THROUGH the actual
 * modules — never jest mocks of the slot:
 *  1. before any registration getTenantResolver() === null (community default)
 *  2. ctx.registerTenantResolver(fakeResolver) → getTenantResolver() returns
 *     the SAME function reference (identity, not clone)
 *  3. a second registration OVERWRITES (plain-overwrite, last-write-wins —
 *     no duplicate-throw)
 *  4. ctx.registerTenantResolver(null) RESETS the slot
 *  5. register does NOT throw — the forward is total (void storage), so a
 *     registration can never exit(1) the platform
 *
 * It also proves the alias forward: a same-name import in the ctx body would
 * be a recursive self-call (stack overflow) — the test would never return.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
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
// proven through the actual slot, not a mock.
import {
  setTenantResolver,
  getTenantResolver,
} from "../services/tenantResolverRegistry";

const fakeApp = { use: jest.fn() } as unknown as Express;
const fakeResolverOne = async () => "org-one";
const fakeResolverTwo = async () => "org-two";

// Slot reset hygiene — the registry is a real module-level slot, so it must
// be cleared around every test to keep the suite order-independent.
beforeEach(() => {
  jest.clearAllMocks();
  setTenantResolver(null);
});

afterEach(() => {
  setTenantResolver(null);
});

describe("tenantResolverRegistry — single-slot contract (Phase 11 TEAM-06, D-02/D-03)", () => {
  it("getTenantResolver() === null before any registration (community default)", () => {
    expect(getTenantResolver()).toBeNull();
  });

  it("ctx.registerTenantResolver stores the resolver — getTenantResolver() returns the SAME reference", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    expect(() => ctx.registerTenantResolver!(fakeResolverOne)).not.toThrow();
    expect(getTenantResolver()).toBe(fakeResolverOne);
  });

  it("a second registration OVERWRITES the slot (last-write-wins — no duplicate-throw)", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    ctx.registerTenantResolver!(fakeResolverOne);
    expect(() => ctx.registerTenantResolver!(fakeResolverTwo)).not.toThrow();
    expect(getTenantResolver()).toBe(fakeResolverTwo);
  });

  it("ctx.registerTenantResolver(null) resets the slot (getter returns null afterwards)", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    ctx.registerTenantResolver!(fakeResolverOne);
    expect(getTenantResolver()).toBe(fakeResolverOne);

    ctx.registerTenantResolver!(null);
    expect(getTenantResolver()).toBeNull();
  });

  it("register does NOT throw — the forward is total (no throwing stub)", () => {
    const ctx = buildSaaSPluginContext(fakeApp);
    expect(() => ctx.registerTenantResolver!(fakeResolverOne)).not.toThrow(
      "not wired until Parte II",
    );
  });

  it("setTenantResolver(null) clears the slot directly (test-reset hygiene seam)", () => {
    setTenantResolver(fakeResolverOne);
    expect(getTenantResolver()).toBe(fakeResolverOne);

    setTenantResolver(null);
    expect(getTenantResolver()).toBeNull();
  });
});
