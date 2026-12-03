// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 214 (VIS-04, D-01..D-05) — /api/system/analytics visibility matrix
 * on the heavy-mock idiom (usersVisibilityRoutes.test.ts pattern): the
 * prisma singleton is jest.mocked, the auth chain runs REAL (verifyToken →
 * getCachedUserWithRoles → mocked prisma; no Redis in unit env), the tenant
 * context resolves through the mocked membership lookup, the permission gate
 * runs REAL (requirePermission("analytics:read")) and the visibility scope
 * resolves through the REAL getVisibilityScope on the mocked sponsorship
 * table.
 *
 * Data-access boundary (debug 2026-11-18 analytics-sql-aggregation):
 *  - /models + /top-users still use findMany; their in-where `userId.in` arm is
 *    the scoping proof.
 *  - /tokens + /cost aggregate through services/tokenUsageAggregationService
 *    ($queryRaw). Raw SQL bypasses scopedPrisma, so the pins inspect the
 *    Prisma.Sql boundary directly: the SQL text must carry the explicit
 *    `"organizationId" = ?` filter, the visibleSet arm (`"userId" = ANY(?)`)
 *    only for a restricted scope, and the bound values must carry the org id
 *    and the visible array. A foreign id is never a bound parameter, so it
 *    cannot appear in an aggregate — no post-fetch filter is involved.
 *
 * Matrix (5 endpoints × 4 roles + cross-cutting pins):
 *  - admin: 200 + boundary pin: org filter present, NO userId arm
 *  - agency (sponsor): 200 + visibleSet arm bound to [self, sub]
 *  - user with delegated analytics:read (permissionOverrides): 200 + self-only
 *  - user without the permission: 403 "Insufficient permissions", query NOT
 *    called (the gate short-circuits BEFORE any scope/aggregate work)
 *  - /cost-by-model: groupBy where pin (createdAt + userId) + days clamp 365
 *  - /tokens + /cost: days cap pinned at 365 on the bound since parameter
 *  - sponsorship resolved EXACTLY once per request (per-request, no caching)
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => {
    const prisma: Record<string, any> = {
      $transaction: jest.fn(),
      // Debug 2026-11-18 (analytics-sql-aggregation): /tokens and /cost now
      // aggregate through the service's parameterized $queryRaw. The scoping
      // assertions inspect the Prisma.Sql boundary (sql text + bound values).
      $queryRaw: jest.fn(),
      workspaceTokenUsage: {
        findMany: jest.fn(),
        groupBy: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
      userSponsorship: {
        findMany: jest.fn(),
      },
      organizationMember: {
        findFirst: jest.fn(),
      },
    };
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) => fn(prisma));
    return prisma;
  };
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});

jest.mock("../services/authService", () => ({
  // quick 261117-jwt-epoch: authMiddleware imports the epoch predicate from
  // this module — delegate to the REAL one, resolved lazily: an eager
  // requireActual during factory evaluation re-enters the
  // authService → agencyUserService → authService cycle and leaves
  // agencyUserService holding a partially initialized export.
  isTokenBeforeCredentialEpoch: (user: { tokensValidAfter?: Date | string | null }, iat: unknown) =>
    jest.requireActual("../services/authService").isTokenBeforeCredentialEpoch(user, iat),
  verifyToken: jest.fn((token: string) =>
    JSON.parse(Buffer.from(token, "base64").toString("utf8")),
  ),
  generateToken: jest.fn((userId: string) =>
    Buffer.from(JSON.stringify({ userId })).toString("base64"),
  ),
  getCachedUserWithRoles: jest.fn(),
  getUserWithRoles: jest.fn(),
  invalidateAuthCache: jest.fn(async () => undefined),
  register: jest.fn(),
  login: jest.fn(),
  requestPasswordReset: jest.fn(),
  confirmPasswordReset: jest.fn(),
}));

jest.mock("../services/tokenRevocation", () => ({
  isTokenRevoked: jest.fn(async () => false),
}));

jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));
jest.mock("../services/mailService", () => ({
  deliverResetLink: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
  sendMail: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
}));

import request from "supertest";
import express from "express";
import { generateToken } from "../services/authService";
import prisma from "../utils/prisma";
import * as authService from "../services/authService";
import { isTokenRevoked } from "../services/tokenRevocation";
import analyticsRoutes from "../routes/analytics";

function makeApp(prefix: string, router: express.Router) {
  const app = express();
  app.use(express.json());
  app.use(prefix, router);
  return app;
}

