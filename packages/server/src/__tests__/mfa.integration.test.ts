// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-01/SEC-02/SEC-03; D-10/D-12/D-13/D-14/D-21) — real-Postgres
 * core TOTP lifecycle integration suite.
 *
 * Manual real-Postgres verification: run with
 *   pnpm --filter @simmetric-chat/server test:integration -- src/__tests__/mfa.integration.test.ts
 * when Postgres on :5434 is available (uses the auth.integration.test.ts
 * harness: per-file worker DB cloned from the migrated template). The
 * automated gate for the plan stays the unit route/LDAP/rate-limit suites.
 *
 * Covers migration tables, enroll start ciphertext-only storage, confirm with
 * a locally generated code + 10 recovery codes, login factor challenge,
 * verify session mint, replay guard, 5-failure lockout, recovery single-use,
 * regenerate invalidation and disable clearing back to the default login.
 */

import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import request from "supertest";
import * as OTPAuth from "otpauth";
import { ensureOrgMembership } from "../../jest.setup.integration";

const PASSWORD = "mfa-integration-password-123";
const USERNAME = `mfa_integration_${crypto.randomBytes(4).toString("hex")}`;

let app: ReturnType<typeof import("../index").createApp>;
let prisma: import("@prisma/client").PrismaClient;
let userId: string;

let token: string;
let manualKey: string;
let challengeId: string;
let lastAcceptedCode: string;
let recoveryCodes: string[];
let regeneratedCodes: string[];

