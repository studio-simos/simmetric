// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 214 (VIS-05, D-06..D-09) — widget-analytics visibility matrix on the
 * heavy-mock idiom (analyticsVisibilityRoutes.test.ts pattern): the prisma
 * singleton is jest.mocked, the auth chain runs REAL (verifyToken →
 * getCachedUserWithRoles → mocked prisma), the tenant context resolves
 * through the mocked membership lookup, the permission gate runs REAL
 * (requirePermission("analytics:read")) and the visibility scope resolves
 * through the REAL getVisibilityScope on the mocked sponsorship table.
 *
 * Scoping semantics (D-06): the user dimension of widget analytics IS widget
 * OWNERSHIP (Widget.createdBy) — WidgetEvent/WidgetSession carry no user.
 * The ownership projection is ONE prisma.widget.findMany({ where: { createdBy
 * : { in: visibleUserIds } }, select: { id: true } }); the projected id set
 * AND-merges into the widgetEvent where as `widgetId: { in: [...] }`.
 *
 * Pins:
 *  - admin: 200, service receives visibleWidgetIds=null → where carries NO
 *    widgetId-in key (byte-identical admin shape); widgetId param used as-is
 *  - agency: visible widgets = [own, sub-owned]; where carries the IN arm;
 *    foreign widgetId → 200 EMPTY payload and widgetEvent.findMany NOT
 *    called (D-07 explicit no-match — the query is skipped, not a no-op filter)
 *  - sub-route GET /analytics/widgets: admin = full org list (NO where),
 *    agency = createdBy ∈ visibleSet (arg pin), {id,name} shape
 *  - no-perm holders: 403 "Insufficient permissions" on all 4 routes, zero queries
 *  - CRUD freeze (D-09): agency PUT /:id and GET / → 403 "Admin access required"
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => {
    const prisma: Record<string, any> = {
      $transaction: jest.fn(),
      widget: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        findUnique: jest.fn(),
      },
      // WOWN-01: the settings-access resolver's grant arm (261005-scn).
      widgetUser: {
        findFirst: jest.fn(),
      },
      widgetEvent: {
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
      },
      widgetSession: {
        findMany: jest.fn(),
        update: jest.fn(),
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

// Community freeze (server license fix): the PUT /:id route is now gated by
// requireFeature("widget_enabled") BEFORE the access resolver — without a
// mock the REAL licenseService resolves Community in unit tests and the
// settings-doctrine 404s turn into 402s. The suite models an Enterprise
// install. NOTE: the beforeEach below runs resetAllMocks — erasing mock
// factory impls — so the flag is RE-ARMED there (widgetOwnership.test.ts
// learned this pitfall; it downgraded to clearAllMocks, this suite keeps
// resetAllMocks for its own reasons and re-arms instead).
jest.mock("../services/licenseService", () => ({
  isFeatureEnabled: jest.fn(() => true),
  getLicenseInfo: jest.fn(() => ({
    tier: "enterprise",
    licensee: "WOWN-visibility",
    expiresAt: null,
    features: {},
    valid: true,
  })),
  getFeatureLimit: jest.fn(() => Infinity),
  initLicense: jest.fn(() => ({
    tier: "enterprise",
    licensee: "WOWN-visibility",
    expiresAt: null,
    features: {},
    valid: true,
  })),
}));

import request from "supertest";
import express from "express";
import { generateToken } from "../services/authService";
import prisma from "../utils/prisma";
import * as authService from "../services/authService";
import { isTokenRevoked } from "../services/tokenRevocation";
import { isFeatureEnabled } from "../services/licenseService";
import widgetRoutes from "../routes/widgets";

function makeApp(prefix: string, router: express.Router) {
  const app = express();
  app.use(express.json());
  app.use(prefix, router);
  return app;
}

const ORG_ID = "org-214-w-unit-1";
const ADMIN_ID = "user-admin-214w";
const SPONSOR_ID = "user-sponsor-214w";
const SUB_USER_ID = "user-sub-214w";
const SELF_ID = "user-plain-214w";

const OWN_WIDGET = "11111111-1111-4111-8111-111111111111";
const SUB_WIDGET = "22222222-2222-4222-8222-222222222222";
const FOREIGN_WIDGET = "33333333-3333-4333-8333-333333333333";
const SELF_WIDGET = "44444444-4444-4444-8444-444444444444";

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
  // sees only the widgets THEY created (the ownership scope floor).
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
function eventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: `we-${Math.random().toString(36).slice(2)}`,
    widgetId: OWN_WIDGET,
    sessionId: null,
    topicCategory: "support",
    hasCitations: true,
    qualityScore: 0.9,
    createdAt: new Date(Date.now() - 1 * DAY_MS),
    ...overrides,
  };
}