const ORG_ID = "org-214-unit-1";
const ADMIN_ID = "user-admin-214";
const SPONSOR_ID = "user-sponsor-214";
const SUB_ID = "user-sub-214";
const SELF_ID = "user-plain-214";
const FOREIGN_ID = "user-foreign-214";

const adminPayload = {
  id: ADMIN_ID,
  roles: [
    {
      role: {
        id: "role-admin",
        name: "admin",
        isDefault: true,
        permissions: [{ permissionName: "admin:settings" }, { permissionName: "analytics:read" }],
      },
    },
  ],
};

const agencyPayload = {
  id: SPONSOR_ID,
  roles: [
    {
      role: {
        id: "role-web-agency",
        name: "Web Agency",
        isDefault: false,
        permissions: [
          { permissionName: "agency:users:manage" },
          { permissionName: "eventlog:read" },
          { permissionName: "analytics:read" },
          { permissionName: "chat:write" },
        ],
      },
    },
  ],
};

const userWithPermissionPayload = {
  id: SELF_ID,
  roles: [
    {
      role: {
        name: "user",
        isDefault: true,
        permissions: [{ permissionName: "chat:write" }],
      },
    },
  ],
  // Phase 214 (D-02): analytics:read is DELEGABLE — a plain user holding it
  // via permissionOverrides sees their OWN statistics only (the scope floor).
  permissionOverrides: [{ permissionName: "analytics:read" }],
};

const userWithoutPermissionPayload = {
  id: SELF_ID,
  roles: [
    {
      role: {
        name: "user",
        isDefault: true,
        permissions: [{ permissionName: "chat:write" }],
      },
    },
  ],
};

const p = prisma as unknown as Record<string, any>;

let AUTH_USER_PAYLOAD: unknown = null;
function mockActorUser(payload: unknown) {
  AUTH_USER_PAYLOAD = payload;
}

const DAY_MS = 24 * 3600 * 1000;
function usageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: `wtu-${Math.random().toString(36).slice(2)}`,
    userId: SELF_ID,
    model: "gpt-test",
    modelDisplayName: "GPT Test",
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    promptCost: 0.01,
    completionCost: 0.02,
    totalCost: 0.03,
    currency: "USD",
    createdAt: new Date(Date.now() - 1 * DAY_MS),
    organizationId: ORG_ID,
    ...overrides,
  };
}

/** Inspect the Prisma.Sql object the aggregation service passes to $queryRaw:
 * `.sql` renders `?` placeholders, `.values` carries the bound parameters. */
function sqlArgAt(mock: jest.Mock, index = 0): { sql: string; values: unknown[] } {
  const arg = mock.mock.calls[index]?.[0] as { sql?: string; values?: unknown[] } | undefined;
  return { sql: String(arg?.sql ?? ""), values: (arg?.values ?? []) as unknown[] };
}

/** Aggregated token row as PostgreSQL returns it (::int → JS number). */
function dailyTokenRow(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-01-05",
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    count: 1,
    ...overrides,
  };
}

/** Aggregated cost row as PostgreSQL returns it (::double precision → number). */
function dailyCostRow(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-01-05",
    currency: "USD",
    promptCost: 0.01,
    completionCost: 0.02,
    totalCost: 0.03,
    ...overrides,
  };
}

function mockSponsorship(rows: string[]) {
  (p.userSponsorship.findMany as jest.Mock).mockResolvedValue(
    rows.map((id) => ({ subUserId: id })),
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  (authService.verifyToken as jest.Mock).mockImplementation((token: string) =>
    JSON.parse(Buffer.from(token, "base64").toString("utf8")),
  );
  (authService.generateToken as jest.Mock).mockImplementation((userId: string) =>
    Buffer.from(JSON.stringify({ userId })).toString("base64"),
  );
  (authService.getCachedUserWithRoles as jest.Mock).mockImplementation(async () => AUTH_USER_PAYLOAD);
  (isTokenRevoked as jest.Mock).mockImplementation(async () => false);
  AUTH_USER_PAYLOAD = null;
  (p.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    roleInOrg: "member",
  });
  // Default sponsorship: agency sees [self, sub]; overridden per test.
  mockSponsorship([SUB_ID]);
});

const AUTH = (token: string) => ({ Authorization: `Bearer ${token}` });
const adminToken = () => generateToken(ADMIN_ID);
const agencyToken = () => generateToken(SPONSOR_ID);
const userToken = () => generateToken(SELF_ID);

