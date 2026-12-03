// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 12 (AUTH-04/AUTH-06 — D-01..D-04) — the login-guard seam battery.
 *
 * Proves, against the REAL login route and the REAL authService:
 *  - absent seam: `{ user, token }`, no guard is registered (byte-identical);
 *  - allow: the response is unchanged;
 *  - challenge: 200 { mfaRequired, challengeId, expiresAt, uiUrl }, no token,
 *    plus the signed HttpOnly path-scoped `plugin_assets` credential;
 *  - deny: 403 { code: "mfa_locked", … }, no token, no challenge id;
 *  - throw / DB failure: 503 { code: "mfa_unavailable" }, no token (D-04);
 *  - `getSessionUser` equals `login`'s `user` for the same id and is null for
 *    a missing one.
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

jest.mock("../services/redisService", () => {
  const mockGetRedis = jest.fn();
  return {
    getRedis: mockGetRedis,
    isRedisAvailable: jest.fn(() => mockGetRedis() !== null),
  };
});

import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import request, { type Response as SupertestResponse } from "supertest";
import bcrypt from "bcryptjs";
import prisma from "../utils/prisma";
import authRouter from "../routes/auth";
import { login, getSessionUser } from "../services/authService";
import { setLoginGuard, getLoginGuard } from "../services/loginGuardRegistry";

const COOKIE_SECRET = "test-jwt-secret-for-unit-tests-32ch";

function buildApp(): Express {
  const app = express();
  app.use(express.json());
  app.use(cookieParser(COOKIE_SECRET));
  app.use("/api/auth", authRouter);
  return app;
}

const USER_ROW = {
  id: "local-user-001",
  username: "localoperator",
  email: "local@test.local",
  passwordHash: "",
  salt: "x",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  disabledAt: null,
};

const EXPECTED_USER = {
  id: "local-user-001",
  username: "localoperator",
  email: "local@test.local",
  firstName: null,
  lastName: null,
  avatar: null,
  customInstructions: null,
  textSize: null,
  mustChangePassword: false,
  roles: [],
  permissions: [],
};

async function postLogin(password = "local-secret-123") {
  return request(buildApp())
    .post("/api/auth/login")
    .send({ username: "localoperator", password });
}

function setCookieHeader(res: SupertestResponse): string[] {
  const raw = res.headers["set-cookie"];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? raw : [raw];
}

beforeEach(async () => {
  jest.clearAllMocks();
  // Process-global slot (Pitfall 2) — always reset.
  setLoginGuard(null);

  USER_ROW.passwordHash = await bcrypt.hash("local-secret-123", 4);

  (prisma.user.findFirst as jest.Mock).mockResolvedValue({ ...USER_ROW });
  (prisma.user.findUnique as jest.Mock).mockImplementation(async (args: { where?: { id?: string }; select?: unknown }) => {
    if (args?.where?.id === "missing-user") return null;
    // getUserWithRoles issues a second findUnique with `select: { disabledAt }`.
    if (args?.select) return { disabledAt: null };
    return { ...USER_ROW, roles: [], permissionOverrides: [] };
  });
});

afterEach(() => {
  setLoginGuard(null);
});

describe("login guard — absent seam (AUTH-04 byte-identity)", () => {
  it("returns exactly { user, token } and never registers a guard", async () => {
    expect(getLoginGuard()).toBeNull();

    const res = await postLogin();

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.token.length).toBeGreaterThan(0);
    expect(res.body.user).toEqual(EXPECTED_USER);
    expect(setCookieHeader(res)).toEqual([]);
  });
});

describe("login guard — allow verdict", () => {
  it("returns the unchanged { user, token } envelope", async () => {
    const guard = jest.fn(async () => ({ verdict: "allow" as const }));
    setLoginGuard(guard);

    const res = await postLogin();

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(res.body.user).toEqual(EXPECTED_USER);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledWith({ userId: "local-user-001" });
    expect(setCookieHeader(res)).toEqual([]);
  });
});

describe("login guard — challenge verdict", () => {
  const CHALLENGE = {
    verdict: "challenge" as const,
    challengeId: "challenge-opaque-id-1",
    expiresAt: "2026-11-19T10:05:00.000Z",
    uiUrl: "/saas-security",
  };

  it("answers 200 { mfaRequired, challengeId, expiresAt, uiUrl } with no token", async () => {
    setLoginGuard(() => CHALLENGE);

    const res = await postLogin();

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      mfaRequired: true,
      challengeId: "challenge-opaque-id-1",
      expiresAt: "2026-11-19T10:05:00.000Z",
      uiUrl: "/saas-security",
    });
    expect(res.body).not.toHaveProperty("token");
  });

  it("mints a signed HttpOnly path-scoped plugin_assets credential", async () => {
    setLoginGuard(() => CHALLENGE);

    const res = await postLogin();
    const cookies = setCookieHeader(res);
    const asset = cookies.find((c) => c.startsWith("plugin_assets="));

    expect(asset).toBeDefined();
    expect(asset).toContain("HttpOnly");
    expect(asset).toContain("Path=/api/plugin-assets");
    // Signed: express prefixes the value with `s%3A` (URL-encoded "s:").
    expect(asset).toContain("s%3A");
  });
});

describe("login guard — deny verdict (D-03)", () => {
  it("answers 403 mfa_locked with no token and no challenge id", async () => {
    setLoginGuard(() => ({
      verdict: "deny",
      code: "mfa_locked",
      retryAfterSeconds: 900,
      uiUrl: "/saas-security",
    }));

    const res = await postLogin();

    expect(res.status).toBe(403);
    expect(res.body).toEqual({
      code: "mfa_locked",
      retryAfterSeconds: 900,
      uiUrl: "/saas-security",
    });
    expect(res.body).not.toHaveProperty("token");
    expect(res.body).not.toHaveProperty("challengeId");
    expect(setCookieHeader(res).some((c) => c.startsWith("plugin_assets="))).toBe(true);
  });
});

describe("login guard — fail-closed (D-04)", () => {
  it("a throwing guard answers 503 mfa_unavailable with no token", async () => {
    setLoginGuard(() => {
      throw new Error("guard blew up (db down)");
    });

    const res = await postLogin();

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ code: "mfa_unavailable", uiUrl: "/login" });
    expect(res.body).not.toHaveProperty("token");
    expect(setCookieHeader(res).some((c) => c.startsWith("plugin_assets="))).toBe(true);
  });

  it("an async rejection is not converted to allow", async () => {
    setLoginGuard(async () => {
      throw new Error("async failure");
    });

    const res = await postLogin();

    expect(res.status).toBe(503);
    expect(res.body.code).toBe("mfa_unavailable");
    expect(res.body).not.toHaveProperty("token");
  });
});

describe("getSessionUser (Q-01)", () => {
  it("returns the same user payload login returns for the same id", async () => {
    const session = await login({ username: "localoperator", password: "local-secret-123" });
    const user = await getSessionUser("local-user-001");

    expect(user).toEqual(session.user);
    expect(user).toEqual(EXPECTED_USER);
  });

  it("returns null for a missing user", async () => {
    await expect(getSessionUser("missing-user")).resolves.toBeNull();
  });
});
