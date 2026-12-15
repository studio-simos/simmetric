// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 269 (SPEND-VIEW-02, D-03/D-09/D-10) — /api/system/analytics/spend
 * route visibility matrix on the heavy-mock idiom
 * (analyticsVisibilityRoutes.test.ts pattern): the prisma singleton is
 * jest.mocked, the auth chain runs REAL (verifyToken → getCachedUserWithRoles
 * → mocked prisma), the tenant context resolves through the mocked membership
 * lookup, the permission gate runs REAL (requirePermission("analytics:read")),
 * the visibility scope resolves through the REAL getVisibilityScope on the
 * mocked sponsorship table, and the handler delegates to the REAL
 * getSpendAggregation whose Prisma.Sql boundary is inspected directly.
 *
 * Data-access boundary: raw SQL bypasses scopedPrisma, so the pins inspect the
 * Prisma.Sql object passed to $queryRaw: the SQL text must carry the explicit
 * `"organizationId" = ?` filter, the bucket-aware visible-set arms only for a
 * restricted scope, and the bound values must carry the org id, the UTC
 * `since` string and the visible array. A foreign id is never a bound
 * parameter, so it cannot appear in an aggregate — no post-fetch filter.
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => {
    const prisma: Record<string, any> = {
      $transaction: jest.fn(),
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
  // Delegates to the REAL epoch predicate lazily (avoids the authService →
  // agencyUserService → authService eager-cycle hazard).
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

const ORG_ID = "org-269-unit-1";
const ADMIN_ID = "user-admin-269";
const SPONSOR_ID = "user-sponsor-269";
const SUB_ID = "user-sub-269";
const SELF_ID = "user-plain-269";
const FOREIGN_ID = "user-foreign-269";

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
  // analytics:read is delegable (D-02) — a plain user holding it via
  // permissionOverrides sees their OWN statistics only (the scope floor).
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

/** Raw aggregation row as PostgreSQL returns it from getSpendAggregation. */
function spendRawRow(overrides: Record<string, unknown> = {}) {
  return {
    currency: "USD",
    principal_type: "widget",
    principal_id: "widget-269",
    principal_name: "Support widget",
    runs: 2,
    tokens: 1500,
    original: 1.25,
    billed: 1.5,
    unpriced: 0,
    null_currency: 0,
    chatless: 0,
    dangling_chat: 0,
    soft_deleted_chat: 0,
    ...overrides,
  };
}

/** Inspect the Prisma.Sql object passed to $queryRaw: `.sql` renders `?`
 * placeholders, `.values` carries the bound parameters. */
function sqlArgAt(mock: jest.Mock, index = 0): { sql: string; values: unknown[] } {
  const arg = mock.mock.calls[index]?.[0] as { sql?: string; values?: unknown[] } | undefined;
  return { sql: String(arg?.sql ?? ""), values: (arg?.values ?? []) as unknown[] };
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

// ===== /spend =====
describe("GET /api/system/analytics/spend (Phase 269 D-03/D-09 — SQL aggregate boundary)", () => {
  it("admin → 200 with days, currencies, buckets and defaultOrg", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([spendRawRow()]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend?days=30")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      days: 30,
      currencies: [
        {
          currency: "USD",
          original: 1.25,
          billed: 1.5,
          principals: [
            {
              type: "widget",
              id: "widget-269",
              name: "Support widget",
              runs: 2,
              tokens: 1500,
              original: 1.25,
              billed: 1.5,
            },
          ],
        },
      ],
      buckets: {
        unpriced: 0,
        nullCurrency: 0,
        orphans: { chatless: 0, danglingChat: 0, softDeletedChat: 0 },
      },
      defaultOrg: null,
    });
    expect(p.workspaceTokenUsage.findMany).not.toHaveBeenCalled();
    expect(p.workspaceTokenUsage.groupBy).not.toHaveBeenCalled();
  });

  it("admin → SQL boundary carries the explicit org filter and NO visible-set arm", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(p.$queryRaw).toHaveBeenCalledTimes(1);
    const { sql, values } = sqlArgAt(p.$queryRaw);
    expect(sql).toContain('FROM "workspace_token_usage"');
    expect(sql).toContain('"organizationId" = ?'); // TENANT SAFETY: explicit org
    expect(sql).not.toContain("= ANY("); // admin arm adds NOTHING
    expect(values).toHaveLength(2); // [orgId, sinceUtc]
    expect(values[0]).toBe(ORG_ID);
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled(); // admin short-circuit
  });

  it("days=999 clamps to 365 and the response echoes the clamped value", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend?days=999")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(res.body.days).toBe(365);
    const since = sqlArgAt(p.$queryRaw).values[1] as string;
    expect(Math.abs(Date.parse(`${since}Z`) - (Date.now() - 365 * DAY_MS))).toBeLessThan(5000);
  });
});

