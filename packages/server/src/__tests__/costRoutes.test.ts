// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 203 (MCC-02, 203-02 Tasks 1+3) — workspace + system cost endpoints.
 *
 * GET /:workspaceId/chats/:chatId/cost — per-chat per-currency totals +
 * per-message breakdown, member-gated (requireWorkspaceAccess — the
 * chatTokens.ts:153 idiom).
 * GET /:workspaceId/cost/today — today's per-currency totals.
 * GET /api/system/analytics/cost + /cost-by-model — admin-gated per-currency.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  const { prisma } = createMockPrisma();
  (prisma as any).workspaceTokenUsage = {
    ...(prisma as any).workspaceTokenUsage,
    findMany: jest.fn(),
    groupBy: jest.fn(),
  };
  // Debug 2026-11-18 (analytics-sql-aggregation): /tokens and /cost aggregate
  // through the service's parameterized $queryRaw instead of findMany.
  (prisma as any).$queryRaw = jest.fn();
  return { __esModule: true, default: prisma, withSoftDelete: (where: unknown) => where };
});

jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  // Phase 274 (plan 05): ADMIN_PRIVACY_MODE for the shared access layer.
  getSetting: jest.fn(),
}));

const ADMIN_USER = {
  id: "u-admin",
  roles: [
    { role: { permissions: [{ permissionName: "admin:settings" }] } },
  ],
};
const OWNER_USER = { id: "u-owner", roles: [{ role: { name: "user", permissions: [] } }] };
let currentActor: { id: string; user: Record<string, unknown> } = {
  id: "u-admin",
  user: ADMIN_USER,
};

function asAdmin() {
  currentActor = { id: "u-admin", user: ADMIN_USER };
}
function asOwner() {
  currentActor = { id: "u-owner", user: OWNER_USER };
}

jest.mock("../middleware/auth", () => ({
  authMiddleware: (req: any, _res: any, next: any) => {
    req.userId = currentActor.id;
    // Phase 214: the REAL getVisibilityScope reads req.user — an admin
    // fixture keeps the terminal arm (null scope, no sponsorship query).
    req.user = currentActor.user;
    next();
  },
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (req: any, _res: any, next: any) => {
    req.organizationId = "org-default";
    next();
  },
}));

// Phase 214 (VIS-04, D-01): the analytics router gates with
// requirePermission("analytics:read") — the admin flag arm becomes a
// permission arm; the duplicate rbac mock registration that used to sit
// above this block is deduped into this single one.
jest.mock("../middleware/rbac", () => ({
  requirePermission: () => (req: any, res: any, next: any) => {
    if ((globalThis as any).__noPermission) {
      res.status(403).json({ error: "Insufficient permissions" });
      return;
    }
    next();
  },
  requireAdmin: (req: any, res: any, next: any) => {
    if ((globalThis as any).__noAdmin) {
      res.status(403).json({ error: "Admin access required" });
      return;
    }
    next();
  },
  requireWorkspaceAccess: (req: any, res: any, next: any) => {
    if ((globalThis as any).__notMember) {
      res.status(403).json({ error: "Access denied" });
      return;
    }
    next();
  },
  // Phase 274 (plan 05): accessService imports resolveWorkspaceRole from rbac.
  resolveWorkspaceRole: jest.fn(),
}));

import express from "express";
import request from "supertest";
import prisma from "../utils/prisma";
import { getSetting } from "../services/systemConfigService";
import { resolveWorkspaceRole } from "../middleware/rbac";
import costRoutes from "../routes/chatCost";
import analyticsRoutes from "../routes/analytics";

const getSettingMock = getSetting as jest.Mock;
const resolveWorkspaceRoleMock = resolveWorkspaceRole as jest.Mock;

let privacyMode = "explicit";
let grants = new Map<string, "owner" | "editor" | "viewer">();

function hasAdminSettings(user: unknown): boolean {
  const roles = (user as { roles?: Array<{ role?: { permissions?: Array<{ permissionName?: string }> } }> })
    ?.roles;
  return Boolean(
    roles?.some((ur) => ur.role?.permissions?.some((p) => p.permissionName === "admin:settings")),
  );
}

const COST_CHAT_ID = "c-1";
const COST_WS_ID = "ws-1";

function costApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/workspaces", costRoutes);
  return app;
}

function analyticsApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/system/analytics", analyticsRoutes);
  return app;
}

