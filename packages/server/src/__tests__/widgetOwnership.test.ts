// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Quick 261005-scn (WOWN-01) — widget ownership access matrix on the
 * heavy-mock idiom (analyticsVisibilityRoutes.test.ts pattern): the prisma
 * singleton is jest.mocked, the auth chain runs REAL (verifyToken →
 * getCachedUserWithRoles → mocked payload), tenant context resolves through
 * the mocked membership lookup, and requirePermission / the access
 * resolvers / the ceiling service run REAL against mocked tables.
 *
 * Access classes (D-01/D-02):
 *  - settings (GET/PUT /:id, /:id/workspaces, GET /:id/users):
 *      creator | widget_users grant | admin. Foreign id → NON-ENUMERATING 404.
 *  - lifecycle (DELETE /:id, PUT /:id/users): creator | admin ONLY — a
 *      granted user gets the honest 403 (they know the widget).
 *  - create (POST /): widget:manage permission + per-owner ceiling
 *      (widgetQuotaLimit ?? 0 fail-closed, fresh read) + unchanged license
 *      gates. Breach → 409 { error, quota: "widgets" }.
 *  - quotas surface (GET/PUT /quotas) + grant directory (/owner-user-search).
 */

jest.mock("../utils/prisma", () => {
  const tables = [
    "$transaction",
    "widget",
    "widgetUser",
    "widgetWorkspace",
    "workspaceAccess",
    "user",
    "userSponsorship",
    "organizationMember",
    "workspace",
    "project",
  ] as const;
  const prisma: Record<string, any> = { $transaction: jest.fn() };
  for (const t of tables) {
    if (t === "$transaction") continue;
    (prisma as any)[t] = {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn(),
      createMany: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn(),
    };
  }
  // Both Prisma idioms: array form (promises) AND interactive form (tx fn).
  prisma.$transaction.mockImplementation(async (arg: any) => {
    if (Array.isArray(arg)) {
      const results: unknown[] = [];
      for (const promise of arg) results.push(await promise);
      return results;
    }
    return arg(prisma);
  });
  return { __esModule: true, default: prisma };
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

jest.mock("../services/licenseService", () => ({
  // Enterprise-shaped defaults: widget_enabled ON + install limit unlimited —
  // the license gates must NOT be the signal this suite pins (the ceiling is).
  initLicense: jest.fn(() => ({ tier: "enterprise", licensee: "T", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "enterprise", licensee: "T", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => true),
  getFeatureLimit: jest.fn(() => Infinity),
  setLimitOverride: jest.fn(),
  clearLimitOverrides: jest.fn(),
}));

import request from "supertest";
import express from "express";
import { generateToken } from "../services/authService";
import prisma from "../utils/prisma";
import * as authService from "../services/authService";
import { isTokenRevoked } from "../services/tokenRevocation";
import widgetRoutes from "../routes/widgets";

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use("/api/widgets", widgetRoutes);
  return app;
}

const ORG_ID = "org-wown-unit-1";
const OWNER_ID = "44444444-4444-4444-8444-444444444444";
const GRANTED_ID = "55555555-5555-4555-8555-555555555555";
const STRANGER_ID = "66666666-6666-4666-8666-666666666666";
const ADMIN_ID = "77777777-7777-4777-8777-777777777777";
const WIDGET_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_WIDGET_ID = "22222222-2222-4222-8222-222222222222";
const GRANTED_UUID = "33333333-3333-4333-8333-333333333333";

const widgetRow = {
  id: WIDGET_ID,
  name: "Support Widget",
  organizationId: ORG_ID,
  createdBy: OWNER_ID,
  deletedAt: null,
  credits: null,
};

const mkRoles = (permissionNames: string[]) =>
  permissionNames.map((permissionName, i) => ({
    role: { id: `role-${i}`, name: `role-${i}`, isDefault: i === 0, permissions: [{ permissionName }] },
  }));

const payloadFor = (id: string, permissions: string[]) => ({
  id,
  roles: mkRoles(permissions),
});

const adminPayload = payloadFor(ADMIN_ID, ["admin:settings", "widget:manage"]);
const ownerPayload = payloadFor(OWNER_ID, ["widget:manage"]);
const grantedPayload = payloadFor(GRANTED_ID, ["widget:manage"]);
const noGrantPayload = payloadFor(STRANGER_ID, ["chat:write"]);

const p = prisma as unknown as Record<string, any>;

let AUTH_USER_PAYLOAD: unknown = null;
function mockActor(payload: unknown) {
  AUTH_USER_PAYLOAD = payload;
}

const AUTH = (token: string) => ({ Authorization: `Bearer ${token}` });
const tokenFor = (id: string) => generateToken(id);

beforeEach(() => {
  // clearAllMocks (NOT resetAllMocks): the module-mock factory impls (license
  // gates, token chain) must SURVIVE — resetAllMocks erased isFeatureEnabled
  // implementations → an empty-body 402 (its tier read threw after
  // status(402)). Call records clear; implementations stay.
  jest.clearAllMocks();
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
  (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
  // The access resolvers' fixture: any widget lookup finds THE widget.
  (p.widget.findFirst as jest.Mock).mockResolvedValue({ ...widgetRow });
});

/** GET /api/widgets/:id — settings-access matrix */
describe("GET /api/widgets/:id (settings access)", () => {
  const app = makeApp();

  it("admin reaches any widget (terminal grant)", async () => {
    mockActor(adminPayload);
    (p.widget.findFirst as jest.Mock).mockResolvedValue(
      { ...widgetRow, createdBy: OWNER_ID, creator: { id: OWNER_ID, username: "owner" }, workspaces: [], _count: { sessions: 0 } },
    );
    const res = await request(app).get(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(ADMIN_ID)));
    expect(res.status).toBe(200);
  });

  it("creator reaches own widget", async () => {
    mockActor(ownerPayload);
    (p.widget.findFirst as jest.Mock).mockResolvedValue(
      { ...widgetRow, creator: { id: OWNER_ID, username: "owner" }, workspaces: [], _count: { sessions: 0 } },
    );
    const res = await request(app).get(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(OWNER_ID)));
    expect(res.status).toBe(200);
  });

  it("granted widget-user reaches the widget they did not create (the 'utente' arm)", async () => {
    mockActor(grantedPayload);
    (p.widget.findFirst as jest.Mock).mockResolvedValue(
      { ...widgetRow, createdBy: OWNER_ID, creator: { id: OWNER_ID, username: "owner" }, workspaces: [], _count: { sessions: 0 } },
    );
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    const res = await request(app).get(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(GRANTED_ID)));
    expect(res.status).toBe(200);
  });

  it("a foreign id is NON-ENUMERATING 404 for an authed stranger", async () => {
    mockActor(noGrantPayload);
    (p.widget.findFirst as jest.Mock).mockResolvedValue({ ...widgetRow, createdBy: OWNER_ID });
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app).get(`/api/widgets/${OTHER_WIDGET_ID}`).set(AUTH(tokenFor(STRANGER_ID)));
    expect(res.status).toBe(404);
  });

  it("a missing/soft-deleted widget is 404 for everyone (incl. admin)", async () => {
    mockActor(adminPayload);
    (p.widget.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app).get(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(ADMIN_ID)));
    expect(res.status).toBe(404);
  });
});

