// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Auth middleware tests — authMiddleware and apiKeyMiddleware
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

// TEC-03b: redisService mock with a DEFAULT null return — every pre-existing
// test stays on the degraded (Redis absent) path. Per-test overrides set a
// fake redis instance for the revocation cases. The mock instance is created
// INSIDE the factory (this file eagerly imports ../index → rateLimit → calls
// getRedis() at module scope, so an outer `const` would hit a TDZ); the test
// body reaches it via jest.requireMock, which returns the same cached module.
jest.mock("../services/redisService", () => {
  const mockGetRedis = jest.fn();
  return {
    getRedis: mockGetRedis,
    isRedisAvailable: jest.fn(() => mockGetRedis() !== null),
  };
});

jest.mock("../services/licenseService", () => ({
  initLicense: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  getLicenseInfo: jest.fn(() => ({ tier: "community", licensee: "Test", expiresAt: null, features: {}, valid: true })),
  isFeatureEnabled: jest.fn(() => false),
  // quick 261001-wgv: register()'s license seat arm — allowed by default so
  // every pre-existing register test passes through; per-test overrides set
  // the denial shape (see the seat-limit describe below).
  checkUserSeatLimit: jest.fn(async () => ({ allowed: true })),
}));

jest.mock("../agent/builtinSkills", () => {});
jest.mock("../services/templateService", () => ({ seedTemplates: jest.fn() }));
jest.mock("../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  // Phase 208 (CLOUD-05, D-13): the register flow consults the DB policy tier
  // (getSetting("ALLOW_REGISTRATION")) for env-absent installs — the tests set
  // the desired policy per-test (see the closed-registration describe).
  getSetting: jest.fn(async () => ({ value: "false" })),
  isSelfRegistrationEnabled: jest.fn(async () => false),
  // Phase 206 D-14 / 208 D-11: the ORG_USER_CEILING policy read at registration
  // (admin creation bypasses the ceiling per 206 D-12 — null here = unset).
  getOrgUserCeiling: jest.fn(async () => null),
  isResetViaEmailEnabled: jest.fn(async () => false),
}));
jest.mock("../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
// Health check pings the collector over HTTP — stub it for deterministic "ok"
jest.mock("../services/hybridSearchService", () => ({
  checkCollectorHealth: jest.fn().mockResolvedValue({ reachable: true }),
  hybridSearch: jest.fn(),
  multiWorkspaceHybridSearch: jest.fn(),
}));
// quick 261116-pe7: the API-key arm's principal is driven directly, so the
// middleware can be exercised without a real ApiKey row.
jest.mock("../services/apiKeyService", () => ({
  ...jest.requireActual("../services/apiKeyService"),
  validateApiKey: jest.fn(),
}));

import request from "supertest";
import jwt from "jsonwebtoken";
import { createApp } from "../index";
import { generateTestToken, adminUser, regularUser } from "./helpers/mockAuth";
import { generateToken, verifyToken } from "../services/authService";
import { validateApiKey } from "../services/apiKeyService";
import { apiKeyMiddleware } from "../middleware/auth";
import prisma from "../utils/prisma";

const app = createApp();

// Handle to the factory-created redisService mock (see jest.mock above).
const { getRedis: mockGetRedis } = jest.requireMock("../services/redisService") as {
  getRedis: jest.Mock;
};

// UUIDv4 regex (RFC 4122)
const UUIDV4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ─── authMiddleware ───────────────────────────────────────────────

describe("authMiddleware", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRedis.mockReturnValue(null);
  });

  it("returns 401 when no authorization header", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  it("returns 401 on malformed header", async () => {
    const res = await request(app).get("/api/auth/me").set("Authorization", "InvalidFormat");
    expect(res.status).toBe(401);
  });

  it("returns 401 on expired token", async () => {
    const jwt = require("jsonwebtoken");
    const expiredToken = jwt.sign({ userId: "admin-001" }, "test-jwt-secret-for-unit-tests-32ch", { expiresIn: "0s" });
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${expiredToken}`);
    expect(res.status).toBe(401);
  });

  it("returns 401 on invalid token", async () => {
    const res = await request(app).get("/api/auth/me").set("Authorization", "Bearer invalid.token.here");
    expect(res.status).toBe(401);
  });

  it("returns 401 when user not found", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(null);
    const token = generateTestToken("nonexistent-user");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it("succeeds with valid token and existing user", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken("admin-001");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.username).toBe("admin");
  });

  // quick 261117-jwt-epoch: end-to-end through the REAL jwt.verify path (the
  // tokensValidAfter.test.ts unit suite mocks verifyToken) so the `iat`
  // widening cannot regress unnoticed.
  it("rejects a real JWT whose iat predates user.tokensValidAfter", async () => {
    const epoch = new Date("2026-11-16T12:00:00.000Z");
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...adminUser, tokensValidAfter: epoch });
    const token = jwt.sign(
      { userId: "admin-001", iat: Math.floor(epoch.getTime() / 1000) - 1 },
      "test-jwt-secret-for-unit-tests-32ch",
    );
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Token issued before credential rotation");
  });

  it("accepts a real JWT minted in the same second as the rotation", async () => {
    const epoch = new Date("2026-11-16T12:00:00.000Z");
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...adminUser, tokensValidAfter: epoch });
    const token = jwt.sign(
      { userId: "admin-001", iat: Math.floor(epoch.getTime() / 1000) },
      "test-jwt-secret-for-unit-tests-32ch",
    );
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
  });
});

// ─── apiKeyMiddleware ─────────────────────────────────────────────

describe("apiKeyMiddleware", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("returns 401 when X-Api-Key header is missing", async () => {
    const res = await request(app).get("/api/auth/me");
    expect(res.status).toBe(401);
  });

  // quick 261116-pe7 (security review): the API-key arm was the only auth path
  // that did not enforce the disabled lifecycle, so a suspended or soft-removed
  // account kept full access through its keys.
  const runMiddleware = async (user: unknown) => {
    (validateApiKey as jest.Mock).mockResolvedValue({
      createdBy: "u-key-owner",
      organizationId: "org-1",
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(user);
    const req = { headers: { "x-api-key": "sk-test-key" } } as never;
    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    } as never;
    const next = jest.fn();
    await apiKeyMiddleware(req as never, res as never, next);
    return { res: res as unknown as { status: jest.Mock; json: jest.Mock }, next };
  };

  it("returns 401 for a valid API key whose owner is disabled", async () => {
    const { res, next } = await runMiddleware({
      id: "u-key-owner",
      username: "sospeso",
      disabledAt: new Date("2026-11-16T00:00:00.000Z"),
    });
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: "Account is disabled" });
    expect(next).not.toHaveBeenCalled();
  });

  it("lets an enabled owner through", async () => {
    const { res, next } = await runMiddleware({
      id: "u-key-owner",
      username: "attivo",
      disabledAt: null,
    });
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });
});

// ─── Auth routes integration ──────────────────────────────────────

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 for non-existent user", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app).post("/api/auth/login").send({ username: "ghost", password: "secret123" });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Invalid credentials");
  });

  // G-4 (T-DRD-04): route-level loginSchema.safeParse — invalid body is a 400
  // { error, details } like every other auth route, NOT a 401 with a raw Zod
  // message leaked from the service-level parse.
  it("returns 400 { error, details } for an invalid/empty body (route-level safeParse)", async () => {
    const res = await request(app).post("/api/auth/login").send({});
    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
    expect(res.body).toHaveProperty("details");
    expect(prisma.user.findFirst).not.toHaveBeenCalled();
  });

  it("returns 400 { error, details } for a passwordless body", async () => {
    const res = await request(app).post("/api/auth/login").send({ username: "someone" });
    expect(res.status).toBe(400);
    expect(res.body).toHaveProperty("details");
  });

  // G-5 (T-DRD-04): dummy-bcrypt timing hardening — user-not-found must run a
  // bcrypt.compare against the fixed throwaway hash so response timing no
  // longer distinguishes existing vs non-existing usernames.
  it("runs a dummy bcrypt.compare on the user-not-found path (timing hardening)", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    const bcrypt = require("bcryptjs");
    const compareSpy = jest.spyOn(bcrypt, "compare");
    try {
      const res = await request(app).post("/api/auth/login").send({ username: "ghost", password: "secret123" });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Invalid credentials");
      // Both paths now cost one bcrypt.compare call.
      expect(compareSpy).toHaveBeenCalledTimes(1);
      // The dummy path never reaches a user hash: the presented password is
      // compared against the fixed module-level DUMMY hash.
      expect(compareSpy).toHaveBeenCalledWith("secret123", expect.any(String));
    } finally {
      compareSpy.mockRestore();
    }
  });

  it("returns 401 for wrong password", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "user-001",
      username: "regular",
      passwordHash: "$2a$12$hashedpassword",
    });
    const res = await request(app).post("/api/auth/login").send({ username: "regular", password: "wrongpassword" });
    expect(res.status).toBe(401);
  });

  // WR-05: the disabled state must not be an enumeration oracle. A wrong
  // password on a disabled account is indistinguishable from a wrong password
  // on an existing account or a non-existent user — the credential check runs
  // FIRST, so "Account is disabled" is reachable only after a valid compare.
  it("answers Invalid credentials for a disabled account with a wrong password (no enumeration)", async () => {
    const bcrypt = require("bcryptjs");
    const passwordHash = await bcrypt.hash("secret123", 12);
    (prisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "user-001",
      username: "regular",
      email: "regular@test.com",
      passwordHash,
      disabledAt: new Date(),
    });
    const compareSpy = jest.spyOn(bcrypt, "compare");
    try {
      const res = await request(app)
        .post("/api/auth/login")
        .send({ username: "regular", password: "wrongpassword" });
      expect(res.status).toBe(401);
      expect(res.body.error).toBe("Invalid credentials");
      // Exactly one compare — same cost class as the missing-user dummy path.
      expect(compareSpy).toHaveBeenCalledTimes(1);
    } finally {
      compareSpy.mockRestore();
    }
  });

  it("answers Account is disabled only after the valid password on a disabled account", async () => {
    const bcrypt = require("bcryptjs");
    const passwordHash = await bcrypt.hash("secret123", 12);
    (prisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "user-001",
      username: "regular",
      email: "regular@test.com",
      passwordHash,
      disabledAt: new Date(),
    });

    const res = await request(app)
      .post("/api/auth/login")
      .send({ username: "regular", password: "secret123" });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Account is disabled");
  });

  it("includes mustChangePassword in the login response", async () => {
    const bcrypt = require("bcryptjs");
    const passwordHash = await bcrypt.hash("secret123", 12);
    (prisma.user.findFirst as jest.Mock).mockResolvedValue({
      id: "user-001",
      username: "regular",
      email: "regular@test.com",
      passwordHash,
      firstName: null,
      lastName: null,
      avatar: null,
      customInstructions: null,
      textSize: null,
      mustChangePassword: true,
    });
    // getUserWithRoles() uses findUnique to fetch roles/permissions
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...regularUser, roles: [] });

    const res = await request(app).post("/api/auth/login").send({ username: "regular", password: "secret123" });
    expect(res.status).toBe(200);
    expect(res.body.user).toHaveProperty("mustChangePassword", true);
  });
});

// ─── POST /api/auth/change-password ───────────────────────────────

describe("POST /api/auth/change-password", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("stamps tokensValidAfter in the same update as the new password hash", async () => {
    const bcrypt = require("bcryptjs");
    const passwordHash = await bcrypt.hash("currentpass1", 4);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...regularUser, passwordHash });
    (prisma.user.update as jest.Mock).mockResolvedValue({});

    const token = generateTestToken("user-001");
    const res = await request(app)
      .post("/api/auth/change-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ currentPassword: "currentpass1", newPassword: "newpass123" });

    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-001" },
      data: expect.objectContaining({
        passwordHash: expect.any(String),
        salt: expect.any(String),
        tokensValidAfter: expect.any(Date),
      }),
    });
  });
});

// ─── POST /api/auth/set-initial-password ──────────────────────────

describe("POST /api/auth/set-initial-password", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without a token", async () => {
    const res = await request(app).post("/api/auth/set-initial-password").send({ newPassword: "longenough1" });
    expect(res.status).toBe(401);
  });

  it("sets the password and clears mustChangePassword with a valid token", async () => {
    // authMiddleware loads the user via findUnique; the handler then findUnique + update.
    // The gate requires mustChangePassword to be true for the rotation to proceed.
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...regularUser, mustChangePassword: true });
    (prisma.user.update as jest.Mock).mockResolvedValue({ ...regularUser, mustChangePassword: false });

    const token = generateTestToken("user-001");
    const res = await request(app)
      .post("/api/auth/set-initial-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ newPassword: "longenough1" });

    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user-001" },
        data: expect.objectContaining({ mustChangePassword: false, tokensValidAfter: expect.any(Date) }),
      }),
    );
  });

  it("rejects with 403 when no password change is required (anti account-takeover)", async () => {
    // Flag already cleared: the endpoint must refuse so a stolen session token
    // cannot rotate the password without the current-password check.
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...regularUser, mustChangePassword: false });

    const token = generateTestToken("user-001");
    const res = await request(app)
      .post("/api/auth/set-initial-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ newPassword: "longenough1" });

    expect(res.status).toBe(403);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects a password shorter than 8 characters with 400", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);

    const token = generateTestToken("user-001");
    const res = await request(app)
      .post("/api/auth/set-initial-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ newPassword: "short" });

    expect(res.status).toBe(400);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("GET /api/auth/users", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("scopes the listing to self ∪ sponsored sub-users for a non-admin (213 D-10 — the 403 contract retired)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    // Phase 185: the route now runs behind tenantContextMiddleware (D-09) —
    // seed a live membership so org resolution succeeds (D-01).
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: "00000000-0000-4000-8000-000000000001" });
    // Phase 213 (D-10): non-admin → self ∪ depth-1 sponsored sub-users;
    // empty sponsorship → visibleSet = [self].
    (prisma.userSponsorship.findMany as jest.Mock).mockResolvedValue([]);
    (prisma.user.findMany as jest.Mock).mockResolvedValue([regularUser]);
    const token = generateTestToken("user-001");
    const res = await request(app).get("/api/auth/users").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([expect.objectContaining({ id: "user-001", username: "regular" })]);
  });

  it("returns 200 for admin user", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // Phase 185: the route now runs behind tenantContextMiddleware (D-09) —
    // seed a live membership so org resolution succeeds (D-01).
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: "00000000-0000-4000-8000-000000000001" });
    (prisma.user.findMany as jest.Mock).mockResolvedValue([adminUser]);
    const token = generateTestToken("admin-001");
    const res = await request(app).get("/api/auth/users").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
  });
});

describe("GET /api/health", () => {
  it("returns ok status", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
  });
});

// ─── POST /api/auth/admin-reset-password (G-6, T-DRD-05) ──────────

describe("POST /api/auth/admin-reset-password", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("returns 401 without a token", async () => {
    const res = await request(app).post("/api/auth/admin-reset-password").send({ userId: "user-001", newPassword: "longenough1" });
    expect(res.status).toBe(401);
  });

  it("returns 403 for a non-admin token", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(regularUser);
    // Phase 185: the route now runs behind tenantContextMiddleware (D-09) —
    // seed a live membership so org resolution succeeds (D-01).
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: "00000000-0000-4000-8000-000000000001" });
    const token = generateTestToken("user-001");
    const res = await request(app)
      .post("/api/auth/admin-reset-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ userId: "user-001", newPassword: "longenough1" });
    expect(res.status).toBe(403);
  });

  // G-6: the shared adminResetPasswordSchema (safeParse) replaces the ad-hoc
  // destructure + manual length check → 400 { error, details } on bad bodies.
  it("returns 400 { error, details } when newPassword is missing", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // Phase 185: the route now runs behind tenantContextMiddleware (D-09) —
    // seed a live membership so org resolution succeeds (D-01).
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: "00000000-0000-4000-8000-000000000001" });
    const token = generateTestToken("admin-001");
    const res = await request(app)
      .post("/api/auth/admin-reset-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ userId: "user-001" });

    expect(res.status).toBe(400);
    expect(typeof res.body.error).toBe("string");
    expect(res.body).toHaveProperty("details");
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("returns 400 { error, details } for a non-UUID userId", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    // Phase 185: the route now runs behind tenantContextMiddleware (D-09) —
    // seed a live membership so org resolution succeeds (D-01).
    (prisma.organizationMember.findFirst as jest.Mock).mockResolvedValue({ organizationId: "00000000-0000-4000-8000-000000000001" });
    const token = generateTestToken("admin-001");
    const res = await request(app)
      .post("/api/auth/admin-reset-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ userId: "not-a-uuid", newPassword: "longenough1" });

    expect(res.status).toBe(400);
    expect(res.body).toHaveProperty("details");
  });

  it("resets the password and invalidates the auth cache with a valid body", async () => {
    // Real user ids are UUIDs (Prisma @default(uuid())); the new schema
    // enforces that, so the target userId must be UUID-shaped.
    const TARGET_USER_ID = "660e8400-e29b-41d4-a716-4466554402ff";
    // authMiddleware loads the admin via findUnique; the handler then does
    // findUnique (target) + update. Both return distinct payloads.
    (prisma.user.findUnique as jest.Mock)
      .mockResolvedValueOnce(adminUser) // authMiddleware caller
      .mockResolvedValueOnce({ ...regularUser, id: TARGET_USER_ID }); // target user
    (prisma.user.update as jest.Mock).mockResolvedValue({ ...regularUser, id: TARGET_USER_ID });

    const token = generateTestToken("admin-001");
    const res = await request(app)
      .post("/api/auth/admin-reset-password")
      .set("Authorization", `Bearer ${token}`)
      .send({ userId: TARGET_USER_ID, newPassword: "longenough1" });

    expect(res.status).toBe(200);
    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: TARGET_USER_ID },
        data: expect.objectContaining({
          passwordHash: expect.any(String),
          salt: expect.any(String),
          tokensValidAfter: expect.any(Date),
        }),
      }),
    );
  });
});

// ─── GET /api/auth/sso/status (public) ─────────────────────────────

describe("GET /api/auth/sso/status", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // Full SsoConfig row shape (mirrors the baseConfig fixture in sso.test.ts:372).
  const baseConfig = {
    id: "config-1",
    provider: "saml",
    enabled: true,
    clientId: "sp-entity-id",
    clientSecretEncrypted: "mock_encrypted:my-secret",
    discoveryUrl: null,
    entryPoint: "https://idp.example.com/sso",
    cert: "-----BEGIN CERTIFICATE-----",
    entityId: "simmetric-chat",
    redirectUri: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  it("is public — returns 200 without an auth header", async () => {
    (prisma.ssoConfig.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app).get("/api/auth/sso/status");
    expect(res.status).toBe(200);
  });

  it("returns the empty shape when no config row exists", async () => {
    (prisma.ssoConfig.findFirst as jest.Mock).mockResolvedValue(null);
    const res = await request(app).get("/api/auth/sso/status");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: false, provider: null, oidcProvider: null });
  });

  it("returns saml provider for an enabled saml config", async () => {
    (prisma.ssoConfig.findFirst as jest.Mock).mockResolvedValue(baseConfig);
    const res = await request(app).get("/api/auth/sso/status");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: true, provider: "saml", oidcProvider: null });
  });

  it("derives oidcProvider google from a Google discovery URL", async () => {
    (prisma.ssoConfig.findFirst as jest.Mock).mockResolvedValue({
      ...baseConfig,
      provider: "oidc",
      discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration",
    });
    const res = await request(app).get("/api/auth/sso/status");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: true, provider: "oidc", oidcProvider: "google" });
  });

  it("falls back to oidc for a custom discovery URL", async () => {
    (prisma.ssoConfig.findFirst as jest.Mock).mockResolvedValue({
      ...baseConfig,
      provider: "oidc",
      discoveryUrl: "https://idp.example.com/.well-known/openid-configuration",
    });
    const res = await request(app).get("/api/auth/sso/status");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ enabled: true, provider: "oidc", oidcProvider: "oidc" });
  });

  it("never leaks clientId, discoveryUrl, cert, entityId, or redirectUri", async () => {
    (prisma.ssoConfig.findFirst as jest.Mock).mockResolvedValue({
      ...baseConfig,
      provider: "oidc",
      discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration",
    });
    const res = await request(app).get("/api/auth/sso/status");
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("clientId");
    expect(res.body).not.toHaveProperty("discoveryUrl");
    expect(res.body).not.toHaveProperty("cert");
    expect(res.body).not.toHaveProperty("entityId");
    expect(res.body).not.toHaveProperty("redirectUri");
    expect(res.body).not.toHaveProperty("clientSecretConfigured");
  });
});

// ─── TEC-03b: jti minting / verify widening (D-02) ──────────────

describe("generateToken/verifyToken — jti (D-02)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRedis.mockReturnValue(null);
  });

  it("mints a UUIDv4 jti on every generateToken call", () => {
    const token = generateToken("admin-001");
    const payload = jwt.decode(token) as { userId: string; jti?: string };
    expect(payload.userId).toBe("admin-001");
    expect(payload.jti).toMatch(UUIDV4_RE);
  });

  it("mints distinct jtis across calls", () => {
    const p1 = jwt.decode(generateToken("admin-001")) as { jti?: string };
    const p2 = jwt.decode(generateToken("admin-001")) as { jti?: string };
    expect(p1.jti).not.toBe(p2.jti);
  });

  it("verifyToken returns the jti for a jti-bearing token", () => {
    const token = generateToken("admin-001");
    const payload = verifyToken(token);
    expect(payload.userId).toBe("admin-001");
    expect(payload.jti).toMatch(UUIDV4_RE);
  });

  it("verifyToken returns jti: undefined for a token signed without jti (D-04)", () => {
    const legacy = jwt.sign({ userId: "admin-001" }, "test-jwt-secret-for-unit-tests-32ch");
    const payload = verifyToken(legacy);
    expect(payload.userId).toBe("admin-001");
    expect(payload.jti).toBeUndefined();
  });
});

// ─── TEC-03b: authMiddleware revoked-jti enforcement (D-03) ─────

describe("authMiddleware — revoked jti (TEC-03b)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRedis.mockReturnValue(null);
  });

  it("returns 401 'Token revoked' when the payload jti is blacklisted", async () => {
    mockGetRedis.mockReturnValue({ get: jest.fn().mockResolvedValue("1"), set: jest.fn() });
    const token = jwt.sign({ userId: "admin-001", jti: "revoked-jti-1" }, "test-jwt-secret-for-unit-tests-32ch");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Token revoked");
  });

  it("returns 200 for a jti-bearing token with a blacklist miss", async () => {
    mockGetRedis.mockReturnValue({ get: jest.fn().mockResolvedValue(null), set: jest.fn() });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = jwt.sign({ userId: "admin-001", jti: "fresh-jti-1" }, "test-jwt-secret-for-unit-tests-32ch");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.username).toBe("admin");
  });

  it("still returns 200 for a no-jti legacy token (D-04, existing behavior)", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = generateTestToken("admin-001");
    const res = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.username).toBe("admin");
  });
});

// ─── I61: POST /api/auth/logout — honest revocation report ──────
// The route re-verifies the SAME Bearer token to read the caller's own jti and
// exp (the middleware does not expose them on req), sizes the blacklist entry
// to the remaining lifetime, and reports the actual write outcome.

describe("POST /api/auth/logout — honest revocation report (I61)", () => {
  const signLogoutToken = (jti?: string) =>
    jwt.sign(
      {
        userId: "admin-001",
        exp: Math.floor(Date.now() / 1000) + 1200,
        ...(jti ? { jti } : {}),
      },
      "test-jwt-secret-for-unit-tests-32ch",
    );

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRedis.mockReturnValue(null);
  });

  it("writes the caller's jti with its remaining lifetime and answers revoked:true", async () => {
    // set is revokeToken's write; get is consumed by the middleware check and
    // the auth cache (miss → DB), setex by the auth cache write.
    const redis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue("OK"),
      setex: jest.fn().mockResolvedValue("OK"),
    };
    mockGetRedis.mockReturnValue(redis);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = signLogoutToken("logout-jti-1");

    const res = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revoked: true });
    expect(redis.set).toHaveBeenCalledTimes(1);
    const [key, value, mode, ttl] = redis.set.mock.calls[0];
    expect(key).toBe("rev:jti:logout-jti-1");
    expect(value).toBe("1");
    expect(mode).toBe("EX");
    // The token's REMAINING lifetime (≈1200s), NOT the 86400s service default.
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(1200);
    expect(ttl).toBeLessThan(86400);
  });

  it("answers 200 redis-unavailable (never 500) when Redis is absent", async () => {
    mockGetRedis.mockReturnValue(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = signLogoutToken("logout-jti-2");

    const res = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revoked: false, reason: "redis-unavailable" });
  });

  it("answers 200 redis-error when the revocation write rejects", async () => {
    mockGetRedis.mockReturnValue({
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockRejectedValue(new Error("conn refused")),
      setex: jest.fn().mockResolvedValue("OK"),
    });
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = signLogoutToken("logout-jti-3");

    const res = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revoked: false, reason: "redis-error" });
  });

  it("answers 200 no-jti for a legacy token without a jti, without touching the store", async () => {
    const redis = {
      get: jest.fn().mockResolvedValue(null),
      set: jest.fn().mockResolvedValue("OK"),
      setex: jest.fn().mockResolvedValue("OK"),
    };
    mockGetRedis.mockReturnValue(redis);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    const token = signLogoutToken();

    const res = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ revoked: false, reason: "no-jti" });
    expect(redis.set).not.toHaveBeenCalled();
  });

  it("returns 401 from authMiddleware when the Authorization header is missing", async () => {
    const res = await request(app).post("/api/auth/logout");

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Missing or invalid authorization header");
  });
});

// ─── TEC-03b: register-with-admin revocation (OQ2, Task 3) ──────

describe("POST /api/auth/register (closed registration) — revoked jti (TEC-03b)", () => {
  const closedEnv = { ...jest.requireMock("../config/env").getEnv(), ALLOW_REGISTRATION: false };

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRedis.mockReturnValue(null);
  });

  it("returns 401 'Token revoked' for a revoked admin token before any user lookup", async () => {
    (jest.requireMock("../config/env").getEnv as jest.Mock).mockReturnValueOnce(closedEnv);
    mockGetRedis.mockReturnValue({ get: jest.fn().mockResolvedValue("1"), set: jest.fn() });
    const token = jwt.sign({ userId: "admin-001", jti: "revoked-admin-jti" }, "test-jwt-secret-for-unit-tests-32ch");

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "newuser", email: "new@test.com", password: "testpassword123" });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Token revoked");
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("refuses to mint users while the admin still owes a password rotation (403)", async () => {
    (jest.requireMock("../config/env").getEnv as jest.Mock).mockReturnValueOnce(closedEnv);
    mockGetRedis.mockReturnValue(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      ...adminUser,
      mustChangePassword: true,
    });
    const token = jwt.sign({ userId: "admin-001" }, "test-jwt-secret-for-unit-tests-32ch");

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "newuser", email: "new@test.com", password: "testpassword123" });

    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: "password_rotation_required" });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("refuses to mint users from a DISABLED admin token (401, fail closed)", async () => {
    (jest.requireMock("../config/env").getEnv as jest.Mock).mockReturnValueOnce(closedEnv);
    mockGetRedis.mockReturnValue(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({
      ...adminUser,
      disabledAt: new Date("2026-01-01T00:00:00Z"),
    });
    const token = jwt.sign({ userId: "admin-001" }, "test-jwt-secret-for-unit-tests-32ch");

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "newuser", email: "new@test.com", password: "testpassword123" });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Account is disabled");
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("lets a no-jti admin token pass the revocation gate and complete registration (201)", async () => {
    (jest.requireMock("../config/env").getEnv as jest.Mock).mockReturnValueOnce(closedEnv);
    mockGetRedis.mockReturnValue(null);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.user.create as jest.Mock).mockResolvedValue({
      id: "new-user-1",
      username: "newuser",
      email: "new@test.com",
      firstName: null,
      lastName: null,
      avatar: null,
      customInstructions: null,
      textSize: null,
      mustChangePassword: true,
    });
    (prisma.role.findFirst as jest.Mock).mockResolvedValue(null);
    // WR-01/G-182-01: register() now routes user creation + role grant +
    // membership through prisma.$transaction — make the shared mock's bare
    // jest.fn() execute the callback against the same prisma mock (the
    // documentBulkDelete precedent).
    // WR-03/G-182-06: mockImplementationOnce — jest.clearAllMocks() clears
    // call history but NOT implementations, so a persistent implementation
    // here would leak into later tests (order-dependency trap). Once-scoping
    // pins the behavior to exactly this test's single $transaction call.
    (prisma.$transaction as jest.Mock).mockImplementationOnce(
      async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    );

    const token = generateTestToken("admin-001");
    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "newuser", email: "new@test.com", password: "testpassword123" });

    expect(res.status).toBe(201);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // WR-03/G-182-06 content pin: the count alone cannot distinguish
    // "create + role grant + membership ran inside the tx" from "ran outside
    // it" — assert the tx callback actually executed the membership lookup
    // with the created user's id (the helper's first findFirst call) and the
    // user create itself.
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
    expect(prisma.organizationMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "new-user-1" }),
      }),
    );
  });
});

// quick 261001-wgv — register()'s LICENSE seat arm (checkUserSeatLimit):
// the denial must surface as 402 with the frozen requireFeatureLimit body
// vocabulary, on the registration routes, and must prevent user creation.
// The registration POLICY in this file resolves via isSelfRegistrationEnabled
// (mocked false in the factory): the self arm is reached by a per-test Once
// override; the trusted (admin) arm via the no-jti test's closedEnv recipe.
describe("quick 261001-wgv — max_users license seat limit (register arms)", () => {
  const licenseMock = jest.requireMock("../services/licenseService") as {
    checkUserSeatLimit: jest.Mock;
  };
  const sysConfigMock = jest.requireMock("../services/systemConfigService") as {
    isSelfRegistrationEnabled: jest.Mock;
  };

  const denySeat = () =>
    ({
      allowed: false,
      body: {
        error: "User limit reached. Your license allows up to 5 users.",
        feature: "max_users",
        limit: 5,
        current: 5,
        tier: "community",
      },
    });

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRedis.mockReturnValue(null);
  });

  it("POST /auth/register (self arm) → 402 seat body, no user created", async () => {
    licenseMock.checkUserSeatLimit.mockResolvedValueOnce(denySeat());
    sysConfigMock.isSelfRegistrationEnabled.mockResolvedValueOnce(true);
    (prisma.$transaction as jest.Mock).mockImplementationOnce(
      async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    );

    const res = await request(app)
      .post("/api/auth/register")
      .send({ username: "seatuser", email: "seat@test.com", password: "testpassword123" });

    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({
      error: "User limit reached. Your license allows up to 5 users.",
      feature: "max_users",
      limit: 5,
      current: 5,
      tier: "community",
    });
    // The seat arm sits BEFORE user creation inside the tx — a deny must not create.
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("POST /auth/register (trusted admin arm) → 402 via the AgencyError mapping, no user created", async () => {
    licenseMock.checkUserSeatLimit.mockResolvedValueOnce(denySeat());
    const closedEnv = { ...jest.requireMock("../config/env").getEnv(), ALLOW_REGISTRATION: false };
    (jest.requireMock("../config/env").getEnv as jest.Mock).mockReturnValueOnce(closedEnv);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue(adminUser);
    (prisma.$transaction as jest.Mock).mockImplementationOnce(
      async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    );

    const token = generateTestToken("admin-001");
    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "seatadmin", email: "seatadmin@test.com", password: "testpassword123" });

    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ feature: "max_users", limit: 5, current: 5, tier: "community" });
    expect(prisma.user.create).not.toHaveBeenCalled();
  });
});

// ─── quick 261117-jwt-epoch: credential epoch on the closed-registration
// admin branch (the second enforcement site) ───────────────────────────
// This branch authenticates a user JWT outside authMiddleware. Before the
// residual-bypass fix it checked the per-jti blacklist but never
// User.tokensValidAfter, so an admin token minted under a rotated password
// could still create users.
describe("POST /api/auth/register (closed registration) — credential epoch", () => {
  const closedEnv = { ...jest.requireMock("../config/env").getEnv(), ALLOW_REGISTRATION: false };
  const epoch = new Date("2026-11-16T12:00:00.000Z");
  const epochSeconds = Math.floor(epoch.getTime() / 1000);
  const JWT_SECRET = "test-jwt-secret-for-unit-tests-32ch";

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRedis.mockReturnValue(null);
  });

  afterEach(() => {
    // mockResolvedValue persists across jest.clearAllMocks(); reset so this
    // describe's epoch-bearing user cannot leak into any later describe.
    (prisma.user.findUnique as jest.Mock).mockReset();
    (prisma.user.findFirst as jest.Mock).mockReset();
    (prisma.user.create as jest.Mock).mockReset();
    (prisma.role.findFirst as jest.Mock).mockReset();
  });

  it("returns 401 for an admin token minted before the password rotation", async () => {
    (jest.requireMock("../config/env").getEnv as jest.Mock).mockReturnValueOnce(closedEnv);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...adminUser, tokensValidAfter: epoch });
    const token = jwt.sign({ userId: "admin-001", iat: epochSeconds - 1 }, JWT_SECRET);

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "epochuser", email: "epoch@test.com", password: "testpassword123" });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe("Token issued before credential rotation");
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("accepts an admin token minted in the SAME second as the rotation (201)", async () => {
    (jest.requireMock("../config/env").getEnv as jest.Mock).mockReturnValueOnce(closedEnv);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ ...adminUser, tokensValidAfter: epoch });
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.user.create as jest.Mock).mockResolvedValue({
      id: "epoch-user-1",
      username: "epochuser",
      email: "epoch@test.com",
      firstName: null,
      lastName: null,
      avatar: null,
      customInstructions: null,
      textSize: null,
      mustChangePassword: true,
    });
    (prisma.role.findFirst as jest.Mock).mockResolvedValue(null);
    (prisma.$transaction as jest.Mock).mockImplementationOnce(
      async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
    );
    const token = jwt.sign({ userId: "admin-001", iat: epochSeconds }, JWT_SECRET);

    const res = await request(app)
      .post("/api/auth/register")
      .set("Authorization", `Bearer ${token}`)
      .send({ username: "epochuser", email: "epoch@test.com", password: "testpassword123" });

    expect(res.status).toBe(201);
    expect(prisma.user.create).toHaveBeenCalledTimes(1);
  });
});