/** Sponsorship + ownership projection fixture: the actor resolves
 * visibleUserIds (self + the given sub-users) and the widget.findMany
 * ownership projection applies the createdBy filter the route builds —
 * proving the projection query itself is scoped (a foreign-owned widget row
 * cannot enter). dbRows overrides the staged "DB contents". */
function mockOwnership(
  visibleSubUsers: string[],
  dbRows?: Array<{ id: string; createdBy: string; name: string }>,
) {
  (p.userSponsorship.findMany as jest.Mock).mockResolvedValue(
    visibleSubUsers.map((id) => ({ subUserId: id })),
  );
  const baseRows = [
    { id: OWN_WIDGET, createdBy: SPONSOR_ID, name: "Own" },
    { id: SUB_WIDGET, createdBy: SUB_USER_ID, name: "Sub" },
    { id: FOREIGN_WIDGET, createdBy: "user-foreign-214w", name: "Foreign" },
  ];
  (p.widget.findMany as jest.Mock).mockImplementation(async (args: any) => {
    const inSet = args?.where?.createdBy?.in as string[] | undefined;
    const rows = dbRows ?? baseRows;
    return rows.filter((w) => (inSet ? inSet.includes(w.createdBy) : true));
  });
}

const AUTH = (token: string) => ({ Authorization: `Bearer ${token}` });
const adminToken = () => generateToken(ADMIN_ID);
const agencyToken = () => generateToken(SPONSOR_ID);
const userToken = () => generateToken(SELF_ID);

beforeEach(() => {
  jest.resetAllMocks();
  // Re-arm after resetAllMocks (see the licenseService mock note above): the
  // Community-freeze route gate reads this on every widget WRITE.
  (isFeatureEnabled as jest.Mock).mockImplementation(() => true);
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
});

// ===== admin (terminal — D-06 null scope) =====
describe("widget analytics — admin arms (org-wide, byte-identical shape)", () => {
  it("admin /analytics/daily → 200, where carries NO widgetId-in key (null scope pin)", async () => {
    mockActorUser(adminPayload);
    (p.widgetEvent.findMany as jest.Mock).mockResolvedValue([eventRow()]);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/daily")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    const callArg = (p.widgetEvent.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.where.widgetId).toBeUndefined(); // ARG PIN: no IN arm, no widgetId param
    expect(callArg.where.createdAt).toBeDefined();
    expect(p.widget.findMany).not.toHaveBeenCalled(); // admin skips the projection
  });

  it("admin /analytics/topics → 200 unfiltered; /analytics/summary → 200 unfiltered", async () => {
    mockActorUser(adminPayload);
    (p.widgetEvent.findMany as jest.Mock)
      .mockResolvedValueOnce([eventRow()])
      .mockResolvedValueOnce([eventRow()]);

    const resTopics = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/topics")
      .set(AUTH(adminToken()));
    const resSummary = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/summary")
      .set(AUTH(adminToken()));

    expect(resTopics.status).toBe(200);
    expect(resSummary.status).toBe(200);
    expect(resSummary.body).toMatchObject({ totalConversations: 1 });
    for (const call of (p.widgetEvent.findMany as jest.Mock).mock.calls) {
      expect(call[0].where.widgetId).toBeUndefined(); // no IN arm for the terminal admin
    }
  });

  it("admin with a widgetId param → the param is used AS-IS (single-widget arm, no narrowing)", async () => {
    mockActorUser(adminPayload);
    (p.widgetEvent.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get(`/api/widgets/analytics/summary?widgetId=${FOREIGN_WIDGET}`)
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    const callArg = (p.widgetEvent.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.where.widgetId).toBe(FOREIGN_WIDGET); // pass-through, not an IN arm
  });

  it("admin sub-route → 200 full org list WITHOUT a createdBy filter (arg pin) + {id,name} shape", async () => {
    mockActorUser(adminPayload);
    (p.widget.findMany as jest.Mock).mockResolvedValue([
      { id: OWN_WIDGET, name: "Own" },
      { id: FOREIGN_WIDGET, name: "Other-org-ish" }, // tenantScope would narrow in production; admin arm = no where
    ]);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/widgets")
      .set(AUTH(adminToken()));

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0]).toEqual({ id: OWN_WIDGET, name: "Own" });
    const callArg = (p.widget.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.where).toBeUndefined(); // ARG PIN: admin = no where at all
    expect(callArg.select).toEqual({ id: true, name: true });
    expect(callArg.orderBy).toEqual({ name: "asc" });
  });
});