/** PUT /api/widgets/:id — modify-settings matrix */
describe("PUT /api/widgets/:id (settings modify)", () => {
  const app = makeApp();

  beforeEach(() => {
    (p.widget.findFirst as jest.Mock).mockResolvedValue({ ...widgetRow });
  });

  it("granted widget-user may MODIFY the widget's settings (the request's core contract)", async () => {
    mockActor(grantedPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    (p.widget.update as jest.Mock).mockResolvedValue({ ...widgetRow, name: "Renamed" });
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(GRANTED_ID)))
      .send({ name: "Renamed" });
    expect(res.status).toBe(200);
    expect(p.widget.update).toHaveBeenCalled();
  });

  it("a granted user editing CREDITS → 403 even when the workspace lattice WOULD pass (quick 261006-scn: the old lead-access sub-gate hole is closed — credits are admin-only)", async () => {
    mockActor(grantedPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    // A real link row + owner access: assertWidgetLeadAccess (the OLD sub-gate) allowed this write.
    (p.widgetWorkspace.findMany as jest.Mock).mockResolvedValue([
      { workspace: { id: "ws-1", project: { createdBy: STRANGER_ID } } },
    ]);
    (p.workspaceAccess.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(GRANTED_ID)))
      .send({ credits: { enabled: true, label: "x", url: "https://example.com" } });
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Access denied to this widget");
    expect(p.widget.update).not.toHaveBeenCalled();
  });

  it("creator PUT with credits → 403 and update NOT called (403 precedes the 402 license arm; quick 261006-scn)", async () => {
    mockActor(ownerPayload);
    (p.widget.update as jest.Mock).mockResolvedValue({ ...widgetRow });
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ credits: { enabled: true, label: "x", url: "https://example.com" } });
    expect(res.status).toBe(403);
    expect(p.widget.update).not.toHaveBeenCalled();
  });

  it("creator PUT with credits: null (the legit owner-UI replay) → 200 — a null is an un-edit, not a credits write (quick 261006-scn)", async () => {
    mockActor(ownerPayload);
    (p.widget.update as jest.Mock).mockResolvedValue({ ...widgetRow });
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ credits: null });
    expect(res.status).toBe(200);
    expect(p.widget.update).toHaveBeenCalled();
  });

  it("admin PUT with credits → 200 (admin passes the gate; the license flag rides unchanged — enterprise suite default ON)", async () => {
    mockActor(adminPayload);
    (p.widget.update as jest.Mock).mockResolvedValue({ ...widgetRow });
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ credits: { enabled: true, label: "x", url: "https://example.com" } });
    expect(res.status).toBe(200);
    expect(p.widget.update).toHaveBeenCalled();
  });

  it("creator modifies; stranger cannot (non-enumerating 404)", async () => {
    mockActor(ownerPayload);
    (p.widget.update as jest.Mock).mockResolvedValue({ ...widgetRow });
    const ok = await request(app).put(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(OWNER_ID))).send({ name: "x" });
    expect(ok.status).toBe(200);

    mockActor(noGrantPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue(null);
    const no = await request(app).put(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(STRANGER_ID))).send({ name: "x" });
    expect(no.status).toBe(404);
  });
});

