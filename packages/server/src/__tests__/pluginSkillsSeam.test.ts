// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 18 (D-277) — the plugin builtin-skill seam, proven behaviorally.
 *
 * The guide cannot be a new MCP tool (AGT-01) and the plugin cannot import the
 * core server package, so the only supported vehicle is `ctx.registerSkill`.
 * This suite pins the five facts the seam must guarantee:
 *
 *  (a) `buildWebStudioPluginContext` exposes `registerSkill` as a callable
 *      member (the same module-level Map `resolveSkillsForChat` reads).
 *  (b) A `webstudio-*` registration is returned by `getSkillsForWorkspace([])`
 *      — no workspace config is read or written.
 *  (c) It is equally visible when `enabledSkillNames` never names it.
 *  (d) A name outside the prefix is rejected with an error naming
 *      `webstudio-`, and the registry is left unchanged (T-18-01).
 *  (e) A reserved name already enabled is not duplicated.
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

// The workspace-scoped MCP lookup is unrelated to this seam; keep the skill
// module's transitive graph small and deterministic.
jest.mock("../agent/mcpClient", () => ({
  __esModule: true,
  getMCPToolsForWorkspace: jest.fn().mockReturnValue([]),
}));

import type { Express } from "express";
import { buildWebStudioPluginContext } from "../services/pluginLoaderCore";
import { getSkillsForWorkspace, _clearAllSkills } from "../agent/skills";

const fakeApp = { use: jest.fn() } as unknown as Express;

function makeSkill(name: string) {
  return {
    name,
    displayName: name,
    description: `desc:${name}`,
    type: "builtin",
    execute: async () => ({ success: true, data: "ok" }),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  _clearAllSkills();
});

describe("pluginSkillsSeam — ctx.registerSkill (D-277 / T-18-01)", () => {
  it("(a) exposes registerSkill as a function on the webstudio ctx", () => {
    const ctx = buildWebStudioPluginContext(fakeApp);

    expect(typeof ctx.registerSkill).toBe("function");
  });

  it("(b) a registered webstudio-* skill is available with an empty enabled list", () => {
    const ctx = buildWebStudioPluginContext(fakeApp);

    ctx.registerSkill(makeSkill("webstudio-animation"));

    expect(getSkillsForWorkspace([]).map((s) => s.name)).toContain("webstudio-animation");
  });

  it("(c) it stays available when enabledSkillNames never names it", () => {
    const ctx = buildWebStudioPluginContext(fakeApp);

    ctx.registerSkill(makeSkill("webstudio-animation"));

    const names = getSkillsForWorkspace(["rag_search", "workspace_memory"]).map((s) => s.name);
    expect(names).toContain("webstudio-animation");
  });

  it("(d) rejects a name outside the prefix BEFORE touching the registry", () => {
    const ctx = buildWebStudioPluginContext(fakeApp);

    expect(() => ctx.registerSkill(makeSkill("shadow-animation"))).toThrow(/webstudio-/);
    expect(getSkillsForWorkspace([]).map((s) => s.name)).not.toContain("shadow-animation");
  });

  it("(e) a reserved name already enabled appears exactly once", () => {
    const ctx = buildWebStudioPluginContext(fakeApp);

    ctx.registerSkill(makeSkill("webstudio-animation"));

    const names = getSkillsForWorkspace(["webstudio-animation"]).map((s) => s.name);
    expect(names.filter((n) => n === "webstudio-animation")).toHaveLength(1);
  });
});