// ===== /tokens =====
describe("GET /api/system/analytics/tokens (Phase 214 D-04 matrix — SQL aggregate boundary)", () => {
  it("admin → 200 with the SQL carrying the org filter and NO userId arm", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([dailyTokenRow()]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/tokens?days=30")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(p.$queryRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = sqlArgAt(p.$queryRaw);
    expect(sql).toContain('"organizationId" = ?'); // TENANT SAFETY: explicit org
    expect(sql).not.toContain('"userId"'); // ARG PIN: admin arm adds NOTHING
    expect(values[0]).toBe(ORG_ID);
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled();
    expect(res.body).toEqual([dailyTokenRow()]);
  });

  it("agency → 200 scoped to [self, sub] — foreign users can never cross the query boundary", async () => {
    mockActorUser(agencyPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([
      dailyTokenRow({ totalTokens: 200, count: 2 }),
    ]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/tokens")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    const { sql, values } = sqlArgAt(p.$queryRaw);
    expect(sql).toContain('AND "userId" = ANY(?::text[])'); // visibleSet arm
    expect(values).toContainEqual([SPONSOR_ID, SUB_ID]);
    // The foreign id is not a bound parameter, so the SQL can never return
    // that user's rows — there is no post-fetch filter to rescue a leak.
    expect(values).not.toContainEqual(expect.arrayContaining([FOREIGN_ID]));
    expect(res.body).toEqual([dailyTokenRow({ totalTokens: 200, count: 2 })]);
  });

  it("user with delegated analytics:read → 200 self-only (D-02 scope floor)", async () => {
    mockActorUser(userWithPermissionPayload);
    mockSponsorship([]); // no sponsorships — self-only floor
    (p.$queryRaw as jest.Mock).mockResolvedValue([dailyTokenRow()]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/tokens")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    const { values } = sqlArgAt(p.$queryRaw);
    expect(values).toContainEqual([SELF_ID]);
  });

  it("user WITHOUT the permission → 403 { error: 'Insufficient permissions' } — query NOT called", async () => {
    mockActorUser(userWithoutPermissionPayload);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/tokens")
      .set(AUTH(userToken()));

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(p.$queryRaw).not.toHaveBeenCalled();
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled(); // gate BEFORE scope
  });

  it("days=400 clamps the since bound to 365", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/tokens?days=400")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    const { values } = sqlArgAt(p.$queryRaw);
    // The service binds a UTC wall-clock STRING (no offset) so the cast to
    // `timestamp` cannot be shifted by the session TimeZone.
    const since = values[1] as string;
    const expected = new Date();
    expected.setDate(expected.getDate() - 365);
    expect(Math.abs(Date.parse(`${since}Z`) - expected.getTime())).toBeLessThan(5000);
  });
});

// ===== /models =====
describe("GET /api/system/analytics/models (Phase 214 D-04 matrix)", () => {
  it("admin → 200, where has NO userId key; take:10000 preserved", async () => {
    mockActorUser(adminPayload);
    (p.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([
      usageRow({ model: "m1" }),
      usageRow({ model: "m2" }),
    ]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/models")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    const callArg = (p.workspaceTokenUsage.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.where.userId).toBeUndefined();
    expect(callArg.take).toBe(10000); // CSW-06 D-07 bound preserved
  });

  it("agency → 200 with the visibleSet arm; per-model rows computed from scoped rows only", async () => {
    mockActorUser(agencyPayload);
    (p.workspaceTokenUsage.findMany as jest.Mock).mockImplementation(async (args: any) => {
      const inSet = args?.where?.userId?.in as string[];
      return [
        usageRow({ userId: SPONSOR_ID, model: "m1" }),
        usageRow({ userId: SUB_ID, model: "m2" }),
        usageRow({ userId: FOREIGN_ID, model: "m3" }),
      ].filter((r) => inSet.includes(r.userId));
    });

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/models")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    expect(p.workspaceTokenUsage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: [SPONSOR_ID, SUB_ID] } }),
      }),
    );
    expect(res.body.map((r: any) => r.model).sort()).toEqual(["m1", "m2"]); // no foreign m3
  });

  it("user with permission → 200 self-only arm", async () => {
    mockActorUser(userWithPermissionPayload);
    mockSponsorship([]);
    (p.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([usageRow()]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/models")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    expect(p.workspaceTokenUsage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: [SELF_ID] } }),
      }),
    );
  });

  it("user without permission → 403, query NOT called", async () => {
    mockActorUser(userWithoutPermissionPayload);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/models")
      .set(AUTH(userToken()));

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(p.workspaceTokenUsage.findMany).not.toHaveBeenCalled();
  });
});