describe("GET /api/system/analytics/spend — visibility matrix (Phase 269 D-09/D-10)", () => {
  it("agency → 200 with visibleUserIds = [self, ...subUserIds] bound to the = ANY arms", async () => {
    mockActorUser(agencyPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([
      spendRawRow({ principal_type: "user", principal_id: SUB_ID, principal_name: "sub" }),
    ]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    const { sql, values } = sqlArgAt(p.$queryRaw);
    expect(sql).toContain('"organizationId" = ?'); // tenant filter still explicit
    expect(sql.match(/= ANY\(\?::text\[\]\)/g) ?? []).toHaveLength(3); // widget + connector + user arms
    expect(sql).toContain('w."createdBy" = ANY(?::text[])');
    expect(sql).toContain('co."createdBy" = ANY(?::text[])');
    expect(sql).toContain('r."userId" = ANY(?::text[])');
    expect(values[0]).toBe(ORG_ID);
    expect(values).toContainEqual([SPONSOR_ID, SUB_ID]);
    // The foreign id is not a bound parameter, so the SQL can never return
    // that user's rows — there is no post-fetch filter to rescue a leak.
    expect(values).not.toContainEqual(expect.arrayContaining([FOREIGN_ID]));
  });

  it("delegated analytics:read user → 200 self-only visible set", async () => {
    mockActorUser(userWithPermissionPayload);
    mockSponsorship([]); // no sponsorships — self-only floor
    (p.$queryRaw as jest.Mock).mockResolvedValue([
      spendRawRow({ principal_type: "user", principal_id: SELF_ID, principal_name: "plain" }),
    ]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    const { sql, values } = sqlArgAt(p.$queryRaw);
    expect(sql.match(/= ANY\(\?::text\[\]\)/g) ?? []).toHaveLength(3);
    expect(values).toContainEqual([SELF_ID]);
  });

  it("caller without analytics:read → 403 and $queryRaw is NOT called", async () => {
    mockActorUser(userWithoutPermissionPayload);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend")
      .set(AUTH(userToken()));

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Insufficient permissions" });
    expect(p.$queryRaw).not.toHaveBeenCalled();
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled(); // gate BEFORE scope
  });

  it("sponsorship lookup runs exactly once per request and a revocation applies on the next request", async () => {
    mockActorUser(agencyPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);
    mockSponsorship([SUB_ID]);

    const app = makeApp("/api/system/analytics", analyticsRoutes);

    const first = await request(app)
      .get("/api/system/analytics/spend")
      .set(AUTH(agencyToken()));

    expect(first.status).toBe(200);
    expect(p.userSponsorship.findMany).toHaveBeenCalledTimes(1);
    expect(p.userSponsorship.findMany).toHaveBeenCalledWith({
      where: { sponsorId: SPONSOR_ID, deletedAt: null },
      select: { subUserId: true },
    });
    expect(sqlArgAt(p.$queryRaw, 0).values).toContainEqual([SPONSOR_ID, SUB_ID]);

    // Revoke the sponsorship: the second request must see [self] only (no caching).
    mockSponsorship([]);
    const second = await request(app)
      .get("/api/system/analytics/spend")
      .set(AUTH(agencyToken()));

    expect(second.status).toBe(200);
    expect(p.userSponsorship.findMany).toHaveBeenCalledTimes(2); // once per request
    expect(sqlArgAt(p.$queryRaw, 1).values).toContainEqual([SPONSOR_ID]);
    expect(sqlArgAt(p.$queryRaw, 1).values).not.toContainEqual([SPONSOR_ID, SUB_ID]);
  });
});

describe("GET /api/system/analytics/spend — days clamp (Phase 269 D-03, T-269-06)", () => {
  it("no days defaults to 30 on both the response and the bound since", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(res.body.days).toBe(30);
    const since = sqlArgAt(p.$queryRaw).values[1] as string;
    expect(Math.abs(Date.parse(`${since}Z`) - (Date.now() - 30 * DAY_MS))).toBeLessThan(5000);
  });

  it("days=-5 clamps to 1 on both the response and the bound since", async () => {
    mockActorUser(adminPayload);
    (p.$queryRaw as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/system/analytics", analyticsRoutes))
      .get("/api/system/analytics/spend?days=-5")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(res.body.days).toBe(1);
    const since = sqlArgAt(p.$queryRaw).values[1] as string;
    expect(Math.abs(Date.parse(`${since}Z`) - (Date.now() - 1 * DAY_MS))).toBeLessThan(5000);
  });
});
