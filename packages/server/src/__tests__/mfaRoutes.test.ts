// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-01, D-10/D-11/D-12/D-13/D-21) — MFA management route battery.
 *
 * Covers GET /mfa/status, POST /mfa/enroll/start and POST /mfa/enroll/confirm
 * against the real auth router: 401 arms, strict validation, status shape,
 * wrong-password and success arms, encrypted pending persistence, confirm
 * errors/success + content-free audit, and the D-21/D-13 re-auth matrix
 * (lockout-first, failed attempts, enrolled-code requirement, replay advance,
 * one-time recovery code, failure counting and counter reset).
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

jest.mock("../services/eventLogService", () => ({
  logEvent: jest.fn(async () => undefined),
}));

import express, { type Express } from "express";
import cookieParser from "cookie-parser";
import request from "supertest";
import bcrypt from "bcryptjs";
import prisma from "../utils/prisma";
import authRouter from "../routes/auth";
import { generateToken, createEnrollmentToken, verifyToken } from "../services/authService";
import { logEvent } from "../services/eventLogService";
import { encrypt, decrypt } from "../services/encryptionService";
import { sha256 } from "../services/resetTokenService";
import {
  buildTotp,
  generateTotpSecret,
  ENROLLMENT_TTL_MS,
} from "../services/mfaService";
import { setLoginGuard } from "../services/loginGuardRegistry";

const USER_ID = "local-user-001";
const USERNAME = "localoperator";
const PASSWORD = "local-secret-123";
const COOKIE_SECRET = "test-jwt-secret-for-unit-tests-32ch";
const TOKEN = generateToken(USER_ID);

let passwordHash = "";

function buildApp(): Express {
  const app = express();
  app.use(express.json());
  app.use(cookieParser(COOKIE_SECRET));
  app.use("/api/auth", authRouter);
  return app;
}

function authed(method: "get" | "post", path: string) {
  return request(buildApp())[method](path).set("Authorization", `Bearer ${TOKEN}`);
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

function invalidCodeFor(secretBase32: string, label: string, nowMs: number): string {
  const totp = buildTotp(secretBase32, label);
  const valid = new Set([
    totp.generate({ timestamp: nowMs - 30_000 }),
    totp.generate({ timestamp: nowMs }),
    totp.generate({ timestamp: nowMs + 30_000 }),
  ]);
  for (let i = 0; i < 1_000_000; i++) {
    const candidate = String(i).padStart(6, "0");
    if (!valid.has(candidate)) return candidate;
  }
  throw new Error("no invalid code candidate found");
}

function currentCode(secretBase32: string): string {
  // Use the CURRENT step: the server accepts the ±1 window around its own
  // clock, so a request that crosses a 30-second boundary after this call is
  // still accepted (step N is N-1 for a server already in step N+1). A
  // timestamp one step in the past went out of the window at that boundary.
  return buildTotp(secretBase32, USERNAME).generate({ timestamp: Date.now() });
}

function userRow() {
  return {
    id: USER_ID,
    username: USERNAME,
    email: "local@test.local",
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
  };
}

function postLogin() {
  return request(buildApp())
    .post("/api/auth/login")
    .send({ username: USERNAME, password: PASSWORD });
}

function postVerify(body: Record<string, unknown>) {
  return request(buildApp()).post("/api/auth/mfa/verify").send(body);
}

function enabledSecret() {
  const secret = generateTotpSecret();
  return { secretBase32: secret.base32, secretEncrypted: encrypt(secret.base32) };
}

function mockChallenge(challengeId: string, overrides: Record<string, unknown> = {}) {
  (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue({
    id: "ch-1",
    userId: USER_ID,
    idHash: sha256(challengeId),
    expiresAt: new Date(Date.now() + 60_000),
    attempts: 0,
    consumedAt: null,
    createdAt: new Date(),
    ...overrides,
  });
}

function setCookieHeader(res: { headers: Record<string, unknown> }): string[] {
  const raw = res.headers["set-cookie"];
  if (raw === undefined) return [];
  return Array.isArray(raw) ? (raw as string[]) : [raw as string];
}

beforeEach(async () => {
  jest.clearAllMocks();
  setLoginGuard(null);
  passwordHash = await bcrypt.hash(PASSWORD, 4);

  (prisma.user.findUnique as jest.Mock).mockImplementation(
    async (args: { where?: { id?: string }; select?: Record<string, unknown> }) => {
      const select = args?.select;
      if (select) {
        const keys = Object.keys(select);
        if (keys.length === 1 && keys[0] === "passwordHash") return { passwordHash };
        if (keys.length === 1 && keys[0] === "username") return { username: USERNAME };
        if (keys.length === 1 && keys[0] === "disabledAt") return { disabledAt: null };
      }
      return {
        id: USER_ID,
        username: USERNAME,
        email: "local@test.local",
        passwordHash,
        disabledAt: null,
        tokensValidAfter: null,
        mustChangePassword: false,
        roles: [],
        permissionOverrides: [],
      };
    },
  );

  (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.totpCredential.create as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.update as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpCredential.upsert as jest.Mock).mockResolvedValue({});
  (prisma.totpRecoveryCode.count as jest.Mock).mockResolvedValue(0);
  (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpRecoveryCode.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.totpRecoveryCode.createMany as jest.Mock).mockResolvedValue({ count: 10 });
  (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.totpChallenge.create as jest.Mock).mockResolvedValue({});
  (prisma.totpChallenge.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpChallenge.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
});

afterEach(() => {
  setLoginGuard(null);
});

describe("MFA routes — authentication and validation", () => {
  it("returns 401 without a session on all three routes", async () => {
    const app = buildApp();
    expect((await request(app).get("/api/auth/mfa/status")).status).toBe(401);
    expect(
      (await request(app).post("/api/auth/mfa/enroll/start").send({ password: PASSWORD })).status,
    ).toBe(401);
    expect(
      (await request(app).post("/api/auth/mfa/enroll/confirm").send({ code: "123456" })).status,
    ).toBe(401);
  });

  it("rejects unknown body keys with the existing 400 { error, details } shape", async () => {
    const res = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      extra: true,
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid request body");
    expect(res.body.details).toBeDefined();
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
  });
});

describe("GET /api/auth/mfa/status", () => {
  it("returns the inactive status shape", async () => {
    const res = await authed("get", "/api/auth/mfa/status");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      enabled: false,
      enabledAt: null,
      pendingEnrollment: false,
      recoveryCodesRemaining: 0,
      lockedUntil: null,
    });
  });

  it("reports enabled true and recoveryCodesRemaining 10 after confirm", async () => {
    const enabledAt = new Date("2026-12-22T10:00:00.000Z");
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt, secretEncrypted: encrypt("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567") }),
    );
    (prisma.totpRecoveryCode.count as jest.Mock).mockResolvedValue(10);

    const res = await authed("get", "/api/auth/mfa/status");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      pendingEnrollment: false,
      recoveryCodesRemaining: 10,
      lockedUntil: null,
    });
  });

  it("maps a status read failure to 503 mfa_unavailable", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockRejectedValueOnce(new Error("db down"));
    const res = await authed("get", "/api/auth/mfa/status");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ code: "mfa_unavailable" });
  });
});

