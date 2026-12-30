// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-04, D-06/D-16/D-18) — six-site token-minting coverage matrix.
 *
 * Behavioral pins for every site that can mint a session token:
 *  1. core login (optional allow vs policy enroll vs enrolled challenge)
 *  2. POST /api/auth/mfa/verify (session only after core challenge + guard)
 *  3. composite LDAP/SSO refusals (referenced to authLdapComposite.test.ts; no token)
 *  4. self-registration and admin-register policy branches
 *  5. setup wizard POST /api/system/initialize (exempt; still mints a token)
 *  6. plugin ctx.generateToken delegation + LoginGuard ordering after core TOTP
 */

import "./helpers/setupEnv";

const mockGetSetting = jest.fn();
const mockSelfRegistrationEnabled = jest.fn();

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

jest.mock("../services/redisService", () => ({
  getRedis: jest.fn(() => null),
  isRedisAvailable: jest.fn(() => false),
}));

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
  setAuditLogDelegate: jest.fn(),
}));

jest.mock("../services/mailService", () => ({
  deliverResetLink: jest.fn(async () => undefined),
  sendMail: jest.fn(async () => undefined),
}));

jest.mock("../services/organizationService", () => ({
  ensureDefaultOrgMembership: jest.fn(async () => undefined),
}));

jest.mock("../services/licenseService", () => ({
  checkUserSeatLimit: jest.fn(async () => ({ allowed: true })),
  getLicenseInfo: jest.fn(() => ({
    tier: "community",
    licensee: "Test",
    expiresAt: null,
    features: {},
    valid: true,
  })),
  isFeatureEnabled: jest.fn(() => false),
  setLimitOverride: jest.fn(),
}));

jest.mock("../services/systemConfigService", () => ({
  getSetting: (...args: unknown[]) => mockGetSetting(...args),
  upsertSystemConfigRow: jest.fn(async () => undefined),
  // Phase 288 (T-288-06): the wizard's post-commit step drops the
  // config:ALLOW_REGISTRATION cache entry through the shared invalidation.
  invalidateGlobalConfigCache: jest.fn(async () => undefined),
  getOrgUserCeiling: jest.fn(async () => null),
  isResetViaEmailEnabled: jest.fn(async () => false),
  resolveSelfRegistrationOpen: (...args: unknown[]) => mockSelfRegistrationEnabled(...args),
  isSelfRegistrationEnabled: (...args: unknown[]) => mockSelfRegistrationEnabled(...args),
  seedConfigDefaults: jest.fn(),
  registerConfigKeyValidator: jest.fn(),
}));