/** DELETE /api/widgets/:id — lifecycle matrix */
describe("DELETE /api/widgets/:id (lifecycle)", () => {
  const app = makeApp();

  beforeEach(() => {
    (p.widget.findFirst as jest.Mock).mockResolvedValue({ ...widgetRow });
    (p.widget.update as jest.Mock).mockResolvedValue({ ...widgetRow, deletedAt: new Date() });
  });

  it("creator deletes own widget", async () => {
    mockActor(ownerPayload);
    const res = await request(app).delete(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(OWNER_ID)));
    expect(res.status).toBe(200);
  });

  it("a GRANTED user gets the honest 403 (they know the widget; deletion is not theirs)", async () => {
    mockActor(grantedPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    const res = await request(app).delete(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(GRANTED_ID)));
    expect(res.status).toBe(403);
    expect(p.widget.update).not.toHaveBeenCalled();
  });

  it("stranger → honest 403 (the assertWidgetLeadAccess doctrine: a known widget the caller cannot touch)", async () => {
    mockActor(noGrantPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app).delete(`/api/widgets/${WIDGET_ID}`).set(AUTH(tokenFor(STRANGER_ID)));
    expect(res.status).toBe(403);
  });
});

/** GET — list arm */
describe("GET /api/widgets (list scoping)", () => {
  const app = makeApp();

  it("admin: where has NO user-scope arm (byte-identical admin list)", async () => {
    mockActor(adminPayload);
    (p.widget.findMany as jest.Mock).mockResolvedValue([]);
    const res = await request(app).get("/api/widgets").set(AUTH(tokenFor(ADMIN_ID)));
    expect(res.status).toBe(200);
    const arg = (p.widget.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({ deletedAt: null });
  });

  it("non-admin: where pins the creator-OR-grant arm (server-derived; client never computes scope)", async () => {
    mockActor(grantedPayload);
    (p.widget.findMany as jest.Mock).mockResolvedValue([]);
    const res = await request(app).get("/api/widgets").set(AUTH(tokenFor(GRANTED_ID)));
    expect(res.status).toBe(200);
    const arg = (p.widget.findMany as jest.Mock).mock.calls[0][0];
    expect(arg.where).toEqual({
      deletedAt: null,
      OR: [{ createdBy: GRANTED_ID }, { users: { some: { userId: GRANTED_ID } } }],
    });
  });
});

/** POST — create + per-owner ceiling */
describe("POST /api/widgets (create — permission + ceiling)", () => {
  const app = makeApp();

  const body = { name: "New Widget" };
  const created = {
    id: WIDGET_ID,
    name: "New Widget",
    createdBy: OWNER_ID,
    organizationId: ORG_ID,
    workspaces: [],
    _count: { sessions: 0 },
  };

  beforeEach(() => {
    (p.widget.create as jest.Mock).mockResolvedValue(created);
    // tenant org for the license limit's org gate (Infinity limit skips the count anyway).
    (p.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      organizationId: ORG_ID,
      roleInOrg: "member",
    });
  });

  it("403 without widget:manage (the permission is the route's gate)", async () => {
    mockActor(noGrantPayload);
    const res = await request(app).post("/api/widgets").set(AUTH(tokenFor(STRANGER_ID))).send(body);
    expect(res.status).toBe(403);
    expect(p.widget.create).not.toHaveBeenCalled();
  });

  it("owner within ceiling creates", async () => {
    mockActor(ownerPayload);
    (p.user.findUnique as jest.Mock).mockResolvedValue({ widgetQuotaLimit: 2 });
    (p.widget.count as jest.Mock).mockResolvedValue(1);
    const res = await request(app).post("/api/widgets").set(AUTH(tokenFor(OWNER_ID))).send(body);
    expect(res.status).toBe(201);
  });

  it("ceiling reached → 409 { error, quota: 'widgets' } (agency breach-shape family)", async () => {
    mockActor(ownerPayload);
    (p.user.findUnique as jest.Mock).mockResolvedValue({ widgetQuotaLimit: 2 });
    (p.widget.count as jest.Mock).mockResolvedValue(2);
    const res = await request(app).post("/api/widgets").set(AUTH(tokenFor(OWNER_ID))).send(body);
    expect(res.status).toBe(409);
    expect(res.body.quota).toBe("widgets");
    expect(p.widget.create).not.toHaveBeenCalled();
  });

  it("UNASSIGNED ceiling (null) resolves fail-closed 0 → 409 even with zero owned", async () => {
    mockActor(ownerPayload);
    (p.user.findUnique as jest.Mock).mockResolvedValue({ widgetQuotaLimit: null });
    (p.widget.count as jest.Mock).mockResolvedValue(0);
    const res = await request(app).post("/api/widgets").set(AUTH(tokenFor(OWNER_ID))).send(body);
    expect(res.status).toBe(409);
    expect(res.body.quota).toBe("widgets");
  });

  it("admin bypasses the ceiling arm entirely (terminal grant; no quota read)", async () => {
    mockActor(adminPayload);
    const res = await request(app).post("/api/widgets").set(AUTH(tokenFor(ADMIN_ID))).send(body);
    expect(res.status).toBe(201);
    expect(p.user.findUnique).not.toHaveBeenCalled();
  });

  // ── Quick 261006-scn: credits are an ADMIN-ONLY field on create ──────
  it("owner POST with an EXPLICIT credits blob → 403, widget NOT created (fails loud, never a silent strip)", async () => {
    mockActor(ownerPayload);
    (p.user.findUnique as jest.Mock).mockResolvedValue({ widgetQuotaLimit: 2 });
    (p.widget.count as jest.Mock).mockResolvedValue(1);
    const res = await request(app)
      .post("/api/widgets")
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ ...body, credits: { enabled: true, label: "x", url: "https://example.com" } });
    expect(res.status).toBe(403);
    expect(p.widget.create).not.toHaveBeenCalled();
  });

  it("owner POST with credits: null (the legit owner-UI payload) → 201 — null is unconfigured, not a credits write", async () => {
    mockActor(ownerPayload);
    (p.user.findUnique as jest.Mock).mockResolvedValue({ widgetQuotaLimit: 2 });
    (p.widget.count as jest.Mock).mockResolvedValue(1);
    const res = await request(app)
      .post("/api/widgets")
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ ...body, credits: null });
    expect(res.status).toBe(201);
    expect(p.widget.create).toHaveBeenCalled();
  });

  it("admin POST with an explicit credits blob → 201 (admin arm writes credits)", async () => {
    mockActor(adminPayload);
    const res = await request(app)
      .post("/api/widgets")
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ ...body, credits: { enabled: true, label: "x", url: "https://example.com" } });
    expect(res.status).toBe(201);
    expect(p.widget.create).toHaveBeenCalled();
  });
});