// ===== /top-users =====
describe("GET /api/system/analytics/top-users (Phase 214 D-04 matrix)", () => {
  it("admin → 200 unfiltered; enrichment runs on the returned rows", async () => {
    mockActorUser(adminPayload);
    (p.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([
      usageRow({ userId: SPONSOR_ID, totalTokens: 500 }),
    ]);
    (p.user.findUnique as jest.Mock).mockImplementation(async (args: any) => ({
      id: args.where.id,
      username: `username-${args.where.id}`,
      email: `${args.where.id}@example.com`,
    }));

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/top-users")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    const callArg = (p.workspaceTokenUsage.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.where.userId).toBeUndefined(); // ARG PIN
    expect(res.body[0]).toMatchObject({ userId: SPONSOR_ID, username: `username-${SPONSOR_ID}` });
  });

  it("agency → 200 rollup of [self, sub]; the FOREIGN user never appears (exclusion pin)", async () => {
    mockActorUser(agencyPayload);
    (p.workspaceTokenUsage.findMany as jest.Mock).mockImplementation(async (args: any) => {
      const inSet = args?.where?.userId?.in as string[];
      return [
        usageRow({ userId: SPONSOR_ID, totalTokens: 300 }),
        usageRow({ userId: SUB_ID, totalTokens: 300 }),
        usageRow({ userId: FOREIGN_ID, totalTokens: 100000 }), // would dominate if leaked
      ].filter((r) => inSet.includes(r.userId));
    });
    (p.user.findUnique as jest.Mock).mockImplementation(async (args: any) => ({
      id: args.where.id,
      username: `username-${args.where.id}`,
      email: `${args.where.id}@example.com`,
    }));

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/top-users")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    expect(p.workspaceTokenUsage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: [SPONSOR_ID, SUB_ID] } }),
      }),
    );
    const ids = res.body.map((r: any) => r.userId);
    expect(ids).toContain(SPONSOR_ID);
    expect(ids).toContain(SUB_ID);
    expect(ids).not.toContain(FOREIGN_ID); // foreign data never enriches
    expect(p.user.findUnique).not.toHaveBeenCalledWith({ where: { id: FOREIGN_ID } });
  });

  it("user with permission → 200 self-only", async () => {
    mockActorUser(userWithPermissionPayload);
    mockSponsorship([]);
    (p.workspaceTokenUsage.findMany as jest.Mock).mockResolvedValue([usageRow()]);
    (p.user.findUnique as jest.Mock).mockResolvedValue({ id: SELF_ID, username: "u", email: "e" });

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/top-users")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    expect(p.workspaceTokenUsage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: [SELF_ID] } }),
      }),
    );
  });

  it("user without permission → 403, query NOT called", async () => {
    mockActorUser(userWithoutPermissionPayload);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/top-users")
      .set(AUTH(userToken()));

    expect(res.status).toBe(403);
    expect(p.workspaceTokenUsage.findMany).not.toHaveBeenCalled();
  });
});

// ===== /cost =====
describe("GET /api/system/analytics/cost (Phase 214 D-03/D-04 — SQL aggregate boundary)", () => {
  it("admin → 200 per-currency arms unchanged; the query carries the org and NO userId arm", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([
      dailyCostRow({ date: "2026-09-24", currency: "EUR", promptCost: 0.1, completionCost: 0.2, totalCost: 0.5 }),
    ]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost?days=30")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      days: 30,
      daily: [
        { date: "2026-09-24", currency: "EUR", promptCost: 0.1, completionCost: 0.2, totalCost: 0.5 },
      ],
      totalByCurrency: { EUR: 0.5 },
    });
    expect(p.$queryRaw).toHaveBeenCalledTimes(1); // one snapshot for daily + totals
    const { sql, values } = sqlArgAt(p.$queryRaw);
    expect(sql).toContain('"organizationId" = ?'); // TENANT SAFETY
    expect(sql).not.toContain('"userId"'); // ARG PIN
    expect(sql).toContain('AND "totalCost" IS NOT NULL'); // 203 D8 shape preserved
    expect(values[0]).toBe(ORG_ID);
  });

  it("agency → 200 with the visibleSet arm (costs scoped like every other endpoint — D-03)", async () => {
    mockActorUser(agencyPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([dailyCostRow({ totalCost: 1 })]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    expect(res.body.totalByCurrency).toEqual({ USD: 1 });
    const { sql, values } = sqlArgAt(p.$queryRaw);
    expect(sql).toContain('AND "userId" = ANY(?::text[])');
    expect(values).toContainEqual([SPONSOR_ID, SUB_ID]);
    // The foreign user is absent from the bound set — their cost can never be
    // aggregated, and there is no post-fetch filter that could leak it.
    expect(values).not.toContainEqual(expect.arrayContaining([FOREIGN_ID]));
  });

  it("user with permission → 200 self-only arm", async () => {
    mockActorUser(userWithPermissionPayload);
    mockSponsorship([]);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    expect(sqlArgAt(p.$queryRaw).values).toContainEqual([SELF_ID]);
  });

  it("user without permission → 403, query NOT called", async () => {
    mockActorUser(userWithoutPermissionPayload);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost")
      .set(AUTH(userToken()));

    expect(res.status).toBe(403);
    expect(p.$queryRaw).not.toHaveBeenCalled();
  });

  it("days=400 clamps the since bound to 365 (the /cost mirror)", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost?days=400")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    const since = sqlArgAt(p.$queryRaw).values[1] as string;
    const expected = Date.now() - 365 * DAY_MS;
    expect(Math.abs(Date.parse(`${since}Z`) - expected)).toBeLessThan(5000);
  });
});