jest.mock("../middleware/tenantContext", () => ({
  tenantContextMiddleware: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../middleware/rbac", () => ({
  requireAdmin: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../middleware/rateLimit", () => ({
  authRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  resetLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  probeRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
  mfaRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

jest.mock("../services/setupProviderSeed", () => ({
  buildSetupProviderSeed: jest.fn(() => null),
}));

jest.mock("../ocr/prewarm", () => ({
  prewarmModel: jest.fn(),
}));

jest.mock("../services/dlpEvalService", () => ({
  DLP_EVAL_LAST_RUN_KEY: "dlp:eval:last-run",
}));

jest.mock("../services/dlpBackfillService", () => ({
  assertEvalGatePassed: jest.fn(),
  countEligibleDocuments: jest.fn(),
  enqueueDlpBackfillBatch: jest.fn(),
}));

jest.mock("../services/ftsService", () => ({
  initPostgreSQLFTS: jest.fn(),
  MULTI_CONFIG_TSVECTOR: "",
}));

jest.mock("../utils/ssrfGuard", () => ({
  assertSafeProbeUrl: jest.fn(async (raw: string) => new URL(raw)),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import fs from "node:fs";
import path from "node:path";
import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import bcrypt from "bcryptjs";
import prisma from "../utils/prisma";
import authRouter from "../routes/auth";
import systemRouter from "../routes/system";
import {
  generateToken,
  verifyToken,
} from "../services/authService";
import { setLoginGuard } from "../services/loginGuardRegistry";
import { buildSaaSPluginContext } from "../services/pluginLoaderCore";
import { encrypt } from "../services/encryptionService";
import { sha256 } from "../services/resetTokenService";
import { buildTotp, generateTotpSecret } from "../services/mfaService";

const USER_ID = "token-sites-user-001";
const USERNAME = "tokensites";
const PASSWORD = "token-sites-secret-123";
const COOKIE_SECRET = "test-jwt-secret-for-unit-tests-32ch";
const ADMIN_ID = "token-sites-admin-001";

let passwordHash = "";

function buildApp(): Express {
  const app = express();
  app.use(express.json());
  app.use(cookieParser(COOKIE_SECRET));
  app.use("/api/auth", authRouter);
  app.use("/api/system", systemRouter);
  return app;
}

function setConfig(entries: Record<string, string>): void {
  mockGetSetting.mockImplementation(async (key: string) => ({
    key,
    value: entries[key] ?? "",
    readOnly: false,
  }));
}

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: USER_ID,
    username: USERNAME,
    email: "tokensites@test.local",
    passwordHash,
    salt: "x",
    firstName: null,
    lastName: null,
    avatar: null,
    customInstructions: null,
    textSize: null,
    mustChangePassword: false,
    disabledAt: null,
    tokensValidAfter: null,
    roles: [],
    permissionOverrides: [],
    ...overrides,
  };
}

function credentialRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "cred-1",
    userId: USER_ID,
    secretEncrypted: null,
    pendingSecretEncrypted: null,
    setupExpiresAt: null,
    enabledAt: null,
    lastTotpCounter: null,
    failedAttempts: 0,
    windowStartedAt: null,
    lockoutUntil: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function postLogin() {
  return request(buildApp())
    .post("/api/auth/login")
    .send({ username: USERNAME, password: PASSWORD });
}

function setCookieHeader(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers["set-cookie"];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? (raw as string[]) : [raw as string];
}

beforeEach(async () => {
  jest.clearAllMocks();
  setLoginGuard(null);
  delete process.env.ALLOW_REGISTRATION;
  passwordHash = await bcrypt.hash(PASSWORD, 4);
  setConfig({});
  mockSelfRegistrationEnabled.mockResolvedValue(true);

  (prisma.user.findFirst as jest.Mock).mockReset();
  (prisma.user.findFirst as jest.Mock).mockResolvedValue(null);
  (prisma.user.findUnique as jest.Mock).mockReset();
  (prisma.user.findUnique as jest.Mock).mockImplementation(
    async (args: { select?: Record<string, unknown> }) => {
      const select = args?.select;
      if (select) {
        const keys = Object.keys(select);
        if (keys.length === 1 && keys[0] === "username") return { username: USERNAME };
        if (keys.length === 1 && keys[0] === "disabledAt") return { disabledAt: null };
      }
      return userRow();
    },
  );
  (prisma.user.create as jest.Mock).mockReset();
  (prisma.user.create as jest.Mock).mockImplementation(
    async (args: { data?: Record<string, unknown> }) => ({
      ...userRow(),
      ...(args?.data ?? {}),
    }),
  );
  (prisma.role.findFirst as jest.Mock).mockReset();
  (prisma.role.findFirst as jest.Mock).mockImplementation(
    async (args: { where?: { name?: string } }) => {
      if (args?.where?.name === "Utente Cloud") {
        return { id: "role-cloud", name: "Utente Cloud", isDefault: false, permissions: [] };
      }
      if (args?.where?.name === "admin") {
        return { id: "admin-role", name: "admin", isDefault: false, permissions: [] };
      }
      return { id: "role-user", name: "user", isDefault: true, permissions: [] };
    },
  );
  (prisma.userRole.findMany as jest.Mock).mockResolvedValue([]);
  (prisma.userRole.count as jest.Mock).mockResolvedValue(0);
  (prisma.userRole.create as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.findUnique as jest.Mock).mockReset();
  (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.totpCredential.create as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.update as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpCredential.upsert as jest.Mock).mockResolvedValue({});
  (prisma.totpRecoveryCode.count as jest.Mock).mockResolvedValue(0);
  (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpRecoveryCode.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.totpRecoveryCode.createMany as jest.Mock).mockResolvedValue({ count: 10 });
  (prisma.totpChallenge.findUnique as jest.Mock).mockReset();
  (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.totpChallenge.create as jest.Mock).mockReset();
  (prisma.totpChallenge.create as jest.Mock).mockResolvedValue({});
  (prisma.totpChallenge.updateMany as jest.Mock).mockReset();
  (prisma.totpChallenge.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpChallenge.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.systemConfig.findFirst as jest.Mock).mockReset();
  (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue(null);
});

afterEach(() => {
  setLoginGuard(null);
});

describe("Site 1 — core login (POST /api/auth/login)", () => {
  it("allows an optional-policy unenrolled user and mints { user, token }", async () => {
    setConfig({ MFA_POLICY: JSON.stringify({ requirement: "optional", roleIds: [] }) });
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(userRow());
    const res = await postLogin();
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
  });

  it("returns the enroll envelope with enrollmentToken and no session under instance policy", async () => {
    setConfig({ MFA_POLICY: JSON.stringify({ requirement: "instance", roleIds: [] }) });
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(userRow());
    const res = await postLogin();
    expect(res.status).toBe(200);
    expect(res.body.mfaRequired).toBe(true);
    expect(res.body.factor).toBe("enroll");
    expect(res.body.enrollmentToken).toEqual(expect.any(String));
    expect(res.body.expiresAt).toEqual(expect.any(String));
    expect(res.body).not.toHaveProperty("token");
    expect(() => verifyToken(res.body.enrollmentToken as string)).toThrow("Invalid token");
    expect(prisma.totpChallenge.create).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        idHash: sha256(`mfa_enroll:${res.body.enrollmentToken as string}`),
        expiresAt: new Date(res.body.expiresAt as string),
      },
    });
  });

  it("challenges an enrolled user with factor totp and no token", async () => {
    setConfig({ MFA_POLICY: JSON.stringify({ requirement: "optional", roleIds: [] }) });
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(userRow());
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: new Date("2026-12-20T08:00:00.000Z") }),
    );
    const res = await postLogin();
    expect(res.status).toBe(200);
    expect(res.body.factor).toBe("totp");
    expect(res.body.mfaRequired).toBe(true);
    expect(res.body).not.toHaveProperty("token");
  });
});