/** GET/PUT /quotas — the admin widget-area section */
describe("/api/widgets/quotas (admin surface)", () => {
  const app = makeApp();

  it("GET rows as admin (identity + owned + ceiling; paged)", async () => {
    mockActor(adminPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([
      { id: OWNER_ID, username: "owner", firstName: "O", lastName: "W", avatar: null, widgetQuotaLimit: 5 },
    ]);
    (p.user.count as jest.Mock).mockResolvedValue(1);
    (p.widget.groupBy as jest.Mock).mockResolvedValue([{ createdBy: OWNER_ID, _count: { _all: 3 } }]);
    const res = await request(app).get("/api/widgets/quotas").set(AUTH(tokenFor(ADMIN_ID)));
    expect(res.status).toBe(200);
    expect(res.body.rows).toHaveLength(1);
    expect(res.body.rows[0]).toMatchObject({ id: OWNER_ID, ceiling: 5, owned: 3 });
    expect(res.body.total).toBe(1);
  });

  it("GET is admin-only (plain user → 403; directory NOT enumerated)", async () => {
    mockActor(grantedPayload);
    const res = await request(app).get("/api/widgets/quotas").set(AUTH(tokenFor(GRANTED_ID)));
    expect(res.status).toBe(403);
    expect(p.user.findMany).not.toHaveBeenCalled();
  });

  it("PUT assigns a ceiling for an existing user", async () => {
    mockActor(adminPayload);
    (p.user.findFirst as jest.Mock).mockResolvedValue({ id: OWNER_ID });
    (p.user.update as jest.Mock).mockResolvedValue({});
    (p.user.findUnique as jest.Mock).mockResolvedValue({ id: OWNER_ID, username: "owner", firstName: "O", lastName: "W", avatar: null, widgetQuotaLimit: 5 });
    (p.widget.count as jest.Mock).mockResolvedValue(3);
    const res = await request(app)
      .put("/api/widgets/quotas")
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ userId: OWNER_ID, limit: 5 });
    expect(res.status).toBe(200);
    expect(res.body.row).toMatchObject({ id: OWNER_ID, ceiling: 5, owned: 3 });
    expect(p.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: { widgetQuotaLimit: 5 } }));
  });

  it("PUT null clears (fail-closed unassigned)", async () => {
    mockActor(adminPayload);
    (p.user.findFirst as jest.Mock).mockResolvedValue({ id: OWNER_ID });
    (p.user.update as jest.Mock).mockResolvedValue({});
    (p.user.findUnique as jest.Mock).mockResolvedValue({ widgetQuotaLimit: null });
    (p.widget.count as jest.Mock).mockResolvedValue(0);
    const res = await request(app)
      .put("/api/widgets/quotas")
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ userId: OWNER_ID, limit: null });
    expect(res.status).toBe(200);
    expect(p.user.update).toHaveBeenCalledWith(expect.objectContaining({ data: { widgetQuotaLimit: null } }));
  });

  it("PUT for an unknown user → 400 (org resolve-or-400 doctrine)", async () => {
    mockActor(adminPayload);
    (p.user.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app)
      .put("/api/widgets/quotas")
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ userId: OWNER_ID, limit: 3 });
    expect(res.status).toBe(400);
  });

  it("negative / non-integer limit → 400", async () => {
    mockActor(adminPayload);
    const res = await request(app)
      .put("/api/widgets/quotas")
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ userId: OWNER_ID, limit: -1 });
    expect(res.status).toBe(400);
  });
});

