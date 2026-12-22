// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Token aggregation endpoint tests (Feature 2: Token Counter).
 * GET /api/workspaces/:workspaceId/chats/:chatId/tokens
 * GET /api/workspaces/:workspaceId/tokens/today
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
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  // Phase 274 (plan 05): ADMIN_PRIVACY_MODE explicit for the shared access layer.
  getSetting: jest.fn(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? "explicit" : "false",
  })),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
// Phase 276 (SEARCH-01, D-02): mock the shared search helper so chat writes
// never depend on ftsService constants or $executeRaw.
jest.mock("../services/chatSearchService", () => ({
  indexChatMessageVector: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, res: any, next: any) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }
    req.userId = "admin-001";
    req.user = { id: "admin-001", roles: [{ role: { name: "admin", permissions: [] } }] };
    next();
  },
  apiKeyMiddleware: (_req: any, res: any) => res.status(401).json({ error: "Missing API key" }),
}));

jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (_req: any, _res: any, next: any) => next(),
  requireAdmin: (_req: any, _res: any, next: any) => next(),
  requireProjectAccess: (_req: any, _res: any, next: any) => next(),
  requireWorkspaceAccess: (req: any, res: any, next: any) => {
    if ((globalThis as any).__notMember) {
      res.status(403).json({ error: "Access denied" });
      return;
    }
    next();
  },
  // Phase 189 (189-02 sweep): routes now import the graded middlewares —
  // the mock must export them (shadow no-op) or express throws at load.
  requireWorkspaceWriteAccess: () => (_req: any, _res: any, next: any) => next(),
  requireWorkspaceRead: () => (_req: any, _res: any, next: any) => next(),
  // Phase 274 (plan 05): accessService imports resolveWorkspaceRole from rbac.
  resolveWorkspaceRole: jest.fn().mockResolvedValue("editor"),
}));

import request from "supertest";
import { createApp } from "../index";
import prisma from "../utils/prisma";
import { resolveWorkspaceRole } from "../middleware/rbac";
import { generateTestToken } from "./helpers/mockAuth";

const app = createApp();
const resolveWorkspaceRoleMock = resolveWorkspaceRole as jest.Mock;

function adminAuth() {
  return { Authorization: `Bearer ${generateTestToken("admin-001")}` };
}

const WORKSPACE_ID = "00000000-0000-0000-0000-000000000010";
const CHAT_ID = "00000000-0000-0000-0000-000000000001";

