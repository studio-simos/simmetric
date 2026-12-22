// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 213 (VIS-07, D-10/D-11) — users routes visibility matrix on the
 * heavy-mock idiom (agencyRoutes.test.ts pattern): the prisma singleton is
 * jest.mocked, the auth chain runs REAL (verifyToken → getCachedUserWithRoles
 * → mocked prisma; no Redis in unit env), the tenant context resolves
 * through the mocked membership lookup, and the visibility scope resolves
 * through the REAL getVisibilityScope on the mocked sponsorship table.
 *
 * One describe block per route so later tasks extend the same file
 * (task 213-01-02 adds the list-routes block).
 *
 * Pins (task 213-01-01 — GET /api/users/:id arms + mutation freeze):
 * 1. admin GET foreign id → 200 (terminal — unchanged)
 * 2. agency GET own sub-user id → 200 (sub ∈ visibleSet)
 * 3. agency GET foreign id → 404 { error: "User not found" } — NEVER 403
 *    (D-11/206 D-04 non-enumerante)
 * 4. simple user GET self → 200 (self ∈ set)
 * 5. simple user GET foreign → 404 same shape
 * 6. mutation freeze: agency PUT sub-user id → 403 (self-or-admin guard
 *    unchanged — management surface is /api/agency/*, D-10/D-11)
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => {
    const prisma: Record<string, any> = {
      $transaction: jest.fn(),
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      userSponsorship: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
      },
      organizationMember: {
        findFirst: jest.fn(),
        create: jest.fn(),
      },
      role: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
      },
      userRole: {
        create: jest.fn(),
        deleteMany: jest.fn(),
      },
      project: {
        findMany: jest.fn(),
        deleteMany: jest.fn(),
      },
      workspace: {
        deleteMany: jest.fn(),
      },
      projectAccess: {
        deleteMany: jest.fn(),
      },
      workspaceAccess: {
        deleteMany: jest.fn(),
      },
    };
    // tx === the same mock object (transaction passthrough).
    prisma.$transaction.mockImplementation(async (fn: (tx: any) => Promise<unknown>) => fn(prisma));
    return prisma;
  };
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
}));

// Full authService mock (agencyRoutes.test.ts idiom): the real module pulls
// redisService (ioredis) into the import graph — unit harness must not touch
// network. verifyToken/generateToken round-trip through a base64 JSON token;
// getCachedUserWithRoles returns the CURRENT test's user payload.
let AUTH_USER_PAYLOAD: unknown = null;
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
  getCachedUserWithRoles: jest.fn(async () => AUTH_USER_PAYLOAD),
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

jest.mock("../services/apiKeyService", () => ({
  validateApiKey: jest.fn(),
}));

// auth.ts pulls the rate limiter (rate-limit-redis) and mail flows — keep
// the unit env network-free (forgotPassword.test.ts idiom).
jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));
jest.mock("../services/mailService", () => ({
  deliverResetLink: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
  sendMail: jest.fn(async () => ({ carrier: "smtp", delivered: true })),
}));

import request from "supertest";
import { generateToken } from "../services/authService";
import prisma from "../utils/prisma";
import * as authService from "../services/authService";
import { isTokenRevoked } from "../services/tokenRevocation";
import express from "express";
import userRoutes from "../routes/users";
import authRoutes from "../routes/auth";

/** supertest requires an Express APP, not a bare Router (router.handle
 * throws 'argument callback is required' without a finalizer). */
function makeApp(prefix: string, router: express.Router) {
  const app = express();
  app.use(express.json());
  app.use(prefix, router);
  return app;
}

const ORG_ID = "org-213-unit-1";
const SPONSOR_ID = "user-sponsor-1";
const SUB_ID = "sub-user-1";
const FOREIGN_ID = "user-foreign-1";
const SELF_ID = "user-plain-1";

const sponsorRolesPayload = {
  id: SPONSOR_ID,
  roles: [
    {
      role: {
        id: "role-web-agency",
        name: "Web Agency",
        isDefault: false,
        permissions: [{ permissionName: "agency:users:manage" }, { permissionName: "chat:write" }],
      },
    },
  ],
};

const plainUserRolesPayload = {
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

const adminRolesPayload = {
  id: "user-admin-1",
  roles: [
    {
      role: {
        name: "admin",
        isDefault: true,
        permissions: [{ permissionName: "admin:settings" }, { permissionName: "agency:users:manage" }],
      },
    },
  ],
};

const p = prisma as unknown as Record<string, any>;

function mockActorUser(payload: unknown) {
  AUTH_USER_PAYLOAD = payload;
}

function mockUserRow(id: string) {
  return {
    id,
    username: `username-${id}`,
    email: `${id}@example.com`,
    firstName: null,
    lastName: null,
    avatar: null,
    customInstructions: null,
    textSize: null,
    maxSponsoredUsers: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    roles: [
      {
        role: {
          id: "role-user",
          name: "user",
          isDefault: true,
          permissions: [{ permissionName: "chat:write" }],
        },
      },
    ],
  };
}

beforeEach(() => {
  jest.resetAllMocks();
  // resetAllMocks wipes factory-set implementations — rebind the auth-chain
  // mocks so the REAL authMiddleware runs end-to-end on mocked data.
  (authService.verifyToken as jest.Mock).mockImplementation((token: string) =>
    JSON.parse(Buffer.from(token, "base64").toString("utf8")),
  );
  (authService.generateToken as jest.Mock).mockImplementation((userId: string) =>
    Buffer.from(JSON.stringify({ userId })).toString("base64"),
  );
  (authService.getCachedUserWithRoles as jest.Mock).mockImplementation(async () => AUTH_USER_PAYLOAD);
  (authService.invalidateAuthCache as jest.Mock).mockResolvedValue(undefined);
  (isTokenRevoked as jest.Mock).mockImplementation(async () => false);
  AUTH_USER_PAYLOAD = null;
  // Tenant context membership lookup (every request).
  (p.organizationMember.findFirst as jest.Mock).mockResolvedValue({
    organizationId: ORG_ID,
    roleInOrg: "member",
  });
});

describe("GET /api/users/:id (Phase 213 D-11 — visibleSet membership, 404 non-enumerante)", () => {
  it("admin GET a foreign id → 200 (terminal — behavior unchanged)", async () => {
    mockActorUser(adminRolesPayload);
    // Admin short-circuits BEFORE the sponsorship query — the findMany mock
    // staying unconfigured proves the terminal arm fired.
    (p.user.findUnique as jest.Mock).mockResolvedValue(mockUserRow(FOREIGN_ID));

    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .get(`/api/users/${FOREIGN_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: FOREIGN_ID });
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("agency GET own sub-user id → 200 (sub ∈ visibleSet)", async () => {
    mockActorUser(sponsorRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([{ subUserId: SUB_ID }]);
    (p.user.findUnique as jest.Mock).mockResolvedValue(mockUserRow(SUB_ID));

    const token = generateToken(SPONSOR_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .get(`/api/users/${SUB_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: SUB_ID });
    // Scope arg pin: listSubUsers where-clause projected to IDs.
    expect(p.userSponsorship.findMany).toHaveBeenCalledWith({
      where: { sponsorId: SPONSOR_ID, deletedAt: null },
      select: { subUserId: true },
    });
  });

  it("agency GET a FOREIGN id → 404 { error: 'User not found' } — NEVER 403 (D-11/206 D-04)", async () => {
    mockActorUser(sponsorRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([{ subUserId: SUB_ID }]);
    // The foreign row EXISTS — the 404 must come from the membership test,
    // not the missing-row arm (existence hiding, not row absence).
    (p.user.findUnique as jest.Mock).mockResolvedValue(mockUserRow(FOREIGN_ID));

    const token = generateToken(SPONSOR_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .get(`/api/users/${FOREIGN_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "User not found" });
    // Non-enumerante: the guard fires BEFORE the row lookup.
    expect(p.user.findUnique).not.toHaveBeenCalled();
  });

  it("simple user GET self → 200 (self ∈ visibleSet)", async () => {
    mockActorUser(plainUserRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
    (p.user.findUnique as jest.Mock).mockResolvedValue(mockUserRow(SELF_ID));

    const token = generateToken(SELF_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .get(`/api/users/${SELF_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: SELF_ID });
  });

  it("simple user GET a foreign id → 404 same shape (self-only floor, VIS-07 defense-in-depth)", async () => {
    mockActorUser(plainUserRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
    (p.user.findUnique as jest.Mock).mockResolvedValue(mockUserRow(FOREIGN_ID));

    const token = generateToken(SELF_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .get(`/api/users/${FOREIGN_ID}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: "User not found" });
  });

  it("mutation freeze: agency PUT a sub-user id → 403 (self-or-admin guard unchanged — D-10/D-11)", async () => {
    mockActorUser(sponsorRolesPayload);
    // No scope mocks needed — the mutation guard fires BEFORE any lookup.

    const token = generateToken(SPONSOR_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .put(`/api/users/${SUB_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "hijacked.name" });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Access denied" });
    expect(p.user.update).not.toHaveBeenCalled();
  });
});
describe("PATCH /api/users/:id — credential epoch (quick 261117-jwt-epoch)", () => {
  it("admin password reset stamps tokensValidAfter alongside the new hash", async () => {
    mockActorUser(adminRolesPayload);
    const TARGET_ID = "user-target-1";
    (p.user.update as jest.Mock).mockResolvedValue(mockUserRow(TARGET_ID));

    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .patch(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "newpass123" });

    expect(res.status).toBe(200);
    expect(p.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: TARGET_ID },
        data: expect.objectContaining({
          passwordHash: expect.any(String),
          salt: expect.any(String),
          tokensValidAfter: expect.any(Date),
        }),
      }),
    );
    expect(authService.invalidateAuthCache).toHaveBeenCalledWith(TARGET_ID);
  });
});

describe("GET /api/users + GET /api/auth/users (Phase 213 D-10 — scoped list routes)", () => {
  const listRow = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    username: `username-${id}`,
    email: `${id}@example.com`,
    firstName: null,
    lastName: null,
    avatar: id === SPONSOR_ID ? "avatar-key-1" : null,
    customInstructions: id === SPONSOR_ID ? "ci-text" : null,
    maxSponsoredUsers: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    roles: [
      {
        role: {
          id: "role-user",
          name: "user",
          isDefault: true,
          permissions: [{ permissionName: "chat:write" }],
        },
      },
    ],
    ...extra,
  });

  it("admin GET /api/users → 200 with findMany called WITHOUT a where id-filter (unfiltered pin — zero change for existing consumers)", async () => {
    mockActorUser(adminRolesPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([
      listRow(SPONSOR_ID),
      listRow(SELF_ID),
    ]);

    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .get("/api/users")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(2);
    // ARG PIN: the admin arm adds NO where-clause (zero behavior change).
    const callArg = (p.user.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.where).toBeUndefined();
    expect(p.userSponsorship.findMany).not.toHaveBeenCalled();
  });

  it("agency GET /api/users → 200 scoped to [self, sub] with the exact where arg pin", async () => {
    mockActorUser(sponsorRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([{ subUserId: SUB_ID }]);
    (p.user.findMany as jest.Mock).mockResolvedValue([
      listRow(SPONSOR_ID),
      listRow(SUB_ID),
    ]);

    const token = generateToken(SPONSOR_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .get("/api/users")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    // ARG PIN: non-admin where id ∈ visibleSet (self + sub-users).
    expect(p.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [SPONSOR_ID, SUB_ID] } },
      }),
    );
  });

  it("simple user GET /api/users → 200 with the self-only where pin — exactly one row (VIS-07 floor)", async () => {
    mockActorUser(plainUserRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
    (p.user.findMany as jest.Mock).mockResolvedValue([listRow(SELF_ID)]);

    const token = generateToken(SELF_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .get("/api/users")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0].id).toBe(SELF_ID);
    expect(p.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [SELF_ID] } },
      }),
    );
  });

  it("admin GET /api/auth/users → 200; the where carries ONLY the service-account exclusion (users-badge quick: the widget-service seam identity never rides the interactive picker)", async () => {
    mockActorUser(adminRolesPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([
      listRow(SPONSOR_ID),
      listRow(SELF_ID),
    ]);

    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/auth", authRoutes))
      .get("/api/auth/users")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(2);
    const callArg = (p.user.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.where).toEqual({
      NOT: { OR: [{ email: "widget-service@system" }, { username: "widget-service" }] },
    });
  });

  it("agency GET /api/auth/users → scoped arg pin; simple user → self-only arg pin", async () => {
    mockActorUser(sponsorRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([{ subUserId: SUB_ID }]);
    (p.user.findMany as jest.Mock).mockResolvedValue([listRow(SPONSOR_ID), listRow(SUB_ID)]);

    const agencyToken = generateToken(SPONSOR_ID);
    const agencyRes = await request(makeApp("/api/auth", authRoutes))
      .get("/api/auth/users")
      .set("Authorization", `Bearer ${agencyToken}`);

    expect(agencyRes.status).toBe(200);
    // scoped id-filter MERGED with the service-account exclusion (a single
    // where literal — never a duplicate-key overwrite)
    expect(p.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: [SPONSOR_ID, SUB_ID] },
          NOT: { OR: [{ email: "widget-service@system" }, { username: "widget-service" }] },
        }),
      }),
    );

    mockActorUser(plainUserRolesPayload);
    (p.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
    (p.user.findMany as jest.Mock).mockClear();
    (p.user.findMany as jest.Mock).mockResolvedValue([listRow(SELF_ID)]);

    const selfToken = generateToken(SELF_ID);
    const selfRes = await request(makeApp("/api/auth", authRoutes))
      .get("/api/auth/users")
      .set("Authorization", `Bearer ${selfToken}`);

    expect(selfRes.status).toBe(200);
    expect(selfRes.body).toHaveLength(1);
    expect(p.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: { in: [SELF_ID] },
          NOT: { OR: [{ email: "widget-service@system" }, { username: "widget-service" }] },
        }),
      }),
    );
  });

  it("response-shape stability pins: /api/users keeps avatar+customInstructions; /api/auth/users keeps roles[]+permissions[]", async () => {
    mockActorUser(adminRolesPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([listRow(SPONSOR_ID)]);

    const token = generateToken("user-admin-1");
    const usersRes = await request(makeApp("/api/users", userRoutes))
      .get("/api/users")
      .set("Authorization", `Bearer ${token}`);

    expect(usersRes.status).toBe(200);
    // Payload un-unification pin (RESEARCH §4.1): the admin /api/users body
    // still carries avatar + customInstructions.
    expect(usersRes.body[0]).toHaveProperty("avatar", "avatar-key-1");
    expect(usersRes.body[0]).toHaveProperty("customInstructions", "ci-text");
    expect(usersRes.body[0].roles[0]).toHaveProperty("permissions");

    (p.user.findMany as jest.Mock).mockClear();
    (p.user.findMany as jest.Mock).mockResolvedValue([listRow(SELF_ID)]);

    const authRes = await request(makeApp("/api/auth", authRoutes))
      .get("/api/auth/users")
      .set("Authorization", `Bearer ${token}`);

    expect(authRes.status).toBe(200);
    // The /api/auth/users body still carries roles[] + permissions[] (flat
    // permission set) — distinct response shape, never unified (D-10).
    expect(authRes.body[0]).toHaveProperty("roles");
    expect(Array.isArray(authRes.body[0].roles)).toBe(true);
    expect(authRes.body[0]).toHaveProperty("permissions");
    expect(authRes.body[0].permissions).toEqual(expect.arrayContaining(["chat:write"]));
    expect(authRes.body[0]).not.toHaveProperty("avatar");
  });
});