describe("Site 2 — POST /api/auth/mfa/verify", () => {
  const CHALLENGE_ID = "b".repeat(64);

  function mockValidChallenge(secretEncrypted: string) {
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue({
      id: "ch-1",
      userId: USER_ID,
      idHash: sha256(CHALLENGE_ID),
      expiresAt: new Date(Date.now() + 60_000),
      attempts: 0,
      consumedAt: null,
      createdAt: new Date(),
    });
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted,
      }),
    );
  }

  it("mints a session only after the core challenge passes, then consults the guard", async () => {
    const secret = generateTotpSecret();
    mockValidChallenge(encrypt(secret.base32));
    const code = buildTotp(secret.base32, USERNAME).generate({
      timestamp: Date.now(),
    });

    const res = await request(buildApp())
      .post("/api/auth/mfa/verify")
      .send({ challengeId: CHALLENGE_ID, code });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(verifyToken(res.body.token as string).userId).toBe(USER_ID);
  });

  it("issues no token when the plugin guard challenges after the core factor", async () => {
    const secret = generateTotpSecret();
    mockValidChallenge(encrypt(secret.base32));
    setLoginGuard(async () => ({
      verdict: "challenge" as const,
      challengeId: "plugin-ch-1",
      expiresAt: "2026-12-23T13:00:00.000Z",
      uiUrl: "/saas-security",
    }));
    const code = buildTotp(secret.base32, USERNAME).generate({
      timestamp: Date.now(),
    });

    const res = await request(buildApp())
      .post("/api/auth/mfa/verify")
      .send({ challengeId: CHALLENGE_ID, code });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      mfaRequired: true,
      challengeId: "plugin-ch-1",
      expiresAt: "2026-12-23T13:00:00.000Z",
      uiUrl: "/saas-security",
    });
    expect(res.body).not.toHaveProperty("token");
    expect(
      setCookieHeader(res).some((c) => c.startsWith("plugin_assets=") && c.includes("HttpOnly")),
    ).toBe(true);
  });
});

describe("Site 3 — composite LDAP/SSO refusals", () => {
  it("defers to authLdapComposite.test.ts for the typed refusal arms (no token minted on that path)", () => {
    const suitePath = path.resolve(__dirname, "authLdapComposite.test.ts");
    const routePath = path.resolve(__dirname, "../routes/authLdapComposite.ts");
    expect(fs.existsSync(suitePath)).toBe(true);
    const suite = fs.readFileSync(suitePath, "utf8");
    const route = fs.readFileSync(routePath, "utf8");
    expect(suite).toContain("MFA typed arms");
    expect(route).toContain('logEvent("user", username, "ldap.login.mfa_blocked"');
    expect(route).toContain("MFA_SSO_DEFERRED_CODE");
  });
});