describe("Token aggregation endpoints", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resolveWorkspaceRoleMock.mockResolvedValue("editor");
    (globalThis as any).__notMember = false;
    // Phase 185 (185-01 tracer): workspaceRoutes mounts tenantContextMiddleware
    // for the whole /api/workspaces prefix — seed a live membership so the
    // JWT arm resolves and the chain proceeds.
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      organizationId: "00000000-0000-0000-0000-000000000000",
    });
  });

  describe("GET /api/workspaces/:workspaceId/chats/:chatId/tokens", () => {
    it("aggregates token usage FROM THE LEDGER (Phase 232 COST-01 — 1 usage row per run)", async () => {
      const chatRow = {
        id: CHAT_ID,
        workspaceId: WORKSPACE_ID,
        createdBy: "admin-001",
        deletedAt: null,
      };
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue(chatRow);
      (prisma.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([
        { id: "usage-1", promptTokens: 120, completionTokens: 80, totalTokens: 200 },
        { id: "usage-2", promptTokens: 50, completionTokens: 30, totalTokens: 80 },
      ] as never);

      const res = await request(app)
        .get(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/tokens`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.totalInput).toBe(170);
      expect(res.body.totalOutput).toBe(110);
      expect(res.body.total).toBe(280);
      expect(res.body.perMessage).toHaveLength(2);
      expect(res.body.perMessage[0]).toEqual({ id: "usage-1", role: "assistant", input: 120, output: 80, total: 200 });
      // Phase 232: the source pins — the ledger query (chatId attributed; workspace scoped)
      expect(prisma.workspaceTokenUsage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { workspaceId: WORKSPACE_ID, chatId: CHAT_ID },
          orderBy: { createdAt: "asc" },
        }),
      );
      // NO metadata fallback: the messages table is NOT read anymore (COST-01).
      expect(prisma.chatMessage.findMany).not.toHaveBeenCalled();
      // Phase 274 (D-04): the chat lookup selects createdBy + deletedAt so
      // canAccessChat evaluates them on real fields (never select: { id: true }).
      const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
      expect(lookup.select).toEqual(
        expect.objectContaining({ createdBy: true, deletedAt: true, workspaceId: true }),
      );
      expect(lookup.select).not.toEqual({ id: true });
    });

    it("returns 404 when chat does not exist", async () => {
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);

      const res = await request(app)
        .get(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/tokens`)
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body.error).toBe("Chat not found");
    });

    it("returns zero totals when the ledger has NO attributed rows (203 honesty — never invented)", async () => {
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
        id: CHAT_ID,
        workspaceId: WORKSPACE_ID,
        createdBy: "admin-001",
        deletedAt: null,
      });
      (prisma.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([] as never);

      const res = await request(app)
        .get(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/tokens`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.totalInput).toBe(0);
      expect(res.body.totalOutput).toBe(0);
      expect(res.body.total).toBe(0);
      expect(res.body.perMessage).toEqual([]);
    });

    it("omits rows with all-zero tokens from perMessage but counts nothing silently-fake", async () => {
      (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
        id: CHAT_ID,
        workspaceId: WORKSPACE_ID,
        createdBy: "admin-001",
        deletedAt: null,
      });
      (prisma.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([
        { id: "usage-zero", promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        { id: "usage-real", promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      ] as never);

      const res = await request(app)
        .get(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/tokens`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.total).toBe(15);
      expect(res.body.perMessage).toHaveLength(1);
      expect(res.body.perMessage[0].id).toBe("usage-real");
    });

    it("requires authentication", async () => {
      const res = await request(app).get(`/api/workspaces/${WORKSPACE_ID}/chats/${CHAT_ID}/tokens`);
      expect(res.status).toBe(401);
    });
  });

  describe("GET /api/workspaces/:workspaceId/tokens/today", () => {
    it("aggregates the WORKSPACE's day consumption (Phase 232 D-03/A: user filter removed)", async () => {
      (prisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({
        _sum: { promptTokens: 500, completionTokens: 300, totalTokens: 800 },
      });

      const res = await request(app)
        .get(`/api/workspaces/${WORKSPACE_ID}/tokens/today`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.totalInput).toBe(500);
      expect(res.body.totalOutput).toBe(300);
      expect(res.body.total).toBe(800);
      expect(res.body.since).toBeDefined();
      const call = (prisma.workspaceTokenUsage.aggregate as jest.Mock).mock.calls[0][0];
      expect(call.where.workspaceId).toBe(WORKSPACE_ID);
      expect(call.where.createdAt.gte).toBeInstanceOf(Date);
      // The whole workspace's day: NO userId filter (chat+widget+connector+OCR/ingest).
      expect(call.where.userId).toBeUndefined();
    });

    it("returns zeros when no usage recorded today", async () => {
      (prisma.workspaceTokenUsage.aggregate as jest.Mock).mockResolvedValue({
        _sum: { promptTokens: null, completionTokens: null, totalTokens: null },
      });

      const res = await request(app)
        .get(`/api/workspaces/${WORKSPACE_ID}/tokens/today`)
        .set(adminAuth());

      expect(res.status).toBe(200);
      expect(res.body.totalInput).toBe(0);
      expect(res.body.totalOutput).toBe(0);
      expect(res.body.total).toBe(0);
    });

    it("requires authentication", async () => {
      const res = await request(app).get(`/api/workspaces/${WORKSPACE_ID}/tokens/today`);
      expect(res.status).toBe(401);
    });

    it("rejects a caller without a workspace role (privacy-aware workspace gate)", async () => {
      resolveWorkspaceRoleMock.mockResolvedValueOnce(null);

      const res = await request(app)
        .get(`/api/workspaces/${WORKSPACE_ID}/tokens/today`)
        .set(adminAuth());

      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "Workspace not found" });
      expect(prisma.workspaceTokenUsage.aggregate).not.toHaveBeenCalled();
    });
  });
});