describe("maxSponsoredUsers — RBAC-05 D-06 (response shape, validation, admin-only, cache invalidation)", () => {
  const TARGET_ID = "user-target-ceiling";

  it("GET /api/users/:id includes maxSponsoredUsers as null default and preserves a stored integer", async () => {
    mockActorUser(adminRolesPayload);
    const token = generateToken("user-admin-1");
    const app = makeApp("/api/users", userRoutes);

    (p.user.findUnique as jest.Mock).mockResolvedValueOnce(mockUserRow(TARGET_ID));
    const defaultRes = await request(app)
      .get(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(defaultRes.status).toBe(200);
    expect(defaultRes.body).toHaveProperty("maxSponsoredUsers", null);

    (p.user.findUnique as jest.Mock).mockResolvedValueOnce({
      ...mockUserRow(TARGET_ID),
      maxSponsoredUsers: 7,
    });
    const storedRes = await request(app)
      .get(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`);
    expect(storedRes.status).toBe(200);
    expect(storedRes.body).toHaveProperty("maxSponsoredUsers", 7);
  });

  it("GET /api/users selects and emits maxSponsoredUsers (null default, stored integer preserved)", async () => {
    mockActorUser(adminRolesPayload);
    (p.user.findMany as jest.Mock).mockResolvedValue([
      { ...mockUserRow(SPONSOR_ID), maxSponsoredUsers: 5 },
      { ...mockUserRow(SELF_ID), maxSponsoredUsers: null },
    ]);

    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .get("/api/users")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body[0]).toHaveProperty("maxSponsoredUsers", 5);
    expect(res.body[1]).toHaveProperty("maxSponsoredUsers", null);
    const callArg = (p.user.findMany as jest.Mock).mock.calls[0][0];
    expect(callArg.select.maxSponsoredUsers).toBe(true);
  });

  it("admin PUT { maxSponsoredUsers: 5 } echoes and persists the stored ceiling and invalidates the auth cache", async () => {
    mockActorUser(adminRolesPayload);
    (p.user.update as jest.Mock).mockImplementation(async (args: { data: { maxSponsoredUsers?: number | null } }) => ({
      ...mockUserRow(TARGET_ID),
      maxSponsoredUsers: args.data.maxSponsoredUsers,
    }));

    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .put(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: 5 });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("maxSponsoredUsers", 5);
    expect(p.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: TARGET_ID },
        data: expect.objectContaining({ maxSponsoredUsers: 5 }),
      }),
    );
    expect(authService.invalidateAuthCache).toHaveBeenCalledWith(TARGET_ID);
  });

  it("admin PATCH { maxSponsoredUsers: null } clears the ceiling and echoes null", async () => {
    mockActorUser(adminRolesPayload);
    (p.user.update as jest.Mock).mockImplementation(async (args: { data: { maxSponsoredUsers?: number | null } }) => ({
      ...mockUserRow(TARGET_ID),
      maxSponsoredUsers: args.data.maxSponsoredUsers,
    }));

    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .patch(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: null });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty("maxSponsoredUsers", null);
    expect(p.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ maxSponsoredUsers: null }),
      }),
    );
    expect(authService.invalidateAuthCache).toHaveBeenCalledWith(TARGET_ID);
  });

  it("rejects a negative ceiling with 400 and performs no update", async () => {
    mockActorUser(adminRolesPayload);
    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .put(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: -1 });

    expect(res.status).toBe(400);
    expect(p.user.update).not.toHaveBeenCalled();
    expect(authService.invalidateAuthCache).not.toHaveBeenCalled();
  });

  it("rejects a fractional ceiling with 400 and performs no update", async () => {
    mockActorUser(adminRolesPayload);
    const token = generateToken("user-admin-1");
    const res = await request(makeApp("/api/users", userRoutes))
      .put(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: 1.5 });

    expect(res.status).toBe(400);
    expect(p.user.update).not.toHaveBeenCalled();
    expect(authService.invalidateAuthCache).not.toHaveBeenCalled();
  });

  it("non-admin attempting to write maxSponsoredUsers receives 403 and no update", async () => {
    mockActorUser(plainUserRolesPayload);
    const token = generateToken(SELF_ID);
    const res = await request(makeApp("/api/users", userRoutes))
      .put(`/api/users/${SELF_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: 99 });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: "Ceiling is admin-only" });
    expect(p.user.update).not.toHaveBeenCalled();
  });

  it("repeating the same ceiling and clearing twice are idempotent", async () => {
    mockActorUser(adminRolesPayload);
    let storedCeiling: number | null = null;
    (p.user.update as jest.Mock).mockImplementation(async (args: { data: { maxSponsoredUsers?: number | null } }) => {
      storedCeiling = args.data.maxSponsoredUsers ?? null;
      return { ...mockUserRow(TARGET_ID), maxSponsoredUsers: storedCeiling };
    });

    const token = generateToken("user-admin-1");
    const app = makeApp("/api/users", userRoutes);

    const firstSet = await request(app)
      .put(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: 5 });
    const repeatSet = await request(app)
      .put(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: 5 });
    expect(firstSet.body.maxSponsoredUsers).toBe(5);
    expect(repeatSet.body.maxSponsoredUsers).toBe(5);
    expect(storedCeiling).toBe(5);

    const firstClear = await request(app)
      .put(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: null });
    const secondClear = await request(app)
      .put(`/api/users/${TARGET_ID}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ maxSponsoredUsers: null });
    expect(firstClear.body.maxSponsoredUsers).toBeNull();
    expect(secondClear.body.maxSponsoredUsers).toBeNull();
    expect(storedCeiling).toBeNull();
  });

  it("concurrent ceiling updates end in a single last-write-wins value and invalidate the cache per write", async () => {
    mockActorUser(adminRolesPayload);
    let storedCeiling: number | null = null;
    const writes: Array<number | null> = [];
    (p.user.update as jest.Mock).mockImplementation(async (args: { data: { maxSponsoredUsers?: number | null } }) => {
      const value = args.data.maxSponsoredUsers ?? null;
      writes.push(value);
      storedCeiling = value;
      return { ...mockUserRow(TARGET_ID), maxSponsoredUsers: value };
    });

    const token = generateToken("user-admin-1");
    const app = makeApp("/api/users", userRoutes);
    const [resA, resB] = await Promise.all([
      request(app)
        .put(`/api/users/${TARGET_ID}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ maxSponsoredUsers: 3 }),
      request(app)
        .put(`/api/users/${TARGET_ID}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ maxSponsoredUsers: 1 }),
    ]);

    expect([resA.status, resB.status]).toEqual([200, 200]);
    expect(writes).toHaveLength(2);
    // Last write wins deterministically on the single stored value.
    expect(storedCeiling).toBe(writes[writes.length - 1]);
    expect(authService.invalidateAuthCache).toHaveBeenCalledTimes(2);
  });
});
