// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-15) — an invalid body is a 400 with details on
 * every route family that used to validate with `.parse` (projects,
 * workspaces, roles, chat CRUD). The 500 path stays for real faults and never
 * leaks "Internal" to the client.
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
  getFeatureLimit: jest.fn(() => Infinity),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    if (!req.headers.authorization?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.userId = "admin-001";
    req.user = { id: "admin-001", roles: [{ role: { name: "admin", permissions: [] } }] };
    next();
  },
  apiKeyMiddleware: (_req: any, res: any, _next: any) => {
    res.status(401).json({ error: "Missing API key" });
  },
}));

jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: (_req: any, _res: any, next: any) => next(),
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
}));

jest.mock("../middleware/license", () => {
  const actual = jest.requireActual("../middleware/license");
  return {
    ...actual,
    requireFeatureLimit: () => (_req: any, _res: any, next: any) => next(),
  };
});

import request from "supertest";
import { createApp } from "../index";
import { generateTestToken } from "./helpers/mockAuth";
import { logger } from "../utils/logger";

const app = createApp();

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

const WS_ID = "00000000-0000-0000-0000-000000000010";
const CHAT_ID = "00000000-0000-0000-0000-000000000001";

interface Family {
  name: string;
  method: "post" | "put";
  path: string;
  invalid: object;
  valid: object;
}

const families: Family[] = [
  { name: "projects", method: "post", path: "/api/projects", invalid: { name: 123 }, valid: { name: "Valid Project" } },
  {
    name: "workspaces",
    method: "post",
    path: "/api/workspaces",
    invalid: { projectId: "not-a-uuid", name: "W" },
    valid: { projectId: "11111111-1111-4111-8111-111111111111", name: "Valid Workspace" },
  },
  { name: "roles", method: "post", path: "/api/roles", invalid: { name: "" }, valid: { name: "Valid Role" } },
  {
    name: "chat rename",
    method: "put",
    path: `/api/workspaces/${WS_ID}/chats/${CHAT_ID}`,
    invalid: { name: 123 },
    valid: { name: "Valid Name" },
  },
];

describe("route validation — invalid bodies are 400 with details (SEC-06 / S-251-15)", () => {
  describe.each(families)("$name", (family) => {
    it("answers 400 with non-empty details and no Internal leak", async () => {
      const errorSpy = jest.spyOn(logger, "error").mockClear();
      const res = await request(app)[family.method](family.path)
        .send(family.invalid)
        .set(adminAuth());

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Invalid request body");
      expect(Object.keys(res.body.details ?? {}).length).toBeGreaterThan(0);
      expect(JSON.stringify(res.body)).not.toContain("Internal");
      // The client error never reaches the error handler as a server fault.
      expect(errorSpy).not.toHaveBeenCalled();
      errorSpy.mockRestore();
    });

    it("does not reject a valid body at the validation boundary", async () => {
      const res = await request(app)[family.method](family.path)
        .send(family.valid)
        .set(adminAuth());
      // A passing validation boundary must not be a crash: a 5xx here would be
      // a server fault that the "no validation envelope" assertion alone cannot see.
      expect(res.status).toBeLessThan(500);
      // The route may still answer a BUSINESS 400 (missing org context etc.);
      // this test pins the validation boundary only: no validation envelope.
      expect(res.body?.error).not.toBe("Invalid request body");
      expect(res.body?.details).toBeUndefined();
    });
  });
});