describe("POST /api/auth/mfa/enroll/start", () => {
  it("returns 400 invalid_password on a wrong password and writes no pending candidate", async () => {
    const res = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: "wrong-password",
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_password" });
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
    expect(prisma.totpCredential.create).toHaveBeenCalledWith({
      data: { userId: USER_ID, failedAttempts: 1, windowStartedAt: expect.any(Date) },
    });
  });

  it("returns one-time URI/manual key/expiry and stores only encrypted pending columns", async () => {
    const before = Date.now();
    const res = await authed("post", "/api/auth/mfa/enroll/start").send({ password: PASSWORD });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["expiresAt", "manualKey", "otpauthUri"]);
    expect(res.body.otpauthUri.startsWith("otpauth://totp/")).toBe(true);
    expect(decodeURIComponent(res.body.otpauthUri)).toContain(`Simmetric Chat:${USERNAME}`);
    expect(typeof res.body.manualKey).toBe("string");

    const expiresAtMs = Date.parse(res.body.expiresAt as string);
    expect(expiresAtMs).toBeGreaterThanOrEqual(before + ENROLLMENT_TTL_MS - 2_000);
    expect(expiresAtMs).toBeLessThanOrEqual(Date.now() + ENROLLMENT_TTL_MS + 2_000);

    const args = (prisma.totpCredential.upsert as jest.Mock).mock.calls[0][0] as {
      where: { userId: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
    expect(args.where).toEqual({ userId: USER_ID });
    expect(Object.keys(args.update).sort()).toEqual([
      "pendingSecretEncrypted",
      "setupExpiresAt",
    ]);
    const cipher = args.update.pendingSecretEncrypted as string;
    expect(cipher).not.toContain(res.body.manualKey);
    expect(decrypt(cipher)).toBe(res.body.manualKey);
  });

  it("returns 403 mfa_locked before password/code validation when locked and writes nothing", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        lockoutUntil: new Date(Date.now() + 120_000),
        failedAttempts: 5,
        windowStartedAt: new Date(Date.now() - 60_000),
      }),
    );

    const res = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: "wrong-password",
      code: "123456",
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("mfa_locked");
    expect(res.body.retryAfterSeconds).toBeGreaterThanOrEqual(118);
    expect(res.body.retryAfterSeconds).toBeLessThanOrEqual(120);

    const passwordSelectCalls = (prisma.user.findUnique as jest.Mock).mock.calls.filter(
      (call: Array<{ select?: Record<string, unknown> }>) =>
        Boolean(call[0]?.select && "passwordHash" in call[0].select),
    );
    expect(passwordSelectCalls).toHaveLength(0);
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
    expect(prisma.totpCredential.updateMany).not.toHaveBeenCalled();
    expect(prisma.totpCredential.create).not.toHaveBeenCalled();
  });

  it("increments failedAttempts on a wrong password and locks on the 5th failure inside 15 minutes", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ failedAttempts: 0, windowStartedAt: null }),
    );
    const first = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: "wrong-password",
    });
    expect(first.status).toBe(400);
    expect(first.body).toEqual({ code: "invalid_password" });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: {
        userId: USER_ID,
        failedAttempts: 0,
        OR: [{ windowStartedAt: null }, { windowStartedAt: { lte: expect.any(Date) } }],
      },
      data: { failedAttempts: 1, windowStartedAt: expect.any(Date) },
    });

    jest.clearAllMocks();
    (prisma.totpCredential.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
    const windowStartedAt = new Date(Date.now() - 60_000);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ failedAttempts: 4, windowStartedAt, lockoutUntil: null }),
    );

    const fifth = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: "wrong-password",
    });
    expect(fifth.status).toBe(403);
    expect(fifth.body.code).toBe("mfa_locked");
    expect(fifth.body.retryAfterSeconds).toBeGreaterThanOrEqual(838);
    expect(fifth.body.retryAfterSeconds).toBeLessThanOrEqual(840);

    const expectedLockout = new Date(windowStartedAt.getTime() + 15 * 60 * 1000);
    const calls = (prisma.totpCredential.updateMany as jest.Mock).mock.calls as Array<
      [Record<string, unknown>]
    >;
    expect(calls[0]?.[0]).toEqual(expect.objectContaining({ data: { failedAttempts: 5 } }));
    expect(calls[1]?.[0]).toEqual(
      expect.objectContaining({ data: { lockoutUntil: expectedLockout } }),
    );
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
  });

  it("requires a current code for an enrolled user and leaves active state untouched without one", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
        lastTotpCounter: 42,
      }),
    );

    const res = await authed("post", "/api/auth/mfa/enroll/start").send({ password: PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_code" });
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();

    const updateCalls = (prisma.totpCredential.updateMany as jest.Mock).mock.calls as Array<
      [Record<string, unknown>]
    >;
    for (const [args] of updateCalls) {
      const data = (args.data ?? {}) as Record<string, unknown>;
      expect(data).not.toHaveProperty("secretEncrypted");
      expect(data).not.toHaveProperty("enabledAt");
      expect(data).not.toHaveProperty("lastTotpCounter");
    }
  });

  it("accepts a valid current TOTP code for an enrolled user and advances lastTotpCounter", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
        lastTotpCounter: 42,
      }),
    );
    const generatedAt = Date.now() - 30_000;
    const code = buildTotp(secret.base32, USERNAME).generate({ timestamp: generatedAt });
    const expectedCounter = Math.floor(generatedAt / 1000 / 30);

    const res = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code,
    });
    expect(res.status).toBe(200);
    expect(res.body.otpauthUri.startsWith("otpauth://totp/")).toBe(true);
    expect(prisma.totpCredential.upsert).toHaveBeenCalledTimes(1);

    const updateCalls = (prisma.totpCredential.updateMany as jest.Mock).mock.calls as Array<
      [Record<string, unknown>]
    >;
    const replayCall = updateCalls.find(
      ([args]) => ((args.data ?? {}) as Record<string, unknown>).lastTotpCounter !== undefined,
    );
    expect(replayCall?.[0]).toEqual(
      expect.objectContaining({ data: { lastTotpCounter: expectedCounter } }),
    );
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });
  });

  it("accepts an unused recovery code once and rejects it on reuse", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
      }),
    );

    const first = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code: "abcde-fghij",
    });
    expect(first.status).toBe(200);
    expect(prisma.totpRecoveryCode.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, codeHash: sha256("ABCDEFGHIJ"), usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    expect(prisma.totpCredential.upsert).toHaveBeenCalledTimes(1);

    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    const second = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code: "abcde-fghij",
    });
    expect(second.status).toBe(400);
    expect(second.body).toEqual({ code: "invalid_recovery" });
    expect(prisma.totpCredential.upsert).toHaveBeenCalledTimes(1);
  });

  it("counts a wrong current code as a failed attempt without resetting counters", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
        failedAttempts: 0,
        windowStartedAt: null,
      }),
    );
    const wrong = invalidCodeFor(secret.base32, USERNAME, Date.now());

    const res = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code: wrong,
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_code" });

    const updateCalls = (prisma.totpCredential.updateMany as jest.Mock).mock.calls as Array<
      [Record<string, unknown>]
    >;
    expect(updateCalls.some(([args]) => ((args.data ?? {}) as Record<string, unknown>).failedAttempts === 1)).toBe(true);
    expect(updateCalls.some(([args]) => ((args.data ?? {}) as Record<string, unknown>).failedAttempts === 0)).toBe(false);
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
  });

  it("resets failedAttempts/windowStartedAt/lockoutUntil after a successful re-auth", async () => {
    const secret = generateTotpSecret();
    const windowStartedAt = new Date(Date.now() - 30_000);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
        failedAttempts: 2,
        windowStartedAt,
        lockoutUntil: null,
      }),
    );
    const code = currentCode(secret.base32);

    const res = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code,
    });
    expect(res.status).toBe(200);
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });
  });
});

