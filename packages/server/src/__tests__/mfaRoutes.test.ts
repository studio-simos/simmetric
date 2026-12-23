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
import { generateToken } from "../services/authService";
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
  // Generate one step in the past so the request stays inside the ±1 window
  // even if it crosses a 30-second boundary.
  return buildTotp(secretBase32, USERNAME).generate({ timestamp: Date.now() - 30_000 });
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

    const updateArgs = (prisma.totpCredential.update as jest.Mock).mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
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