beforeEach(() => {
  (globalThis as any).__noAdmin = false;
  (globalThis as any).__noPermission = false;
  (globalThis as any).__notMember = false;
  (prisma.workspaceTokenUsage.findMany as jest.Mock).mockReset();
  (prisma.workspaceTokenUsage.groupBy as jest.Mock).mockReset();
  ((prisma as any).$queryRaw as jest.Mock).mockReset();

  privacyMode = "explicit";
  grants = new Map([[`u-admin:${COST_WS_ID}`, "editor"]]);
  asAdmin();
  getSettingMock.mockImplementation(async (key: string) => ({
    value: key === "ADMIN_PRIVACY_MODE" ? privacyMode : "",
  }));
  resolveWorkspaceRoleMock.mockImplementation(
    async (
      userId: string,
      workspaceId: string,
      user: unknown,
      opts?: { skipAdminBypass?: boolean },
    ) => {
      if (hasAdminSettings(user) && !opts?.skipAdminBypass) return "admin";
      return grants.get(`${userId}:${workspaceId}`) ?? null;
    },
  );
  (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.chat.findFirst as jest.Mock).mockResolvedValue({
    id: COST_CHAT_ID,
    workspaceId: COST_WS_ID,
    createdBy: "someone-else",
    deletedAt: null,
  });
});