describe("POST /api/auth/mfa/enroll/confirm", () => {
  it("returns 400 invalid_code for a wrong code and writes nothing", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        pendingSecretEncrypted: encrypt(secret.base32),
        setupExpiresAt: new Date(Date.now() + 60_000),
      }),
    );
    const wrong = invalidCodeFor(secret.base32, USER_ID, Date.now());

    const res = await authed("post", "/api/auth/mfa/enroll/confirm").send({ code: wrong });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_code" });
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.createMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("returns 400 setup_expired when the pending setup has expired", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        pendingSecretEncrypted: encrypt(secret.base32),
        setupExpiresAt: new Date(Date.now() - 1_000),
      }),
    );

    const res = await authed("post", "/api/auth/mfa/enroll/confirm").send({ code: "123456" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "setup_expired" });
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("promotes the pending secret, returns exactly 10 recovery codes and emits a content-free audit", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        pendingSecretEncrypted: encrypt(secret.base32),
        setupExpiresAt: new Date(Date.now() + 60_000),
      }),
    );
    const code = currentCode(secret.base32);

    const res = await authed("post", "/api/auth/mfa/enroll/confirm").send({ code });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["recoveryCodes"]);
    const recoveryCodes = res.body.recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const recoveryCode of recoveryCodes) {
      expect(recoveryCode).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    }

    const promotionCall = (prisma.totpCredential.updateMany as jest.Mock).mock.calls
      .map((call) => call[0] as { data: Record<string, unknown> })
      .find((call) => call.data && "enabledAt" in call.data);
    expect(promotionCall).toBeDefined();
    const updateArgs = promotionCall!;
    expect(updateArgs.data.enabledAt).toEqual(expect.any(Date));
    expect(updateArgs.data.pendingSecretEncrypted).toBeNull();
    expect(decrypt(updateArgs.data.secretEncrypted as string)).toBe(secret.base32);

    const createManyArgs = (prisma.totpRecoveryCode.createMany as jest.Mock).mock.calls[0][0] as {
      data: Array<{ codeHash: string }>;
    };
    expect(createManyArgs.data).toHaveLength(10);
    createManyArgs.data.forEach((row, index) => {
      expect(row.codeHash).toBe(sha256(recoveryCodes[index]!.replace("-", "")));
    });

    expect(logEvent).toHaveBeenCalledWith("user", USER_ID, "mfa.enrolled", null, {});
  });
});