// ===== agency (sponsor — rollup of self + sub-users) =====
describe("widget analytics — agency arms (D-06 ownership rollup)", () => {
  beforeEach(() => {
    mockActorUser(agencyPayload);
  });

  it("/analytics/daily → 200 with the IN arm over [own, sub-owned] widgets", async () => {
    mockOwnership([SUB_USER_ID]);
    (p.widgetEvent.findMany as jest.Mock).mockImplementation(async (args: any) =>
      [eventRow(), eventRow({ widgetId: SUB_WIDGET })].filter((r) =>
        (args.where.widgetId?.in as string[] | undefined)?.includes(r.widgetId) ?? false,
      ),
    );

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/daily")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    // ARG PIN: the ownership projection query (createdBy ∈ visibleSet).
    expect(p.widget.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdBy: { in: [SPONSOR_ID, SUB_USER_ID] } },
        select: { id: true },
      }),
    );
    // ARG PIN: the projected set AND-merges into the event where.
    expect(p.widgetEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ widgetId: { in: [OWN_WIDGET, SUB_WIDGET] } }),
      }),
    );
  });

  it("/analytics/summary aggregates ONLY the ownership-scoped rows (sub-owned widget events included, foreign excluded)", async () => {
    mockOwnership([SUB_USER_ID]);
    (p.widgetEvent.findMany as jest.Mock).mockImplementation(async (args: any) =>
      [
        eventRow(),
        eventRow({ widgetId: SUB_WIDGET, hasCitations: false, qualityScore: 0.2 }),
        eventRow({ widgetId: FOREIGN_WIDGET, hasCitations: false, qualityScore: 0.0 }),
      ].filter((r) => (args.where.widgetId?.in as string[] | undefined)?.includes(r.widgetId) ?? false),
    );

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/summary")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    expect(p.widgetEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ widgetId: { in: [OWN_WIDGET, SUB_WIDGET] } }),
      }),
    );
    expect(res.body.totalConversations).toBe(2); // foreign row excluded by the QUERY
    expect(res.body.unansweredRate).toBe(0.5);
  });

  it("/analytics/topics → 200 with the IN arm", async () => {
    mockOwnership([SUB_USER_ID]);
    (p.widgetEvent.findMany as jest.Mock).mockImplementation(async (args: any) =>
      [eventRow(), eventRow({ widgetId: SUB_WIDGET, topicCategory: "sales" })].filter((r) =>
        (args.where.widgetId?.in as string[] | undefined)?.includes(r.widgetId) ?? false,
      ),
    );

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/topics")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    expect(p.widgetEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ widgetId: { in: [OWN_WIDGET, SUB_WIDGET] } }),
      }),
    );
  });

  it("sub-route → 200 scoped to the owned widgets (createdBy arg pin), foreign widget never listed", async () => {
    mockOwnership([SUB_USER_ID]);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/widgets")
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    expect(p.widget.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdBy: { in: [SPONSOR_ID, SUB_USER_ID] } },
        select: { id: true, name: true },
      }),
    );
    expect(res.body).toEqual([
      { id: OWN_WIDGET, name: "Own" },
      { id: SUB_WIDGET, name: "Sub" },
    ]);
    expect(res.body.map((w: any) => w.id)).not.toContain(FOREIGN_WIDGET);
  });

  it("D-07: a FOREIGN widgetId in the filter → 200 EMPTY and widgetEvent.findMany NOT called (explicit no-match, never a no-op filter)", async () => {
    mockOwnership([SUB_USER_ID]);

    const resDaily = await request(makeApp("/api/widgets", widgetRoutes))
      .get(`/api/widgets/analytics/daily?widgetId=${FOREIGN_WIDGET}`)
      .set(AUTH(agencyToken()));

    expect(resDaily.status).toBe(200);
    expect(resDaily.body).toEqual([]);
    expect(p.widgetEvent.findMany).not.toHaveBeenCalled(); // the D-07 early-return

    const resTopics = await request(makeApp("/api/widgets", widgetRoutes))
      .get(`/api/widgets/analytics/topics?widgetId=${FOREIGN_WIDGET}`)
      .set(AUTH(agencyToken()));
    expect(resTopics.status).toBe(200);
    expect(resTopics.body).toEqual([]);

    const resSummary = await request(makeApp("/api/widgets", widgetRoutes))
      .get(`/api/widgets/analytics/summary?widgetId=${FOREIGN_WIDGET}`)
      .set(AUTH(agencyToken()));
    expect(resSummary.status).toBe(200);
    expect(resSummary.body).toEqual({ totalConversations: 0, unansweredRate: 0, qualityRate: 0 });
  });

  it("a foreign widgetId NEVER matches even inside the IN-list arm (no enumeration via query shape)", async () => {
    mockOwnership([SUB_USER_ID]);
    (p.widgetEvent.findMany as jest.Mock).mockImplementation(async (args: any) =>
      [eventRow()].filter((r) => (args.where.widgetId?.in as string[] | undefined)?.includes(r.widgetId) ?? false),
    );

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get(`/api/widgets/analytics/daily?widgetId=${OWN_WIDGET}`) // owned → passes the early-return
      .set(AUTH(agencyToken()));

    expect(res.status).toBe(200);
    const callArg = (p.widgetEvent.findMany as jest.Mock).mock.calls[0][0];
    // The owned widgetId rides the IN arm; the where is ownership-scoped by
    // construction — a foreign id could never produce rows.
    expect(callArg.where.widgetId).toEqual({ in: [OWN_WIDGET, SUB_WIDGET] });
  });
});