function buildLocalTotp(secretBase32: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: "Simmetric Chat",
    label: USERNAME,
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

function generateCode(secretBase32: string, timestampMs: number = Date.now()): string {
  return buildLocalTotp(secretBase32).generate({ timestamp: timestampMs });
}

function invalidCode(secretBase32: string): string {
  const now = Date.now();
  const totp = buildLocalTotp(secretBase32);
  const valid = new Set([
    totp.generate({ timestamp: now - 30_000 }),
    totp.generate({ timestamp: now }),
    totp.generate({ timestamp: now + 30_000 }),
  ]);
  for (let i = 0; i < 1_000_000; i++) {
    const candidate = String(i).padStart(6, "0");
    if (!valid.has(candidate)) return candidate;
  }
  throw new Error("no invalid TOTP code candidate found");
}

function postLogin() {
  return request(app).post("/api/auth/login").send({ username: USERNAME, password: PASSWORD });
}

function postVerify(id: string, code: string) {
  return request(app).post("/api/auth/mfa/verify").send({ challengeId: id, code });
}

async function resetCounters(): Promise<void> {
  await prisma.totpCredential.update({
    where: { userId },
    data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
  });
}

async function resetReplayGuard(): Promise<void> {
  await prisma.totpCredential.update({
    where: { userId },
    data: { lastTotpCounter: null },
  });
}

beforeAll(async () => {
  const { createApp } = await import("../index");
  app = createApp();

  const { default: prismaClient } = await import("../utils/prisma");
  prisma = prismaClient;
  await prisma.$connect();

  const salt = await bcrypt.genSalt(12);
  const user = await prisma.user.create({
    data: {
      username: USERNAME,
      email: `${USERNAME}@test.local`,
      passwordHash: await bcrypt.hash(PASSWORD, salt),
      salt,
    },
  });
  userId = user.id;

  const userRole = await prisma.role.findUnique({ where: { name: "user" } });
  if (userRole) {
    await prisma.userRole.create({ data: { userId, roleId: userRole.id } });
  }
  await ensureOrgMembership(prisma, userId);
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("core TOTP MFA — real Postgres lifecycle (Phase 279)", () => {
  it("totp_credentials, totp_recovery_codes and totp_challenges exist after migrate deploy", async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(
      "SELECT table_name FROM information_schema.tables " +
        "WHERE table_schema = 'public' " +
        "AND table_name IN ('totp_credentials', 'totp_recovery_codes', 'totp_challenges')",
    );
    expect(rows.map((row) => row.table_name).sort()).toEqual([
      "totp_challenges",
      "totp_credentials",
      "totp_recovery_codes",
    ]);
  });

  it("enroll start returns otpauthUri/manualKey once and stores only ciphertext", async () => {
    const loginRes = await postLogin();
    expect(loginRes.status).toBe(200);
    expect(Object.keys(loginRes.body).sort()).toEqual(["token", "user"]);
    token = loginRes.body.token as string;

    const start = await request(app)
      .post("/api/auth/mfa/enroll/start")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: PASSWORD });
    expect(start.status).toBe(200);
    expect(Object.keys(start.body).sort()).toEqual(["expiresAt", "manualKey", "otpauthUri"]);
    expect(start.body.otpauthUri.startsWith("otpauth://totp/")).toBe(true);
    manualKey = start.body.manualKey as string;

    const row = await prisma.totpCredential.findUnique({ where: { userId } });
    expect(row).not.toBeNull();
    expect(row!.pendingSecretEncrypted).toBeTruthy();
    expect(row!.pendingSecretEncrypted).not.toContain(manualKey);
    expect(row!.pendingSecretEncrypted).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
    expect(row!.secretEncrypted).toBeNull();
    expect(row!.enabledAt).toBeNull();
  });

  it("confirm with a code from the manual key promotes to active and returns 10 recovery codes", async () => {
    const confirm = await request(app)
      .post("/api/auth/mfa/enroll/confirm")
      .set("Authorization", `Bearer ${token}`)
      .send({ code: generateCode(manualKey) });
    expect(confirm.status).toBe(200);
    expect(Object.keys(confirm.body)).toEqual(["recoveryCodes"]);
    recoveryCodes = confirm.body.recoveryCodes as string[];
    expect(recoveryCodes).toHaveLength(10);
    expect(new Set(recoveryCodes).size).toBe(10);
    for (const code of recoveryCodes) {
      expect(code).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    }

    const row = await prisma.totpCredential.findUnique({ where: { userId } });
    expect(row!.enabledAt).not.toBeNull();
    expect(row!.pendingSecretEncrypted).toBeNull();
    expect(row!.setupExpiresAt).toBeNull();
    expect(row!.secretEncrypted).toBeTruthy();
    expect(row!.secretEncrypted).not.toContain(manualKey);

    const storedCodes = await prisma.totpRecoveryCode.findMany({ where: { userId } });
    expect(storedCodes).toHaveLength(10);
    expect(storedCodes.every((code) => code.usedAt === null)).toBe(true);

    // Confirm consumed the current TOTP counter; clear the replay guard so the
    // next login verify can accept a fresh code deterministically.
    await resetReplayGuard();
  });

  it("login returns the native core TOTP challenge with no session token", async () => {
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
    expect(res.body).not.toHaveProperty("token");
    expect(res.headers["set-cookie"]).toBeUndefined();
    challengeId = res.body.challengeId as string;
  });

  it("verify with the current code returns a session", async () => {
    lastAcceptedCode = generateCode(manualKey);
    const res = await postVerify(challengeId, lastAcceptedCode);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(["token", "user"]);
    token = res.body.token as string;

    const me = await request(app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.id).toBe(userId);
  });

  it("rejects the same TOTP code on replay (replay guard)", async () => {
    const loginRes = await postLogin();
    expect(loginRes.status).toBe(200);
    const replay = await postVerify(loginRes.body.challengeId as string, lastAcceptedCode);
    expect(replay.status).toBe(400);
    expect(replay.body).toEqual({ code: "invalid_code" });
  });

  it("locks after five failed attempts and returns retryAfterSeconds on the fifth and after", async () => {
    await resetCounters();
    const loginRes = await postLogin();
    expect(loginRes.status).toBe(200);
    const lockChallengeId = loginRes.body.challengeId as string;

    for (let attempt = 1; attempt <= 4; attempt++) {
      const res = await postVerify(lockChallengeId, invalidCode(manualKey));
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ code: "invalid_code" });
    }

    const fifth = await postVerify(lockChallengeId, invalidCode(manualKey));
    expect(fifth.status).toBe(403);
    expect(fifth.body.code).toBe("mfa_locked");
    expect(fifth.body.retryAfterSeconds).toBeGreaterThan(0);

    const sixth = await postVerify(lockChallengeId, invalidCode(manualKey));
    expect(sixth.status).toBe(403);
    expect(sixth.body.code).toBe("mfa_locked");
    expect(sixth.body.retryAfterSeconds).toBeGreaterThan(0);

    const row = await prisma.totpCredential.findUnique({ where: { userId } });
    expect(row!.failedAttempts).toBe(5);
    expect(row!.lockoutUntil).not.toBeNull();

    await resetCounters();
  });

  it("accepts a recovery code once and rejects reuse", async () => {
    const firstLogin = await postLogin();
    expect(firstLogin.status).toBe(200);
    const first = await postVerify(firstLogin.body.challengeId as string, recoveryCodes[0]!);
    expect(first.status).toBe(200);
    expect(Object.keys(first.body).sort()).toEqual(["token", "user"]);
    token = first.body.token as string;

    const used = await prisma.totpRecoveryCode.count({
      where: { userId, usedAt: { not: null } },
    });
    expect(used).toBe(1);

    const secondLogin = await postLogin();
    expect(secondLogin.status).toBe(200);
    const reuse = await postVerify(secondLogin.body.challengeId as string, recoveryCodes[0]!);
    expect(reuse.status).toBe(400);
    expect(reuse.body).toEqual({ code: "invalid_recovery" });
  });

  it("regenerate invalidates old recovery codes and new codes work", async () => {
    const regenerate = await request(app)
      .post("/api/auth/mfa/recovery-codes/regenerate")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: PASSWORD, code: recoveryCodes[1]! });
    expect(regenerate.status).toBe(200);
    expect(Object.keys(regenerate.body)).toEqual(["recoveryCodes"]);
    const newCodes = regenerate.body.recoveryCodes as string[];
    regeneratedCodes = newCodes;
    expect(newCodes).toHaveLength(10);
    expect(new Set(newCodes).size).toBe(10);

    const stored = await prisma.totpRecoveryCode.findMany({ where: { userId } });
    expect(stored).toHaveLength(10);
    expect(stored.every((code) => code.usedAt === null)).toBe(true);

    const status = await request(app)
      .get("/api/auth/mfa/status")
      .set("Authorization", `Bearer ${token}`);
    expect(status.status).toBe(200);
    expect(status.body).toEqual({
      enabled: true,
      enabledAt: expect.any(String),
      pendingEnrollment: false,
      recoveryCodesRemaining: 10,
      lockedUntil: null,
    });

    await resetCounters();

    // An old (replaced) code no longer works.
    const oldLogin = await postLogin();
    expect(oldLogin.status).toBe(200);
    const oldCode = await postVerify(oldLogin.body.challengeId as string, recoveryCodes[2]!);
    expect(oldCode.status).toBe(400);
    expect(oldCode.body).toEqual({ code: "invalid_recovery" });

    // A new code works once with a fresh session.
    const newLogin = await postLogin();
    expect(newLogin.status).toBe(200);
    const fresh = await postVerify(newLogin.body.challengeId as string, newCodes[0]!);
    expect(fresh.status).toBe(200);
    expect(Object.keys(fresh.body).sort()).toEqual(["token", "user"]);
    token = fresh.body.token as string;
  });

  it("disable clears credential and recovery codes and the next login is the default { user, token }", async () => {
    // newCodes[0] was consumed by the fresh verify above; newCodes[1] is unused.
    const disable = await request(app)
      .post("/api/auth/mfa/disable")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: PASSWORD, code: regeneratedCodes[1]! });
    expect(disable.status).toBe(200);
    expect(disable.body).toEqual({ ok: true });

    const row = await prisma.totpCredential.findUnique({ where: { userId } });
    expect(row).not.toBeNull();
    expect(row!.secretEncrypted).toBeNull();
    expect(row!.pendingSecretEncrypted).toBeNull();
    expect(row!.setupExpiresAt).toBeNull();
    expect(row!.enabledAt).toBeNull();
    expect(row!.lastTotpCounter).toBeNull();
    expect(row!.failedAttempts).toBe(0);
    expect(row!.windowStartedAt).toBeNull();
    expect(row!.lockoutUntil).toBeNull();
    const remaining = await prisma.totpRecoveryCode.count({ where: { userId } });
    expect(remaining).toBe(0);

    const nextLogin = await postLogin();
    expect(nextLogin.status).toBe(200);
    expect(Object.keys(nextLogin.body).sort()).toEqual(["token", "user"]);
    expect(nextLogin.headers["set-cookie"]).toBeUndefined();

    const status = await request(app)
      .get("/api/auth/mfa/status")
      .set("Authorization", `Bearer ${nextLogin.body.token as string}`);
    expect(status.status).toBe(200);
    expect(status.body).toEqual({
      enabled: false,
      enabledAt: null,
      pendingEnrollment: false,
      recoveryCodesRemaining: 0,
      lockedUntil: null,
    });
  });
});