describe("POST /api/auth/login — core TOTP factor (D-04/D-07)", () => {
  it("returns 200 { mfaRequired, factor: 'totp', challengeId, expiresAt } with no uiUrl, token or cookie", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(userRow());
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: new Date("2026-12-20T08:00:00.000Z") }),
    );

    const res = await postLogin();

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual([
      "challengeId",
      "expiresAt",
      "factor",
      "mfaRequired",
    ]);
    expect(res.body.mfaRequired).toBe(true);
    expect(res.body.factor).toBe("totp");
    expect(res.body.challengeId).toMatch(/^[0-9a-f]{64}$/);
    expect(res.body).not.toHaveProperty("uiUrl");
    expect(res.body).not.toHaveProperty("token");
    expect(setCookieHeader(res)).toEqual([]);
    expect(prisma.totpChallenge.create).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        idHash: sha256(res.body.challengeId as string),
        expiresAt: new Date(res.body.expiresAt as string),
      },
    });
  });

  it("returns 403 mfa_locked with retryAfterSeconds and no uiUrl when core lockout is active", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(userRow());
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        failedAttempts: 5,
        windowStartedAt: new Date(Date.now() - 60_000),
        lockoutUntil: new Date(Date.now() + 120_000),
      }),
    );

    const res = await postLogin();

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("mfa_locked");
    expect(res.body).not.toHaveProperty("uiUrl");
    expect(res.body).not.toHaveProperty("token");
    expect(res.body.retryAfterSeconds).toBeGreaterThanOrEqual(118);
    expect(res.body.retryAfterSeconds).toBeLessThanOrEqual(120);
    expect(setCookieHeader(res)).toEqual([]);
    expect(prisma.totpChallenge.create).not.toHaveBeenCalled();
  });

  it("keeps the unenrolled default login byte-identical ({ user, token }, no extra keys, no cookie)", async () => {
    (prisma.user.findFirst as jest.Mock).mockResolvedValue(userRow());
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(null);

    const res = await postLogin();

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(typeof res.body.token).toBe("string");
    expect(res.body.user.id).toBe(USER_ID);
    expect(setCookieHeader(res)).toEqual([]);
  });
});

describe("POST /api/auth/mfa/verify — core challenge verification (D-09)", () => {
  const CHALLENGE_ID = "a".repeat(64);

  it("is public and rejects malformed bodies with 400 { error, details }", async () => {
    const missing = await postVerify({ challengeId: CHALLENGE_ID });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("Invalid request body");
    expect(missing.body.details).toBeDefined();

    const extra = await postVerify({
      challengeId: CHALLENGE_ID,
      code: "123456",
      extra: true,
    });
    expect(extra.status).toBe(400);
    expect(extra.body.error).toBe("Invalid request body");
  });

  it("returns { user, token } for a valid TOTP code and consumes the challenge", async () => {
    const { secretBase32, secretEncrypted } = enabledSecret();
    mockChallenge(CHALLENGE_ID);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: new Date("2026-12-20T08:00:00.000Z"), secretEncrypted }),
    );

    const res = await postVerify({
      challengeId: CHALLENGE_ID,
      code: currentCode(secretBase32),
    });

    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    expect(res.body.user.id).toBe(USER_ID);
    expect(prisma.totpChallenge.updateMany).toHaveBeenCalledWith({
      where: { idHash: sha256(CHALLENGE_ID), consumedAt: null },
      data: { consumedAt: expect.any(Date) },
    });
  });

  it("maps reused, expired and unknown challenges to flat 400 codes", async () => {
    mockChallenge(CHALLENGE_ID, { consumedAt: new Date() });
    const used = await postVerify({ challengeId: CHALLENGE_ID, code: "123456" });
    expect(used.status).toBe(400);
    expect(used.body).toEqual({ code: "challenge_used" });

    mockChallenge(CHALLENGE_ID, { expiresAt: new Date(Date.now() - 1_000) });
    const expired = await postVerify({ challengeId: CHALLENGE_ID, code: "123456" });
    expect(expired.status).toBe(400);
    expect(expired.body).toEqual({ code: "challenge_expired" });

    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(null);
    const unknown = await postVerify({ challengeId: CHALLENGE_ID, code: "123456" });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toEqual({ code: "invalid_challenge" });
  });

  it("returns 400 invalid_code for a wrong TOTP code", async () => {
    const { secretBase32, secretEncrypted } = enabledSecret();
    mockChallenge(CHALLENGE_ID);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: new Date("2026-12-20T08:00:00.000Z"), secretEncrypted }),
    );

    const res = await postVerify({
      challengeId: CHALLENGE_ID,
      code: invalidCodeFor(secretBase32, USERNAME, Date.now()),
    });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_code" });
  });

  it("accepts a recovery code once then fails on reuse", async () => {
    const { secretEncrypted } = enabledSecret();
    mockChallenge(CHALLENGE_ID);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: new Date("2026-12-20T08:00:00.000Z"), secretEncrypted }),
    );
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });

    const first = await postVerify({ challengeId: CHALLENGE_ID, code: "abcde-fghij" });
    expect(first.status).toBe(200);
    expect(Object.keys(first.body).sort()).toEqual(["token", "user"]);
    expect(prisma.totpRecoveryCode.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, codeHash: sha256("ABCDEFGHIJ"), usedAt: null },
      data: { usedAt: expect.any(Date) },
    });

    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    const second = await postVerify({ challengeId: CHALLENGE_ID, code: "abcde-fghij" });
    expect(second.status).toBe(400);
    expect(second.body).toEqual({ code: "invalid_recovery" });
  });

  it("locks on the 5th failed attempt and returns mfa_locked before parsing the 6th", async () => {
    const { secretEncrypted } = enabledSecret();
    const windowStartedAt = new Date(Date.now() - 60_000);
    mockChallenge(CHALLENGE_ID);
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted,
        failedAttempts: 4,
        windowStartedAt,
      }),
    );

    const fifth = await postVerify({ challengeId: CHALLENGE_ID, code: "wrongcode1" });
    expect(fifth.status).toBe(403);
    expect(fifth.body.code).toBe("mfa_locked");
    expect(fifth.body.retryAfterSeconds).toBeGreaterThanOrEqual(838);
    expect(fifth.body.retryAfterSeconds).toBeLessThanOrEqual(840);
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { lockoutUntil: new Date(windowStartedAt.getTime() + 15 * 60 * 1000) },
    });

    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockClear();
    (prisma.totpChallenge.updateMany as jest.Mock).mockClear();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted,
        failedAttempts: 5,
        windowStartedAt,
        lockoutUntil: new Date(Date.now() + 120_000),
      }),
    );

    const sixth = await postVerify({ challengeId: CHALLENGE_ID, code: "wrongcode1" });
    expect(sixth.status).toBe(403);
    expect(sixth.body.code).toBe("mfa_locked");
    expect(sixth.body.retryAfterSeconds).toBeGreaterThanOrEqual(118);
    expect(sixth.body.retryAfterSeconds).toBeLessThanOrEqual(120);
    expect(prisma.totpRecoveryCode.updateMany).not.toHaveBeenCalled();
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalled();
  });

  it("consults the plugin LoginGuard after core success and returns the plugin envelope with uiUrl and asset cookie", async () => {
    const { secretBase32, secretEncrypted } = enabledSecret();
    mockChallenge(CHALLENGE_ID);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: new Date("2026-12-20T08:00:00.000Z"), secretEncrypted }),
    );
    const guard = jest.fn(async () => ({
      verdict: "challenge" as const,
      challengeId: "plugin-ch-1",
      expiresAt: "2026-12-23T13:00:00.000Z",
      uiUrl: "/saas-security",
    }));
    setLoginGuard(guard);

    const res = await postVerify({
      challengeId: CHALLENGE_ID,
      code: currentCode(secretBase32),
    });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      mfaRequired: true,
      challengeId: "plugin-ch-1",
      expiresAt: "2026-12-23T13:00:00.000Z",
      uiUrl: "/saas-security",
    });
    expect(res.body).not.toHaveProperty("token");
    expect(guard).toHaveBeenCalledWith({ userId: USER_ID });
    const cookies = setCookieHeader(res);
    expect(
      cookies.some((c) => c.startsWith("plugin_assets=") && c.includes("HttpOnly")),
    ).toBe(true);
  });
});