// ===== /cost-by-model =====
describe("GET /api/system/analytics/cost-by-model (Phase 214 D-04/D-05 — the raw groupBy gets its where)", () => {
  it("admin → 200 { byModel } with where carrying createdAt but NO userId key", async () => {
    mockActorUser(adminPayload);
    (p.workspaceTokenUsage.groupBy as jest.Mock).mockResolvedValue([
      { model: "m1", currency: "USD", _sum: { promptCost: 1, completionCost: 2, totalCost: 3 } },
    ]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost-by-model")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(res.body.byModel).toHaveLength(1);
    expect(res.body.byModel[0]).toMatchObject({ model: "m1", currency: "USD", totalCost: 3 });
    const callArg = (p.workspaceTokenUsage.groupBy as jest.Mock).mock.calls[0][0];
    expect(callArg.where.userId).toBeUndefined(); // ARG PIN: admin shape unchanged
    expect(callArg.where.createdAt).toBeDefined(); // D-05 time-bound present
    expect(callArg.by).toEqual(["model", "currency"]);
  });

  it("agency → 200 with the groupBy where carrying the visibleSet arm (SC-3)", async () => {
    mockActorUser(agencyPayload);
    (p.workspaceTokenUsage.groupBy as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost-by-model")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    expect(p.workspaceTokenUsage.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: [SPONSOR_ID, SUB_ID] } }),
      }),
    );
  });

  it("user with permission → 200 self-only groupBy arm", async () => {
    mockActorUser(userWithPermissionPayload);
    mockSponsorship([]);
    (p.workspaceTokenUsage.groupBy as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost-by-model")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    expect(p.workspaceTokenUsage.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: [SELF_ID] } }),
      }),
    );
  });

  it("user without permission → 403, groupBy NOT called", async () => {
    mockActorUser(userWithoutPermissionPayload);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost-by-model")
      .set(AUTH(userToken()));

    expect(res.status).toBe(403);
    expect(p.workspaceTokenUsage.groupBy).not.toHaveBeenCalled();
  });

  it("days=400 clamps the since bound to 365 (D-05 cap — the /cost mirror)", async () => {
    mockActorUser(adminPayload);
    (p.workspaceTokenUsage.groupBy as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/cost-by-model?days=400")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    const callArg = (p.workspaceTokenUsage.groupBy as jest.Mock).mock.calls[0][0];
    const since = callArg.where.createdAt.gte as Date;
    const expected = Date.now() - 365 * DAY_MS;
    expect(Math.abs((since as Date).getTime() - expected)).toBeLessThan(5000);
  });
});

// ===== cross-cutting pins =====
describe("Phase 214 cross-cutting scope pins", () => {
  it("the visibleSet resolves EXACTLY ONCE per request (per-request, no per-query re-resolution, no caching)", async () => {
    mockActorUser(agencyPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([dailyTokenRow()]);

    await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/tokens")
      .set(AUTH(agencyToken()));

    expect(p.userSponsorship.findMany).toHaveBeenCalledTimes(1);
    expect(p.userSponsorship.findMany).toHaveBeenCalledWith({
      where: { sponsorId: SPONSOR_ID, deletedAt: null },
      select: { subUserId: true },
    });
  });

  it("/tokens response-shape stability for admins (field-identical rows — no contract drift)", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([dailyTokenRow()]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/tokens")
      .set(AUTH(adminToken()));

    expect(res.body[0]).toEqual({
      date: "2026-01-05",
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      count: 1,
    });
  });
});