describe("Site 4 — self-registration and admin-register", () => {
  const REGISTER_INPUT = {
    username: "newtokensite",
    email: "newtokensite@test.local",
    password: PASSWORD,
  };

  it("self-registration under instance policy returns the enroll envelope with no session token", async () => {
    setConfig({ MFA_POLICY: JSON.stringify({ requirement: "instance", roleIds: [] }) });
    const res = await request(buildApp())
      .post("/api/auth/register")
      .send(REGISTER_INPUT);
    expect(res.status).toBe(201);
    expect(res.body.mfaRequired).toBe(true);
    expect(res.body.factor).toBe("enroll");
    expect(res.body.enrollmentToken).toEqual(expect.any(String));
    expect(res.body).not.toHaveProperty("token");
    expect(prisma.totpChallenge.create).toHaveBeenCalledTimes(1);
  });

  it("admin-register under policy returns user plus enroll marker with no token or enrollmentToken", async () => {
    setConfig({ MFA_POLICY: JSON.stringify({ requirement: "instance", roleIds: [] }) });
    const adminToken = generateToken(ADMIN_ID);
    const res = await request(buildApp())
      .post("/api/auth/admin-register")
      .set("Authorization", `Bearer ${adminToken}`)
      .send(REGISTER_INPUT);
    expect(res.status).toBe(201);
    expect(res.body.user).toEqual(expect.objectContaining({ username: REGISTER_INPUT.username }));
    expect(res.body.mfaRequired).toBe(true);
    expect(res.body.factor).toBe("enroll");
    expect(res.body).not.toHaveProperty("token");
    expect(res.body).not.toHaveProperty("enrollmentToken");
    expect(prisma.totpChallenge.create).not.toHaveBeenCalled();
  });

  it("optional policy keeps self-registration { user, token }", async () => {
    setConfig({ MFA_POLICY: JSON.stringify({ requirement: "optional", roleIds: [] }) });
    const res = await request(buildApp())
      .post("/api/auth/register")
      .send(REGISTER_INPUT);
    expect(res.status).toBe(201);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
  });
});

describe("Site 5 — setup wizard POST /api/system/initialize (exempt)", () => {
  it("still mints a session token when the policy is optional (fresh install)", async () => {
    setConfig({ setup_wizard_mode: "active", MFA_POLICY: "" });
    (prisma.systemConfig.findFirst as jest.Mock).mockResolvedValue({
      key: "setup_wizard_mode",
      value: "active",
    });
    const res = await request(buildApp())
      .post("/api/system/initialize")
      .send({
        username: "firstadmin",
        email: "firstadmin@test.local",
        password: PASSWORD,
      });
    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe("string");
    expect(verifyToken(res.body.token as string).userId).toEqual(expect.any(String));
    expect(res.body.user.username).toBe("firstadmin");
  });
});

describe("Site 6 — plugin ctx.generateToken and LoginGuard ordering", () => {
  it("delegates ctx.generateToken to authService.generateToken (valid session token)", () => {
    const ctx = buildSaaSPluginContext(express() as Express);
    const token = ctx.generateToken(USER_ID);
    expect(typeof token).toBe("string");
    expect(verifyToken(token).userId).toBe(USER_ID);
  });

  it("does not consult a registered LoginGuard when the core TOTP factor challenges first", async () => {
    const ctx = buildSaaSPluginContext(express() as Express);
    const guard = jest.fn(async () => ({
      verdict: "challenge" as const,
      challengeId: "plugin-ch-1",
      expiresAt: "2026-12-23T13:00:00.000Z",
      uiUrl: "/saas-security",
    }));
    ctx.registerLoginGuard!(guard);

    setConfig({ MFA_POLICY: JSON.stringify({ requirement: "optional", roleIds: [] }) });
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(userRow());
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: new Date("2026-12-20T08:00:00.000Z") }),
    );

    const res = await postLogin();
    expect(res.status).toBe(200);
    expect(res.body.factor).toBe("totp");
    expect(res.body).not.toHaveProperty("uiUrl");
    expect(res.body).not.toHaveProperty("token");
    expect(guard).not.toHaveBeenCalled();
  });
});