describe("POST /api/auth/mfa/enroll/start|confirm — enrollmentToken path (D-18)", () => {
  async function makeEnrollmentToken(now: Date = new Date()) {
    (prisma.totpChallenge.create as jest.Mock).mockClear();
    const created = await createEnrollmentToken(USER_ID, now);
    const idHash = sha256(`mfa_enroll:${created.token}`);
    const row: {
      id: string;
      userId: string;
      idHash: string;
      expiresAt: Date;
      attempts: number;
      consumedAt: Date | null;
      createdAt: Date;
    } = {
      id: "enroll-1",
      userId: USER_ID,
      idHash,
      expiresAt: new Date(created.expiresAt),
      attempts: 0,
      consumedAt: null,
      createdAt: new Date(),
    };
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(row);
    return { ...created, idHash, row };
  }

  function pendingCredential() {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        pendingSecretEncrypted: encrypt(secret.base32),
        setupExpiresAt: new Date(Date.now() + 60_000),
      }),
    );
    return secret;
  }

  function postEnroll(path: string, body: Record<string, unknown>) {
    return request(buildApp()).post(path).send(body);
  }

  it("start and confirm succeed with a valid enrollmentToken and no Authorization header", async () => {
    const { token } = await makeEnrollmentToken();
    const start = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: PASSWORD,
    });
    expect(start.status).toBe(200);
    expect(Object.keys(start.body).sort()).toEqual(["expiresAt", "manualKey", "otpauthUri"]);

    const secret = pendingCredential();
    const confirm = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(confirm.status).toBe(200);
    expect(Object.keys(confirm.body).sort()).toEqual(["recoveryCodes", "token", "user"]);
    expect(confirm.body.recoveryCodes).toHaveLength(10);
    expect(verifyToken(confirm.body.token as string).userId).toBe(USER_ID);
  });

  it("confirm returns { recoveryCodes, user, token } and the minted session token opens /api/auth/me", async () => {
    const { token } = await makeEnrollmentToken();
    const secret = pendingCredential();
    const confirm = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(confirm.status).toBe(200);
    expect(confirm.body.user.id).toBe(USER_ID);

    const me = await request(buildApp())
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${confirm.body.token as string}`);
    expect(me.status).toBe(200);
    expect(me.body.id).toBe(USER_ID);
  });

  it("token-path confirm where the plugin guard challenges returns 200 plugin envelope plus 10 recoveryCodes and the asset cookie", async () => {
    const { token } = await makeEnrollmentToken();
    const secret = pendingCredential();
    setLoginGuard(async () => ({
      verdict: "challenge" as const,
      challengeId: "plugin-ch-1",
      expiresAt: "2026-12-23T13:00:00.000Z",
      uiUrl: "/saas-security",
    }));

    const res = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(res.status).toBe(200);
    expect(res.body.mfaRequired).toBe(true);
    expect(res.body.challengeId).toBe("plugin-ch-1");
    expect(res.body.expiresAt).toBe("2026-12-23T13:00:00.000Z");
    expect(res.body.uiUrl).toBe("/saas-security");
    expect(res.body.recoveryCodes).toHaveLength(10);
    expect(res.body).not.toHaveProperty("token");
    expect(
      setCookieHeader(res).some((c) => c.startsWith("plugin_assets=") && c.includes("HttpOnly")),
    ).toBe(true);
  });

  it("token-path confirm where the plugin guard locks returns 403 with retryAfterSeconds, uiUrl and 10 recoveryCodes", async () => {
    const { token } = await makeEnrollmentToken();
    const secret = pendingCredential();
    setLoginGuard(async () => ({
      verdict: "deny" as const,
      code: "mfa_locked" as const,
      retryAfterSeconds: 900,
      uiUrl: "/saas-security",
    }));

    const res = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("mfa_locked");
    expect(res.body.retryAfterSeconds).toBe(900);
    expect(res.body.uiUrl).toBe("/saas-security");
    expect(res.body.recoveryCodes).toHaveLength(10);
    expect(res.body).not.toHaveProperty("token");
  });

  it("token-path confirm where the plugin guard is unavailable returns 503 with uiUrl and 10 recoveryCodes", async () => {
    const { token } = await makeEnrollmentToken();
    const secret = pendingCredential();
    setLoginGuard(async () => {
      throw new Error("guard down");
    });

    const res = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe("mfa_unavailable");
    expect(res.body.uiUrl).toBe("/login");
    expect(res.body.recoveryCodes).toHaveLength(10);
    expect(res.body).not.toHaveProperty("token");
  });

  it("after confirm consumption the same token fails start and confirm with 400 invalid_enrollment_token", async () => {
    const { token, idHash, row } = await makeEnrollmentToken();
    const secret = pendingCredential();
    const confirm = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(confirm.status).toBe(200);
    expect(prisma.totpChallenge.updateMany).toHaveBeenCalledWith({
      where: { idHash, consumedAt: null, expiresAt: { gt: expect.any(Date) } },
      data: { consumedAt: expect.any(Date) },
    });

    row.consumedAt = new Date();
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(row);

    const startAgain = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: PASSWORD,
    });
    expect(startAgain.status).toBe(400);
    expect(startAgain.body).toEqual({ code: "invalid_enrollment_token" });

    const confirmAgain = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(confirmAgain.status).toBe(400);
    expect(confirmAgain.body).toEqual({ code: "invalid_enrollment_token" });
  });

  it("confirm refuses with 400 invalid_enrollment_token when the atomic consume loses", async () => {
    const { token } = await makeEnrollmentToken();
    const secret = pendingCredential();
    (prisma.totpChallenge.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });

    const res = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: currentCode(secret.base32),
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_enrollment_token" });
    expect(res.body).not.toHaveProperty("recoveryCodes");
    expect(res.body).not.toHaveProperty("token");
  });

  it("an expired enrollmentToken fails with 400 invalid_enrollment_token", async () => {
    const past = new Date(Date.now() - 11 * 60 * 1000);
    const { token } = await makeEnrollmentToken(past);
    // Keep the JWT itself valid (jwt.sign uses real time) while the stored
    // expiry is in the past.
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue({
      userId: USER_ID,
      idHash: sha256(`mfa_enroll:${token}`),
      expiresAt: new Date(Date.now() - 60_000),
      consumedAt: null,
    });

    const start = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: PASSWORD,
    });
    expect(start.status).toBe(400);
    expect(start.body).toEqual({ code: "invalid_enrollment_token" });

    const confirm = await postEnroll("/api/auth/mfa/enroll/confirm", {
      enrollmentToken: token,
      code: "123456",
    });
    expect(confirm.status).toBe(400);
    expect(confirm.body).toEqual({ code: "invalid_enrollment_token" });
  });

  it("the enrollmentToken used as Bearer on /api/auth/me returns 401", async () => {
    const { token } = await makeEnrollmentToken();
    const res = await request(buildApp())
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(res.status).toBe(401);
  });

  it("start with a valid token does not consume it (a second start succeeds)", async () => {
    const { token } = await makeEnrollmentToken();
    const first = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: PASSWORD,
    });
    expect(first.status).toBe(200);
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalled();

    const second = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: PASSWORD,
    });
    expect(second.status).toBe(200);
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalled();
  });

  it("token-path re-enrollment start requires a current code and accepts a valid TOTP code", async () => {
    const { token } = await makeEnrollmentToken();
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
        lastTotpCounter: 42,
      }),
    );

    const withoutCode = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: PASSWORD,
    });
    expect(withoutCode.status).toBe(400);
    expect(withoutCode.body).toEqual({ code: "invalid_code" });
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();

    const code = currentCode(secret.base32);
    const withCode = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: PASSWORD,
      code,
    });
    expect(withCode.status).toBe(200);
    expect(withCode.body.otpauthUri.startsWith("otpauth://totp/")).toBe(true);
  });

  it("token-path start re-auth failures increment shared lockout counters and write no pending state", async () => {
    const { token } = await makeEnrollmentToken();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ failedAttempts: 0, windowStartedAt: null }),
    );

    const wrong = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: "wrong-password",
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body).toEqual({ code: "invalid_password" });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: {
        userId: USER_ID,
        failedAttempts: 0,
        OR: [{ windowStartedAt: null }, { windowStartedAt: { lte: expect.any(Date) } }],
      },
      data: { failedAttempts: 1, windowStartedAt: expect.any(Date) },
    });
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
  });

  it("token-path start on a locked account returns 403 mfa_locked before validation and writes nothing", async () => {
    const { token } = await makeEnrollmentToken();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        lockoutUntil: new Date(Date.now() + 120_000),
        failedAttempts: 5,
        windowStartedAt: new Date(Date.now() - 60_000),
      }),
    );

    const res = await postEnroll("/api/auth/mfa/enroll/start", {
      enrollmentToken: token,
      password: "wrong-password",
      code: "123456",
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("mfa_locked");
    expect(res.body.retryAfterSeconds).toBeGreaterThanOrEqual(118);
    expect(res.body.retryAfterSeconds).toBeLessThanOrEqual(120);
    expect(prisma.totpCredential.upsert).not.toHaveBeenCalled();
    expect(prisma.totpCredential.create).not.toHaveBeenCalled();

    const passwordChecks = (prisma.user.findUnique as jest.Mock).mock.calls.filter(
      (call: Array<{ select?: Record<string, unknown> }>) =>
        Boolean(call[0]?.select && "passwordHash" in call[0].select),
    );
    expect(passwordChecks).toHaveLength(0);
  });

  it("session-Bearer flows still return { recoveryCodes } only and never consult the plugin guard", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        pendingSecretEncrypted: encrypt(secret.base32),
        setupExpiresAt: new Date(Date.now() + 60_000),
      }),
    );
    const guard = jest.fn(async () => ({
      verdict: "challenge" as const,
      challengeId: "plugin-ch-1",
      expiresAt: "2026-12-23T13:00:00.000Z",
      uiUrl: "/saas-security",
    }));
    setLoginGuard(guard);

    const res = await request(buildApp())
      .post("/api/auth/mfa/enroll/confirm")
      .set("Authorization", `Bearer ${TOKEN}`)
      .send({ code: currentCode(secret.base32) });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["recoveryCodes"]);
    expect(res.body.recoveryCodes).toHaveLength(10);
    expect(guard).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/mfa/disable and /mfa/recovery-codes/regenerate (D-10/D-12/D-13/D-21)", () => {
  function postDisable(body: Record<string, unknown>, withAuth = true) {
    const req = request(buildApp()).post("/api/auth/mfa/disable");
    if (withAuth) req.set("Authorization", `Bearer ${TOKEN}`);
    return req.send(body);
  }

  function postRegenerate(body: Record<string, unknown>, withAuth = true) {
    const req = request(buildApp()).post("/api/auth/mfa/recovery-codes/regenerate");
    if (withAuth) req.set("Authorization", `Bearer ${TOKEN}`);
    return req.send(body);
  }

  function enabledCredential(overrides: Record<string, unknown> = {}) {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
        ...overrides,
      }),
    );
    return secret;
  }

  it("returns 401 without a session on both routes", async () => {
    expect((await postDisable({ password: PASSWORD, code: "123456" }, false)).status).toBe(401);
    expect((await postRegenerate({ password: PASSWORD, code: "123456" }, false)).status).toBe(401);
  });

  it("rejects malformed bodies with 400 { error, details } and mutates nothing", async () => {
    const extra = await postDisable({ password: PASSWORD, code: "123456", extra: true });
    expect(extra.status).toBe(400);
    expect(extra.body.error).toBe("Invalid request body");
    expect(extra.body.details).toBeDefined();

    const missingCode = await postRegenerate({ password: PASSWORD });
    expect(missingCode.status).toBe(400);
    expect(missingCode.body.error).toBe("Invalid request body");
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.createMany).not.toHaveBeenCalled();
  });

  it("wrong password on disable returns 400 invalid_password and leaves state untouched", async () => {
    enabledCredential();
    const res = await postDisable({ password: "wrong-password", code: "123456" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_password" });
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("wrong current TOTP code on disable returns 400 invalid_code and leaves state untouched", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
      }),
    );
    const wrong = invalidCodeFor(secret.base32, USERNAME, Date.now());

    const res = await postDisable({ password: PASSWORD, code: wrong });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_code" });
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("consumed/unknown recovery code on regenerate returns 400 invalid_recovery and writes nothing", async () => {
    enabledCredential();
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });

    const res = await postRegenerate({ password: PASSWORD, code: "abcde-fghij" });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_recovery" });
    expect(prisma.totpRecoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.createMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("locked account returns 403 mfa_locked before password/code checks and mutates nothing", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        lockoutUntil: new Date(Date.now() + 120_000),
        failedAttempts: 5,
        windowStartedAt: new Date(Date.now() - 60_000),
      }),
    );

    const res = await postDisable({ password: "wrong-password", code: "123456" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("mfa_locked");
    expect(res.body.retryAfterSeconds).toBeGreaterThanOrEqual(118);
    expect(res.body.retryAfterSeconds).toBeLessThanOrEqual(120);
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();

    const passwordSelectCalls = (prisma.user.findUnique as jest.Mock).mock.calls.filter(
      (call: Array<{ select?: Record<string, unknown> }>) =>
        Boolean(call[0]?.select && "passwordHash" in call[0].select),
    );
    expect(passwordSelectCalls).toHaveLength(0);
  });

  it("shares lockout counters with login verify: four failed verify attempts plus one failed re-auth locks the fifth", async () => {
    const secret = generateTotpSecret();
    const windowStartedAt = new Date(Date.now() - 60_000);
    const enabledRow = credentialRow({
      enabledAt: new Date("2026-12-20T08:00:00.000Z"),
      secretEncrypted: encrypt(secret.base32),
      failedAttempts: 3,
      windowStartedAt,
    });
    const challengeId = "8".repeat(64);
    mockChallenge(challengeId);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(enabledRow);

    const wrongCode = invalidCodeFor(secret.base32, USERNAME, Date.now());
    const verifyRes = await postVerify({ challengeId, code: wrongCode });
    expect(verifyRes.status).toBe(400);
    expect(verifyRes.body).toEqual({ code: "invalid_code" });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: {
        userId: USER_ID,
        failedAttempts: 3,
        windowStartedAt: { gt: expect.any(Date) },
      },
      data: { failedAttempts: 4 },
    });

    // Same shared row now at 4 failures → the next re-auth failure locks.
    (prisma.totpCredential.updateMany as jest.Mock).mockClear();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
        failedAttempts: 4,
        windowStartedAt,
      }),
    );

    const disableRes = await postDisable({ password: "wrong-password", code: "123456" });
    expect(disableRes.status).toBe(403);
    expect(disableRes.body.code).toBe("mfa_locked");
    expect(disableRes.body.retryAfterSeconds).toBeGreaterThanOrEqual(838);
    expect(disableRes.body.retryAfterSeconds).toBeLessThanOrEqual(840);
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { lockoutUntil: new Date(windowStartedAt.getTime() + 15 * 60 * 1000) },
    });
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.deleteMany).not.toHaveBeenCalled();
  });

  it("successful disable clears every column, deletes recovery codes, audits empty metadata and status reports inactive", async () => {
    const secret = enabledCredential({ lastTotpCounter: 42, failedAttempts: 2 });
    const code = currentCode(secret.base32);

    const res = await postDisable({ password: PASSWORD, code });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });

    expect(prisma.totpCredential.update).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: {
        secretEncrypted: null,
        pendingSecretEncrypted: null,
        setupExpiresAt: null,
        enabledAt: null,
        lastTotpCounter: null,
        windowStartedAt: null,
        lockoutUntil: null,
        failedAttempts: 0,
      },
    });
    expect(prisma.totpRecoveryCode.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    expect(logEvent).toHaveBeenCalledWith("user", USER_ID, "mfa.disabled", null, {});
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });

    // After disable the account presents the default inactive status.
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.totpRecoveryCode.count as jest.Mock).mockResolvedValue(0);
    const status = await authed("get", "/api/auth/mfa/status");
    expect(status.status).toBe(200);
    expect(status.body).toEqual({
      enabled: false,
      enabledAt: null,
      pendingEnrollment: false,
      recoveryCodesRemaining: 0,
      lockedUntil: null,
    });
  });

  it("successful disable accepts an unused recovery code once", async () => {
    enabledCredential();
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });

    const res = await postDisable({ password: PASSWORD, code: "abcde-fghij" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(prisma.totpRecoveryCode.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, codeHash: sha256("ABCDEFGHIJ"), usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    expect(prisma.totpCredential.update).toHaveBeenCalledTimes(1);
  });

  it("successful regenerate returns 10 new codes, replaces all old hashes and audits empty metadata", async () => {
    const secret = enabledCredential();
    const code = currentCode(secret.base32);

    const res = await postRegenerate({ password: PASSWORD, code });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(["recoveryCodes"]);
    const recoveryCodes = res.body.recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const recoveryCode of recoveryCodes) {
      expect(recoveryCode).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    }

    expect(prisma.totpRecoveryCode.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    const createManyArgs = (prisma.totpRecoveryCode.createMany as jest.Mock).mock.calls[0][0] as {
      data: Array<{ userId: string; codeHash: string }>;
    };
    expect(createManyArgs.data).toHaveLength(10);
    createManyArgs.data.forEach((row, index) => {
      expect(row.userId).toBe(USER_ID);
      expect(row.codeHash).toBe(sha256(recoveryCodes[index]!.replace("-", "")));
    });
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
    expect(logEvent).toHaveBeenCalledWith("user", USER_ID, "mfa.recovery_regenerated", null, {});
  });

  it("regeneration invalidates old codes while new codes work once", async () => {
    const secret = enabledCredential();
    const regenerated = await postRegenerate({
      password: PASSWORD,
      code: currentCode(secret.base32),
    });
    expect(regenerated.status).toBe(200);
    const newCodes = regenerated.body.recoveryCodes as string[];

    // Old code no longer matches any stored hash → invalid_recovery.
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    const oldCode = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code: "zzzzz-zzzzz",
    });
    expect(oldCode.status).toBe(400);
    expect(oldCode.body).toEqual({ code: "invalid_recovery" });

    // New code matches once → success, then reuse fails.
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 1 });
    const firstNew = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code: newCodes[0],
    });
    expect(firstNew.status).toBe(200);
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    const reuseNew = await authed("post", "/api/auth/mfa/enroll/start").send({
      password: PASSWORD,
      code: newCodes[0],
    });
    expect(reuseNew.status).toBe(400);
    expect(reuseNew.body).toEqual({ code: "invalid_recovery" });
  });

  it("failed regenerate (wrong code) leaves every old recovery code intact", async () => {
    const secret = generateTotpSecret();
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        enabledAt: new Date("2026-12-20T08:00:00.000Z"),
        secretEncrypted: encrypt(secret.base32),
      }),
    );
    const wrong = invalidCodeFor(secret.base32, USERNAME, Date.now());

    const res = await postRegenerate({ password: PASSWORD, code: wrong });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ code: "invalid_code" });
    expect(prisma.totpRecoveryCode.deleteMany).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.createMany).not.toHaveBeenCalled();
    expect(logEvent).not.toHaveBeenCalled();
  });

  it("successful re-auth resets shared failure counters", async () => {
    const secret = enabledCredential({
      failedAttempts: 2,
      windowStartedAt: new Date(Date.now() - 30_000),
    });

    const res = await postRegenerate({
      password: PASSWORD,
      code: currentCode(secret.base32),
    });
    expect(res.status).toBe(200);
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });
  });
});