// ===== plain user with delegated analytics:read (ownership floor) =====
describe("widget analytics — delegated user arms (D-02 scope floor)", () => {
  it("/analytics/daily → 200 scoped to OWN widgets only (self-only floor)", async () => {
    mockActorUser(userWithPermissionPayload);
    mockOwnership([], [{ id: SELF_WIDGET, createdBy: SELF_ID, name: "Mine" }]);
    (p.widgetEvent.findMany as jest.Mock).mockResolvedValue([eventRow({ widgetId: SELF_WIDGET })]);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/daily")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    expect(p.widget.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdBy: { in: [SELF_ID] } },
        select: { id: true },
      }),
    );
    expect(p.widgetEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ widgetId: { in: [SELF_WIDGET] } }),
      }),
    );
  });

  it("sub-route → 200 self-owned widgets only", async () => {
    mockActorUser(userWithPermissionPayload);
    mockOwnership([], [{ id: SELF_WIDGET, createdBy: SELF_ID, name: "Mine" }]);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/widgets")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    expect(p.widget.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { createdBy: { in: [SELF_ID] } },
      }),
    );
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toEqual({ id: SELF_WIDGET, name: "Mine" });
  });

  it("sub-route with a widget the user does NOT own in the DB → empty list (projection intersect)", async () => {
    mockActorUser(userWithPermissionPayload);
    mockOwnership([]); // no SELF-owned widget in the "DB"

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets/analytics/widgets")
      .set(AUTH(userToken()));

    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

// ===== permission gate =====
describe("widget analytics — analytics:read gate (403 arms)", () => {
  it("user WITHOUT the permission → 403 on all 3 analytics routes + sub-route; zero queries", async () => {
    mockActorUser(userWithoutPermissionPayload);
    const token = userToken();

    for (const path of [
      "/api/widgets/analytics/daily",
      "/api/widgets/analytics/topics",
      "/api/widgets/analytics/summary",
      "/api/widgets/analytics/widgets",
    ]) {
      const res = await request(makeApp("/api/widgets", widgetRoutes)).get(path).set(AUTH(token));
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: "Insufficient permissions" });
    }

    expect(p.widgetEvent.findMany).not.toHaveBeenCalled();
    expect(p.widget.findMany).not.toHaveBeenCalled();
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled(); // gate BEFORE scope
  });
});

// ===== CRUD WOWN contract (quick 261005-scn) — was the pre-WOWN "CRUD freeze
// (D-09)" pin (agency PUT → 403 Admin access required / GET → 403). The WOWN
// rework INTENTIONALLY re-arms the CRUD routes: non-admins get creator/grant-
// scoped access (settings-access + list arms). The freeze's ORIGINAL intent
// (the 214 gate-swap must not silently widen CRUD analytics) lives on as the
// analytics-side pins above; these two pins replace the freeze with the NEW
// byte contracts:
describe("widget CRUD WOWN contract — the 261005-scn re-arms", () => {
  it("agency PUT /api/widgets/:id (foreign widget, no grant) → non-enumerating 404 (settings-access doctrine)", async () => {
    mockActorUser(agencyPayload);
    (p.widget.findFirst as jest.Mock).mockResolvedValue({
      id: OWN_WIDGET,
      createdBy: "user-foreign-214w",
      organizationId: ORG_ID,
      deletedAt: null,
    });
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue(null);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .put(`/api/widgets/${OWN_WIDGET}`)
      .set(AUTH(agencyToken()))
      .send({ name: "hijack" });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "Widget not found" });
  });

  it("agency GET /api/widgets (the CRUD list) → 200 with the server-derived scope arm (creator-OR-grant); no admin-wide feed", async () => {
    mockActorUser(agencyPayload);
    (p.widget.findMany as jest.Mock).mockResolvedValue([]);

    const res = await request(makeApp("/api/widgets", widgetRoutes))
      .get("/api/widgets")
      .set(AUTH(agencyToken()))
      .expect(200);
    expect(res.body).toEqual([]);
    const arg = (p.widget.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({
      deletedAt: null,
      OR: [{ createdBy: SPONSOR_ID }, { users: { some: { userId: SPONSOR_ID } } }],
    });
  });
});