describe("GET /:workspaceId/chats/:chatId/cost (MCC-02, D5)", () => {
  it("returns per-currency totals + per-message breakdown for a member", async () => {
    // 2026-11-18 SQL port: the service maps these raw rows; the response
    // contract is unchanged.
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue([
      {
        messageId: "msg-1",
        promptCost: 0.00015,
        completionCost: 0.0003,
        totalCost: 0.00045,
        billedCost: 0.0006,
        currency: "USD",
        currencyTotal: 0.00045,
        currencyBilled: 0.0006,
      },
      {
        messageId: "msg-2",
        promptCost: null,
        completionCost: null,
        totalCost: null,
        billedCost: null,
        currency: null,
        currencyTotal: null,
        currencyBilled: null,
      },
    ]);
    const res = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
    expect(res.status).toBe(200);
    expect(res.body.totalByCurrency.USD).toBeCloseTo(0.00045, 8);
    expect(res.body.billedByCurrency.USD).toBeCloseTo(0.0006, 8);
    expect(res.body.breakdown).toHaveLength(2);
    expect(res.body.breakdown[0]).toEqual({
      messageId: "msg-1",
      promptCost: 0.00015,
      completionCost: 0.0003,
      totalCost: 0.00045,
      billedCost: 0.0006,
      currency: "USD",
    });
    expect(res.body.breakdown[1].totalCost).toBeNull(); // N/A row (D2)
    expect(Object.keys(res.body.totalByCurrency)).toEqual(["USD"]); // no cross-currency sum (D3)
    // quick 261015-p1d (D-3) + 2026-11-18 SQL port: the WHERE contract now
    // lives in the parameterized SQL; the org filter is explicit because raw
    // SQL bypasses the tenant extension.
    const query = (prisma as any).$queryRaw as jest.Mock;
    expect(query).toHaveBeenCalledTimes(1);
    expect(prisma.workspaceTokenUsage.findMany as jest.Mock).not.toHaveBeenCalled();
    const arg = query.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(arg.sql).toContain('"organizationId" = ?');
    expect(arg.sql).toContain('AND "workspaceId" = ?');
    expect(arg.sql).toContain('AND "chatId" = ?');
    expect(arg.sql).toContain('ORDER BY "createdAt" ASC');
    expect(arg.sql).not.toContain('"userId"');
    expect(arg.values).toEqual(["org-default", "ws-1", "c-1"]);
    // Phase 274 (D-04): the chat lookup selects createdBy + deletedAt.
    const lookup = (prisma.chat.findFirst as jest.Mock).mock.calls[0][0];
    expect(lookup.select).toEqual(
      expect.objectContaining({ createdBy: true, deletedAt: true, workspaceId: true }),
    );
    expect(lookup.select).not.toEqual({ id: true });
  });

  it("returns 404 Chat not found for an inaccessible chat (canAccessChat denial)", async () => {
    grants.clear();
    const res = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
    expect((prisma as any).$queryRaw as jest.Mock).not.toHaveBeenCalled();
  });

  it("returns 404 Chat not found for an absent chat", async () => {
    (prisma.chat.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Chat not found" });
  });

  it("explicit-mode admin without a grant is denied; full-mode admin is allowed", async () => {
    grants.clear();
    privacyMode = "explicit";
    const denied = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
    expect(denied.status).toBe(404);
    expect(denied.body).toEqual({ error: "Chat not found" });

    privacyMode = "full";
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue([
      {
        messageId: "msg-1",
        promptCost: 0.00015,
        completionCost: 0.0003,
        totalCost: 0.00045,
        billedCost: 0.0006,
        currency: "USD",
        currencyTotal: 0.00045,
        currencyBilled: 0.0006,
      },
    ]);
    const allowed = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
    expect(allowed.status).toBe(200);
    expect(allowed.body.totalByCurrency.USD).toBeCloseTo(0.00045, 8);
  });

  it("per-chat cost ignores the retired requireWorkspaceAccess gate (403 flag has no effect)", async () => {
    (globalThis as any).__notMember = true;
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue([]);
    const res = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
    expect(res.status).toBe(200);
  });
});

describe("GET /:workspaceId/cost/today (MCC-02, D5)", () => {
  it("returns today's per-currency totals for a member", async () => {
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue([
      { currency: "USD", totalCost: 0.00045, billedCost: 0.00045 },
    ]);
    const res = await request(costApp()).get("/api/workspaces/ws-1/cost/today");
    expect(res.status).toBe(200);
    expect(res.body.totalByCurrency.USD).toBeCloseTo(0.00045, 8);
    expect(res.body.billedByCurrency.USD).toBeCloseTo(0.00045, 8);
    const query = (prisma as any).$queryRaw as jest.Mock;
    expect(query).toHaveBeenCalledTimes(1);
    const arg = query.mock.calls[0][0] as { sql: string; values: unknown[] };
    expect(arg.sql).toContain('AND "createdAt" >= ?::timestamp');
    // Same bound, read without identifier quotes (the grep gate's form).
    expect(arg.sql.replace(/"/g, "")).toContain("createdAt >= ?::timestamp");
    expect(arg.sql).not.toContain('"userId"');
    expect(arg.values[0]).toBe("org-default");
    expect(arg.values[1]).toBe("ws-1");
    expect(typeof arg.values[2]).toBe("string");
    expect(String(arg.values[2])).not.toMatch(/Z$/);
  });

  it("rejects an explicit-mode admin without a workspace grant (privacy-aware gate)", async () => {
    grants.clear();
    privacyMode = "explicit";
    const res = await request(costApp()).get("/api/workspaces/ws-1/cost/today");
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Workspace not found" });
    expect((prisma as any).$queryRaw as jest.Mock).not.toHaveBeenCalled();
  });

  it("allows a full-mode admin without a workspace grant (admin bypass kept in full)", async () => {
    grants.clear();
    privacyMode = "full";
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue([]);
    const res = await request(costApp()).get("/api/workspaces/ws-1/cost/today");
    expect(res.status).toBe(200);
  });
});

describe("system analytics cost endpoints (permission-gated, per-currency — D8 + 214 D-03)", () => {
  it("GET /cost?days=30 → per-currency daily aggregates", async () => {
    // Debug 2026-11-18 (analytics-sql-aggregation): one SQL aggregate feeds
    // the daily rows; the per-currency totals reduce from that same snapshot.
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue([
      { date: "2026-09-24", currency: "USD", promptCost: 5, completionCost: 8, totalCost: 13 },
    ]);
    const res = await request(analyticsApp()).get("/api/system/analytics/cost?days=30");
    expect(res.status).toBe(200);
    expect(res.body.totalByCurrency.USD).toBeCloseTo(13, 6);
    expect(res.body.daily).toEqual([
      { date: "2026-09-24", currency: "USD", promptCost: 5, completionCost: 8, totalCost: 13 },
    ]);
  });

  it("GET /api/system/analytics/cost-by-model → per-model per-currency rows (where present: time-bound + no userId for the admin fixture)", async () => {
    (prisma.workspaceTokenUsage.groupBy as jest.Mock).mockResolvedValue([
      { model: "m", currency: "USD", _sum: { promptCost: 2, completionCost: 3, totalCost: 5 } },
    ]);
    const res = await request(analyticsApp()).get("/api/system/analytics/cost-by-model");
    expect(res.status).toBe(200);
    expect(res.body.byModel).toHaveLength(1);
    expect(res.body.byModel[0].model).toBe("m");
    expect(res.body.byModel[0].totalCost).toBe(5);
    // Phase 214 (D-05): the groupBy now carries a where — createdAt bound
    // present; the admin fixture resolves a null scope → NO userId key.
    const callArg = (prisma.workspaceTokenUsage.groupBy as jest.Mock).mock.calls[0][0];
    expect(callArg.where.createdAt).toBeDefined();
    expect(callArg.where.userId).toBeUndefined();
  });

  it("403 without analytics:read (permission gate — Phase 214 D-01 swap)", async () => {
    (globalThis as any).__noPermission = true;
    const res = await request(analyticsApp()).get("/api/system/analytics/cost?days=30");
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
  });
});

describe("Phase 277 (RBAC-03) — mode x surface matrix: none, granted-admin and owner rows", () => {
  const chatCostRows = [
    {
      messageId: "msg-1",
      promptCost: 0.00015,
      completionCost: 0.0003,
      totalCost: 0.00045,
      billedCost: 0.0006,
      currency: "USD",
      currencyTotal: 0.00045,
      currencyBilled: 0.0006,
    },
  ];
  const todayRows = [
    { currency: "USD", totalCost: 0.00045, billedCost: 0.00045 },
  ];

  it("per-chat cost: none-mode admin without a grant mirrors explicit 404 Chat not found", async () => {
    grants.clear();
    asAdmin();

    privacyMode = "explicit";
    const explicit = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
    privacyMode = "none";
    const none = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Chat not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect((prisma as any).$queryRaw as jest.Mock).not.toHaveBeenCalled();
  });

  it("per-chat cost: viewer-granted admin reaches the owner result in full, explicit and none", async () => {
    grants = new Map([["u-admin:ws-1", "viewer"]]);
    asAdmin();
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue(chatCostRows);

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
      expect(res.status).toBe(200);
      expect(res.body.totalByCurrency.USD).toBeCloseTo(0.00045, 8);
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(adminBodies[i]).toEqual(adminBodies[0]);
    }

    grants = new Map([["u-owner:ws-1", "owner"]]);
    asOwner();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body).toEqual(adminBodies[0]);
    }
  });

  it("per-chat cost: owner non-admin reads cost in full, explicit and none", async () => {
    grants = new Map([["u-owner:ws-1", "owner"]]);
    asOwner();
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue(chatCostRows);

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(costApp()).get("/api/workspaces/ws-1/chats/c-1/cost");
      expect(res.status).toBe(200);
      expect(res.body.totalByCurrency.USD).toBeCloseTo(0.00045, 8);
    }
  });

  it("workspace /cost/today: none-mode admin without a grant mirrors explicit 404 Workspace not found", async () => {
    grants.clear();
    asAdmin();

    privacyMode = "explicit";
    const explicit = await request(costApp()).get("/api/workspaces/ws-1/cost/today");
    privacyMode = "none";
    const none = await request(costApp()).get("/api/workspaces/ws-1/cost/today");

    expect(explicit.status).toBe(404);
    expect(explicit.body).toEqual({ error: "Workspace not found" });
    expect(none.status).toBe(explicit.status);
    expect(none.body).toEqual(explicit.body);
    expect((prisma as any).$queryRaw as jest.Mock).not.toHaveBeenCalled();
  });

  it("workspace /cost/today: viewer-granted admin reaches the owner result in full, explicit and none", async () => {
    grants = new Map([["u-admin:ws-1", "viewer"]]);
    asAdmin();
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue(todayRows);

    const adminBodies: unknown[] = [];
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(costApp()).get("/api/workspaces/ws-1/cost/today");
      expect(res.status).toBe(200);
      expect(res.body.totalByCurrency.USD).toBeCloseTo(0.00045, 8);
      adminBodies.push(res.body);
    }
    for (let i = 1; i < adminBodies.length; i++) {
      expect(adminBodies[i]).toEqual(adminBodies[0]);
    }

    grants = new Map([["u-owner:ws-1", "owner"]]);
    asOwner();
    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const ownerRes = await request(costApp()).get("/api/workspaces/ws-1/cost/today");
      expect(ownerRes.status).toBe(200);
      expect(ownerRes.body).toEqual(adminBodies[0]);
    }
  });

  it("workspace /cost/today: owner non-admin reads cost in full, explicit and none", async () => {
    grants = new Map([["u-owner:ws-1", "owner"]]);
    asOwner();
    ((prisma as any).$queryRaw as jest.Mock).mockResolvedValue(todayRows);

    for (const mode of ["full", "explicit", "none"] as const) {
      privacyMode = mode;
      const res = await request(costApp()).get("/api/workspaces/ws-1/cost/today");
      expect(res.status).toBe(200);
      expect(res.body.totalByCurrency.USD).toBeCloseTo(0.00045, 8);
    }
  });
});