/** GET /owner-user-search — the owner's grant directory */
describe("GET /api/widgets/owner-user-search", () => {
  const app = makeApp();

  it("widget:manage holder gets identity-pick rows (NO email exposure)", async () => {
    mockActor(ownerPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([
      { id: GRANTED_UUID, username: "maria", firstName: "Maria", lastName: "R", avatar: null },
    ]);
    const res = await request(app).get("/api/widgets/owner-user-search?q=mar").set(AUTH(tokenFor(OWNER_ID)));
    expect(res.status).toBe(200);
    expect(res.body[0].username).toBe("maria");
    expect(res.body[0]).not.toHaveProperty("email");
    const arg = (p.user.findMany as jest.Mock).mock.calls[0][0];
    expect(Object.keys(arg.select)).not.toContain("email");
  });

  it("without widget:manage → 403", async () => {
    mockActor(noGrantPayload);
    const res = await request(app).get("/api/widgets/owner-user-search").set(AUTH(tokenFor(STRANGER_ID)));
    expect(res.status).toBe(403);
  });
});

/** PUT /:id/users — the grant-set write */
describe("PUT /api/widgets/:id/users (grant management)", () => {
  const app = makeApp();

  const grantedRows = (ids: string[]) =>
    ids.map((userId) => ({
      grantedBy: OWNER_ID,
      grantedAt: new Date(),
      user: { id: userId, username: `u-${userId.slice(0, 6)}`, firstName: null, lastName: null, avatar: null },
    }));

  it("owner replaces the set (unknown id → 400; creator self-grant dropped; provenance stamped)", async () => {
    mockActor(ownerPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([{ id: GRANTED_UUID }]);
    (p.widgetUser.findMany as jest.Mock).mockResolvedValue(grantedRows([GRANTED_UUID]));
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}/users`)
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ userIds: [GRANTED_UUID, OWNER_ID] });
    expect(res.status).toBe(200);
    // transaction: deleteMany (all) + createMany (creator dropped)
    expect(p.widgetUser.deleteMany).toHaveBeenCalledWith({ where: { widgetId: WIDGET_ID } });
    expect(p.widgetUser.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ userId: GRANTED_UUID, grantedBy: OWNER_ID })],
      }),
    );
  });

  it("unknown userId → 400 with the offending ids (no partial write)", async () => {
    mockActor(ownerPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([]);
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}/users`)
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ userIds: [GRANTED_UUID] });
    expect(res.status).toBe(400);
    expect(p.widgetUser.deleteMany).not.toHaveBeenCalled();
  });

  it("a granted (non-owner) user may NOT manage the grant set — honest 403", async () => {
    mockActor(grantedPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}/users`)
      .set(AUTH(tokenFor(GRANTED_ID)))
      .send({ userIds: [GRANTED_UUID] });
    expect(res.status).toBe(403);
    expect(p.widgetUser.deleteMany).not.toHaveBeenCalled();
  });

  it("GET /:id/users rides the settings-access class (granted user reads the list)", async () => {
    mockActor(grantedPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    (p.widgetUser.findMany as jest.Mock).mockResolvedValue(grantedRows([GRANTED_UUID]));
    const res = await request(app).get(`/api/widgets/${WIDGET_ID}/users`).set(AUTH(tokenFor(GRANTED_ID)));
    expect(res.status).toBe(200);
    expect(res.body[0].userId).toBe(GRANTED_UUID);
  });
});
/** ─── Quick 261020-gf5 — per-widget cost-attribution override ───────────────
 *  POST /: a BILLING write = ADMIN-ONLY (the credits-gate idiom: fail loud,
 *  never a silent strip) + the target must be a live member of the widget's
 *  org (resolve-or-400 — a ledger row under a foreign principal would
 *  mis-attribute). PUT /:id (settings arm): a non-admin CHANGE → the honest
 *  403; an admin change re-validates live; undefined = byte-unchanged. */
describe("cost attribution override (261020-gf5)", () => {
  const app = makeApp();
  const ATTRIBUTED_ID = "88888888-8888-4888-8888-888888888888";
  const updatedRow = { ...widgetRow, name: "renamed", workspaces: [], _count: { sessions: 0 } };
  const createdRow = { ...widgetRow, name: "New Widget", workspaces: [], _count: { sessions: 0 } };

  beforeEach(() => {
    (p.widget.findFirst as jest.Mock).mockResolvedValue({ ...widgetRow, costAttributionUserId: null });
    // The membership probe: the attributed user IS a live org member by default.
    (p.organizationMember.findFirst as jest.Mock).mockResolvedValue({
      userId: ATTRIBUTED_ID,
      organizationId: ORG_ID,
    });
    (p.widget.update as jest.Mock).mockResolvedValue(updatedRow);
    (p.widget.create as jest.Mock).mockResolvedValue(createdRow);
  });

  it("POST: non-admin owner with an attribution id → 403 (billing write, credits-gate idiom)", async () => {
    mockActor(ownerPayload);
    (p.user.findUnique as jest.Mock).mockResolvedValue({ widgetQuotaLimit: 2 });
    (p.widget.count as jest.Mock).mockResolvedValue(1);
    const res = await request(app)
      .post("/api/widgets")
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ name: "New Widget", costAttributionUserId: ATTRIBUTED_ID });
    expect(res.status).toBe(403);
    expect(p.widget.create).not.toHaveBeenCalled();
  });

  it("POST: admin + live-member target → 201, the create data carries the override", async () => {
    mockActor(adminPayload);
    const res = await request(app)
      .post("/api/widgets")
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ name: "New Widget", costAttributionUserId: ATTRIBUTED_ID });
    expect(res.status).toBe(201);
    expect(p.widget.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ costAttributionUserId: ATTRIBUTED_ID }),
      }),
    );
  });

  it("POST: admin + NON-member target → 400, nothing written (resolve-or-400)", async () => {
    mockActor(adminPayload);
    // The FIRST membership read is the tenant context (must resolve); the
    // SECOND is the write-side probe (null = the target is not a member).
    (p.organizationMember.findFirst as jest.Mock).mockReset();
    (p.organizationMember.findFirst as jest.Mock)
      .mockResolvedValueOnce({ organizationId: ORG_ID, roleInOrg: "member" })
      .mockResolvedValue(null);
    const res = await request(app)
      .post("/api/widgets")
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ name: "New Widget", costAttributionUserId: ATTRIBUTED_ID });
    expect(res.status).toBe(400);
    expect(p.widget.create).not.toHaveBeenCalled();
  });

  it("PUT: a granted (non-owner) settings-holder may NOT change the attribution — honest 403", async () => {
    mockActor(grantedPayload);
    (p.widgetUser.findFirst as jest.Mock).mockResolvedValue({ userId: GRANTED_ID });
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(GRANTED_ID)))
      .send({ name: "renamed", costAttributionUserId: ATTRIBUTED_ID });
    expect(res.status).toBe(403);
    expect(p.widget.update).not.toHaveBeenCalled();
  });

  it("PUT: admin changes the attribution → 200, the update data carries the new id", async () => {
    mockActor(adminPayload);
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ name: "renamed", costAttributionUserId: ATTRIBUTED_ID });
    expect(res.status).toBe(200);
    expect(p.widget.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: WIDGET_ID },
        data: expect.objectContaining({ costAttributionUserId: ATTRIBUTED_ID }),
      }),
    );
  });

  it("PUT: admin + NON-member target → 400, nothing written", async () => {
    mockActor(adminPayload);
    (p.organizationMember.findFirst as jest.Mock).mockReset();
    (p.organizationMember.findFirst as jest.Mock)
      .mockResolvedValueOnce({ organizationId: ORG_ID, roleInOrg: "member" })
      .mockResolvedValue(null);
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(ADMIN_ID)))
      .send({ name: "renamed", costAttributionUserId: ATTRIBUTED_ID });
    expect(res.status).toBe(400);
    expect(p.widget.update).not.toHaveBeenCalled();
  });

  it("PUT: the key ABSENT (undefined) rides the settings arm untouched (byte-parity)", async () => {
    mockActor(ownerPayload);
    const res = await request(app)
      .put(`/api/widgets/${WIDGET_ID}`)
      .set(AUTH(tokenFor(OWNER_ID)))
      .send({ name: "renamed" });
    expect(res.status).toBe(200);
    const data = (p.widget.update as jest.Mock).mock.calls[0][0].data;
    expect(data).not.toHaveProperty("costAttributionUserId");
  });
});
