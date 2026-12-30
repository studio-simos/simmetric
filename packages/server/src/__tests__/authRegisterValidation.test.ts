// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-15) — a malformed registration body is a 400 with
 * field details, not a 500 with a stack. The valid path keeps the 201 the
 * existing auth suite expects; admin-register keeps its explicit 400.
 */
import "./helpers/setupEnv";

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

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  checkUserSeatLimit: jest.fn(async () => ({ allowed: true })),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(async () => ({ value: "false" })),
  // Phase 288 (REG-01, D-01): this suite exercises an open policy; the seam
  // is the resolver, so it resolves true regardless of the env tier.
  resolveSelfRegistrationOpen: jest.fn(async () => true),
  isSelfRegistrationEnabled: jest.fn(async () => false),
  getOrgUserCeiling: jest.fn(async () => null),
  isResetViaEmailEnabled: jest.fn(async () => false),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../services/hybridSearchService", () => ({
  checkCollectorHealth: jest.fn().mockResolvedValue({ reachable: true }),
  hybridSearch: jest.fn(),
  multiWorkspaceHybridSearch: jest.fn(),
}));

// The admin-register arm needs an authenticated admin; the unit under test is
// the validation mapping, so the auth/rbac gates are pass-throughs.
jest.mock("../middleware/auth", () => {
  const actual = jest.requireActual("../middleware/auth");
  return {
    ...actual,
    authMiddleware: (req: any, _res: any, next: any) => {
      req.userId = "admin-001";
      req.user = { id: "admin-001", roles: [{ role: { name: "admin", permissions: [] } }] };
      next();
    },
    apiKeyMiddleware: (_req: any, _res: any, next: any) => next(),
  };
});

jest.mock("../middleware/rbac", () => {
  const actual = jest.requireActual("../middleware/rbac");
  return {
    ...actual,
    requireAdmin: (_req: any, _res: any, next: any) => next(),
    requirePermission: () => (_req: any, _res: any, next: any) => next(),
  };
});

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { generateTestToken } from "./helpers/mockAuth";
import { logger } from "../utils/logger";

const app = createApp();
const REGISTER = "/api/auth/register";

describe("POST /api/auth/register — validation contract (SEC-06 / S-251-15)", () => {
  const savedAllowRegistration = process.env.ALLOW_REGISTRATION;

  beforeEach(() => {
    jest.clearAllMocks();
    // Phase 288 (REG-01, D-01): the policy comes from the mocked resolver
    // (resolves true). The env value stays pinned for isolation and keeps
    // the save/restore hygiene meaningful.
    process.env.ALLOW_REGISTRATION = "true";
  });

  afterAll(() => {
    if (savedAllowRegistration === undefined) delete process.env.ALLOW_REGISTRATION;
    else process.env.ALLOW_REGISTRATION = savedAllowRegistration;
  });

  it("answers 400 with field details for a malformed email, never an Internal error", async () => {
    const errorSpy = jest.spyOn(logger, "error").mockClear();
    const res = await request(app)
      .post(REGISTER)
      .send({ username: "newuser", email: "not-an-email", password: "a-strong-password-1" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details?.email?.length).toBeGreaterThan(0);
    expect(JSON.stringify(res.body)).not.toContain("Internal");
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("keeps the 201 for a valid registration", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.user.create as jest.Mock).mockResolvedValue({
      id: "new-user-1",
      username: "newuser",
      email: "new@example.com",
    });
    (prisma.role.findFirst as jest.Mock).mockResolvedValue({
      id: "role-user",
      name: "user",
      isDefault: true,
    });
    (prisma.userRole.create as jest.Mock).mockResolvedValue({});
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await request(app)
      .post(REGISTER)
      .send({ username: "newuser", email: "new@example.com", password: "a-strong-password-1" });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
  });

  it("admin-register keeps its explicit 400 with details", async () => {
    const res = await request(app)
      .post("/api/auth/admin-register")
      .set({ Authorization: `Bearer ${generateTestToken("admin-001")}` })
      .send({ username: "x", email: "not-an-email", password: "a-strong-password-1" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(Object.keys(res.body.details ?? {}).length).toBeGreaterThan(0);
  });

  // Phase 19 (HARDEN-04): the unique functional index on lower(email) turns a
  // case-variant duplicate into a Prisma P2002 at the insert, past the
  // case-sensitive pre-check. The route's catch-all echoes err.message, so the
  // service must map it to the generic duplicate message — never the raw
  // Prisma text, which names the index.
  it("maps a P2002 from the insert to the generic duplicate message, never the Prisma text", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.user.create as jest.Mock).mockRejectedValue(
      Object.assign(
        new Error('Unique constraint failed on the fields: (`users_email_lower_key`)'),
        { code: "P2002" },
      ),
    );

    const res = await request(app)
      .post(REGISTER)
      .send({ username: "casevariant", email: "New@Example.com", password: "a-strong-password-1" });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Username or email already exists");
    expect(JSON.stringify(res.body)).not.toContain("users_email_lower_key");
    expect(JSON.stringify(res.body)).not.toContain("Unique constraint failed");
  });
});
