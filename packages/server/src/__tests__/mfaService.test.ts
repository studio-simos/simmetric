// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-01, D-01..D-03/D-11/D-12/D-13/D-14/D-21) — mfaService unit battery.
 *
 * Covers TOTP parameters, URI prefix/issuer/label, delta 0 / ±1 window,
 * encrypted persistence (never plaintext), pending → active promotion, setup
 * expiry, inert abandoned pending rows, recovery-code generation/hashing and
 * content-free logging.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

import bcrypt from "bcryptjs";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { encrypt, decrypt } from "../services/encryptionService";
import { sha256 } from "../services/resetTokenService";
import {
  TOTP_ISSUER,
  TOTP_PERIOD_SECONDS,
  TOTP_DIGITS,
  TOTP_ALGORITHM,
  TOTP_SECRET_BYTES,
  TOTP_WINDOW,
  ENROLLMENT_TTL_MS,
  RECOVERY_CODE_COUNT,
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  buildTotp,
  generateTotpSecret,
  generateRecoveryCodes,
  normalizeRecoveryCode,
  hashRecoveryCode,
  getMfaStatus,
  startEnrollment,
  confirmEnrollment,
  verifyPassword,
  checkLockoutBeforeCode,
  claimAttempt,
  resetFailures,
  validateTotpCodeForUser,
  consumeRecoveryCode,
  verifyReauth,
} from "../services/mfaService";

const USER_ID = "user-mfa-1";
const LABEL = "alice";
const NOW = new Date("2026-12-23T12:00:00.000Z");

function baseRow(overrides: Record<string, unknown> = {}) {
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
    createdAt: NOW,
    updatedAt: NOW,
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

const loggerSpies: jest.SpyInstance[] = [];

function expectLoggerContentFree(secrets: string[]): void {
  for (const spy of loggerSpies) {
    for (const call of spy.mock.calls) {
      const serialized = JSON.stringify(call);
      for (const secret of secrets) {
        expect(serialized).not.toContain(secret);
      }
    }
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.totpCredential.create as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.update as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpCredential.upsert as jest.Mock).mockResolvedValue({});
  (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpRecoveryCode.count as jest.Mock).mockResolvedValue(0);
  (prisma.totpRecoveryCode.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.totpRecoveryCode.createMany as jest.Mock).mockResolvedValue({ count: 10 });
  (prisma.user.findUnique as jest.Mock).mockResolvedValue({ username: LABEL });

  loggerSpies.length = 0;
  for (const method of ["info", "warn", "error", "debug"] as const) {
    const spy = jest.spyOn(logger, method).mockImplementation(() => logger as never);
    loggerSpies.push(spy);
  }
});

afterEach(() => {
  for (const spy of loggerSpies) spy.mockRestore();
  loggerSpies.length = 0;
});

describe("TOTP parameters (D-11)", () => {
  it("fixes SHA1 / 6 digits / 30s / ±1 window / 20-byte secret", () => {
    expect(TOTP_ISSUER).toBe("Simmetric Chat");
    expect(TOTP_ALGORITHM).toBe("SHA1");
    expect(TOTP_DIGITS).toBe(6);
    expect(TOTP_PERIOD_SECONDS).toBe(30);
    expect(TOTP_WINDOW).toBe(1);
    expect(TOTP_SECRET_BYTES).toBe(20);
    expect(ENROLLMENT_TTL_MS).toBe(5 * 60 * 1000);
    expect(RECOVERY_CODE_COUNT).toBe(10);
    expect(LOCKOUT_MAX_ATTEMPTS).toBe(5);
    expect(LOCKOUT_WINDOW_MS).toBe(15 * 60 * 1000);

    const secret = generateTotpSecret();
    expect(secret.bytes.length).toBe(20);
    const totp = buildTotp(secret.base32, LABEL);
    expect(totp.issuer).toBe("Simmetric Chat");
    expect(totp.label).toBe(LABEL);
    expect(totp.algorithm).toBe("SHA1");
    expect(totp.digits).toBe(6);
    expect(totp.period).toBe(30);
  });

  it("builds an otpauth:// URI with issuer and label", () => {
    const secret = generateTotpSecret();
    const uri = buildTotp(secret.base32, LABEL).toString();
    expect(uri.startsWith("otpauth://totp/")).toBe(true);
    expect(uri).toContain("issuer=Simmetric%20Chat");
    expect(uri).toContain("algorithm=SHA1");
    expect(uri).toContain("digits=6");
    expect(uri).toContain("period=30");
    expect(decodeURIComponent(uri)).toContain(`Simmetric Chat:${LABEL}`);
  });
});

describe("TOTP validation (delta 0 and window ±1)", () => {
  const secretBase32 = generateTotpSecret().base32;

  beforeEach(() => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      baseRow({
        secretEncrypted: encrypt(secretBase32),
        enabledAt: NOW,
      }),
    );
  });

  it("accepts the current-window code (delta 0)", async () => {
    const code = buildTotp(secretBase32, LABEL).generate({ timestamp: NOW.getTime() });
    const result = await validateTotpCodeForUser(USER_ID, code, NOW);
    const expectedCounter = Math.floor(NOW.getTime() / 1000 / TOTP_PERIOD_SECONDS);
    expect(result).toEqual({ ok: true, counter: expectedCounter });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: USER_ID,
          OR: [{ lastTotpCounter: null }, { lastTotpCounter: { lt: expectedCounter } }],
        },
        data: { lastTotpCounter: expectedCounter },
      }),
    );
  });

  it("accepts adjacent-step codes and rejects two steps away", async () => {
    const totp = buildTotp(secretBase32, LABEL);
    const prevCode = totp.generate({ timestamp: NOW.getTime() - 30_000 });
    const nextCode = totp.generate({ timestamp: NOW.getTime() + 30_000 });
    const farCode = totp.generate({ timestamp: NOW.getTime() + 60_000 });

    const baseCounter = Math.floor(NOW.getTime() / 1000 / TOTP_PERIOD_SECONDS);
    await expect(validateTotpCodeForUser(USER_ID, prevCode, NOW)).resolves.toEqual({
      ok: true,
      counter: baseCounter - 1,
    });
    await expect(validateTotpCodeForUser(USER_ID, nextCode, NOW)).resolves.toEqual({
      ok: true,
      counter: baseCounter + 1,
    });
    await expect(validateTotpCodeForUser(USER_ID, farCode, NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });
  });

  it("rejects a code when the conditional replay update matches no row", async () => {
    const code = buildTotp(secretBase32, LABEL).generate({ timestamp: NOW.getTime() });
    (prisma.totpCredential.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    await expect(validateTotpCodeForUser(USER_ID, code, NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });
  });

  it("rejects an invalid code without touching the replay counter", async () => {
    const code = invalidCodeFor(secretBase32, LABEL, NOW.getTime());
    await expect(validateTotpCodeForUser(USER_ID, code, NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });
    expect(prisma.totpCredential.updateMany).not.toHaveBeenCalled();
  });
});

describe("startEnrollment (D-03/D-11)", () => {
  it("returns the one-time URI and manual key and persists only encrypted pending state", async () => {
    const result = await startEnrollment(USER_ID, LABEL, NOW);

    expect(result.otpauthUri.startsWith("otpauth://totp/")).toBe(true);
    expect(result.manualKey.length).toBeGreaterThan(0);
    expect(result.expiresAt).toBe(new Date(NOW.getTime() + ENROLLMENT_TTL_MS).toISOString());

    const args = (prisma.totpCredential.upsert as jest.Mock).mock.calls[0][0] as {
      where: { userId: string };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    };
    expect(args.where).toEqual({ userId: USER_ID });
    expect(Object.keys(args.create).sort()).toEqual([
      "pendingSecretEncrypted",
      "setupExpiresAt",
      "userId",
    ]);
    expect(Object.keys(args.update).sort()).toEqual([
      "pendingSecretEncrypted",
      "setupExpiresAt",
    ]);

    const createCipher = args.create.pendingSecretEncrypted as string;
    const updateCipher = args.update.pendingSecretEncrypted as string;
    expect(createCipher).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
    expect(updateCipher).toMatch(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/);
    expect(createCipher).not.toContain(result.manualKey);
    expect(decrypt(createCipher)).toBe(result.manualKey);
    expect(decrypt(updateCipher)).toBe(result.manualKey);
    expect(args.update).not.toHaveProperty("secretEncrypted");
    expect(args.update).not.toHaveProperty("enabledAt");
    expect(args.update).not.toHaveProperty("lastTotpCounter");
    expect(args.update).not.toHaveProperty("lockoutUntil");

    expectLoggerContentFree([result.manualKey, result.otpauthUri]);
  });
});

describe("confirmEnrollment (pending → active)", () => {
  const secretBase32 = generateTotpSecret().base32;

  function pendingRow(expiresAt: Date) {
    return baseRow({
      pendingSecretEncrypted: encrypt(secretBase32),
      setupExpiresAt: expiresAt,
    });
  }

  it("promotes pending to active in one transaction, seeds lastTotpCounter and returns 10 recovery codes", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      pendingRow(new Date(NOW.getTime() + 60_000)),
    );
    const code = buildTotp(secretBase32, USER_ID).generate({ timestamp: NOW.getTime() });
    const result = await confirmEnrollment(USER_ID, code, NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.recoveryCodes).toHaveLength(10);
    expect(new Set(result.recoveryCodes).size).toBe(10);
    for (const recoveryCode of result.recoveryCodes) {
      expect(recoveryCode).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    }

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    const expectedCounter = Math.floor(NOW.getTime() / 1000 / TOTP_PERIOD_SECONDS);
    const promotionCall = (prisma.totpCredential.updateMany as jest.Mock).mock.calls
      .map((call) => call[0] as { where: { userId: string }; data: Record<string, unknown> })
      .find((call) => call.data && "enabledAt" in call.data);
    expect(promotionCall).toBeDefined();
    const updateArgs = promotionCall!;
    expect(updateArgs.where).toEqual({
      userId: USER_ID,
      pendingSecretEncrypted: expect.any(String),
    });
    expect(updateArgs.data).toEqual({
      secretEncrypted: expect.stringMatching(/^[0-9a-f]+:[0-9a-f]+:[0-9a-f]+$/),
      pendingSecretEncrypted: null,
      setupExpiresAt: null,
      enabledAt: NOW,
      lastTotpCounter: expectedCounter,
      failedAttempts: 0,
      windowStartedAt: null,
      lockoutUntil: null,
    });
    expect(updateArgs.data.secretEncrypted).not.toContain(secretBase32);
    expect(decrypt(updateArgs.data.secretEncrypted as string)).toBe(secretBase32);

    expect(prisma.totpRecoveryCode.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
    });
    const createManyArgs = (prisma.totpRecoveryCode.createMany as jest.Mock).mock
      .calls[0][0] as { data: Array<{ userId: string; codeHash: string }> };
    expect(createManyArgs.data).toHaveLength(10);
    createManyArgs.data.forEach((row, index) => {
      expect(row.userId).toBe(USER_ID);
      expect(row.codeHash).toBe(hashRecoveryCode(result.recoveryCodes[index]!));
    });

    expectLoggerContentFree([secretBase32, code, ...result.recoveryCodes]);
  });

  it("returns setup_expired when setupExpiresAt is missing or elapsed", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(confirmEnrollment(USER_ID, "123456", NOW)).resolves.toEqual({
      ok: false,
      code: "setup_expired",
    });

    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValueOnce(
      pendingRow(new Date(NOW.getTime() - 1_000)),
    );
    await expect(confirmEnrollment(USER_ID, "123456", NOW)).resolves.toEqual({
      ok: false,
      code: "setup_expired",
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
  });

  it("returns invalid_code for a wrong code and writes nothing", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      pendingRow(new Date(NOW.getTime() + 60_000)),
    );
    const wrong = invalidCodeFor(secretBase32, USER_ID, NOW.getTime());
    await expect(confirmEnrollment(USER_ID, wrong, NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.totpCredential.update).not.toHaveBeenCalled();
  });
});

describe("abandoned pending rows are inert (D-02)", () => {
  it("reports enabled=false and pendingEnrollment=true; enabledAt is never inferred from the secret", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      baseRow({
        pendingSecretEncrypted: encrypt("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"),
        secretEncrypted: encrypt("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"),
        setupExpiresAt: new Date(NOW.getTime() + 60_000),
        enabledAt: null,
      }),
    );
    (prisma.totpRecoveryCode.count as jest.Mock).mockResolvedValue(0);

    await expect(getMfaStatus(USER_ID)).resolves.toEqual({
      enabled: false,
      enabledAt: null,
      pendingEnrollment: true,
      recoveryCodesRemaining: 0,
      lockedUntil: null,
    });

    await expect(validateTotpCodeForUser(USER_ID, "123456", NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });
    expect(prisma.totpCredential.updateMany).not.toHaveBeenCalled();
  });

  it("reports the active status shape when enabledAt is set", async () => {
    const enabledAt = new Date("2026-12-20T08:00:00.000Z");
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      baseRow({ enabledAt, secretEncrypted: encrypt("AB") }),
    );
    (prisma.totpRecoveryCode.count as jest.Mock).mockResolvedValue(10);

    await expect(getMfaStatus(USER_ID)).resolves.toEqual({
      enabled: true,
      enabledAt: enabledAt.toISOString(),
      pendingEnrollment: false,
      recoveryCodesRemaining: 10,
      lockedUntil: null,
    });
  });
});

describe("recovery codes (D-12)", () => {
  it("generates 10 unique XXXXX-XXXXX Base32 codes", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    }
  });

  it("normalizes and hashes with sha256 hex of the normalized form", () => {
    expect(normalizeRecoveryCode("abcde-fghij")).toBe("ABCDEFGHIJ");
    expect(normalizeRecoveryCode(" ab-cd ef ")).toBe("ABCDEF");
    expect(hashRecoveryCode("abcde-fghij")).toBe(sha256("ABCDEFGHIJ"));
  });

  it("consumes a recovery code via a conditional usedAt=null update", async () => {
    await expect(consumeRecoveryCode(USER_ID, "abcde-fghij", NOW)).resolves.toEqual({ ok: true });
    expect(prisma.totpRecoveryCode.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, codeHash: sha256("ABCDEFGHIJ"), usedAt: null },
      data: { usedAt: NOW },
    });

    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    await expect(consumeRecoveryCode(USER_ID, "abcde-fghij", NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_recovery",
    });
  });
});

describe("verifyPassword", () => {
  it("returns true for the stored bcrypt hash and false otherwise", async () => {
    const passwordHash = await bcrypt.hash("correct-password", 4);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ passwordHash });
    await expect(verifyPassword(USER_ID, "correct-password")).resolves.toBe(true);
    await expect(verifyPassword(USER_ID, "wrong-password")).resolves.toBe(false);
  });

  it("returns false without throwing when the user is missing or the read fails", async () => {
    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(verifyPassword(USER_ID, "any")).resolves.toBe(false);
    (prisma.user.findUnique as jest.Mock).mockRejectedValueOnce(new Error("db down"));
    await expect(verifyPassword(USER_ID, "any")).resolves.toBe(false);
  });
});

describe("shared lockout primitives (D-13/D-21)", () => {
  it("checkLockoutBeforeCode blocks an active lockout and ignores an expired window", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValueOnce(
      baseRow({ lockoutUntil: new Date(NOW.getTime() + 30_000) }),
    );
    await expect(checkLockoutBeforeCode(USER_ID, NOW)).resolves.toEqual({
      blocked: true,
      retryAfterSeconds: 30,
    });

    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValueOnce(
      baseRow({
        failedAttempts: LOCKOUT_MAX_ATTEMPTS,
        windowStartedAt: new Date(NOW.getTime() - LOCKOUT_WINDOW_MS - 1_000),
        lockoutUntil: null,
      }),
    );
    await expect(checkLockoutBeforeCode(USER_ID, NOW)).resolves.toBeNull();
  });

  it("claimAttempt creates an inert row on first use and CAS-increments an unexpired window", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValueOnce(null);
    await expect(claimAttempt(USER_ID, NOW)).resolves.toEqual({
      attemptNumber: 1,
      windowStartedAt: NOW,
    });
    expect(prisma.totpCredential.create).toHaveBeenCalledWith({
      data: { userId: USER_ID, failedAttempts: 1, windowStartedAt: NOW },
    });

    const windowStartedAt = new Date(NOW.getTime() - 60_000);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValueOnce(
      baseRow({ failedAttempts: 2, windowStartedAt }),
    );
    await expect(claimAttempt(USER_ID, NOW)).resolves.toEqual({
      attemptNumber: 3,
      windowStartedAt,
    });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: {
        userId: USER_ID,
        failedAttempts: 2,
        windowStartedAt: { gt: new Date(NOW.getTime() - LOCKOUT_WINDOW_MS) },
      },
      data: { failedAttempts: 3 },
    });
  });

  it("resetFailures clears failedAttempts, windowStartedAt and lockoutUntil", async () => {
    await resetFailures(USER_ID);
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });
  });
});

describe("verifyReauth (D-21/D-13)", () => {
  it("checks lockout BEFORE password or code validation and claims no attempt", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValueOnce(
      baseRow({ lockoutUntil: new Date(NOW.getTime() + 60_000), failedAttempts: 5 }),
    );
    await expect(verifyReauth(USER_ID, "pw", undefined, NOW)).resolves.toEqual({
      ok: false,
      code: "mfa_locked",
      retryAfterSeconds: 60,
    });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.totpCredential.updateMany).not.toHaveBeenCalled();
    expect(prisma.totpCredential.create).not.toHaveBeenCalled();
  });

  it("locks on the 5th failed password inside the 15-minute window", async () => {
    const windowStartedAt = new Date(NOW.getTime() - 60_000);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      baseRow({ failedAttempts: 4, windowStartedAt }),
    );
    const passwordHash = await bcrypt.hash("correct-password", 4);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ passwordHash });

    const result = await verifyReauth(USER_ID, "wrong-password", undefined, NOW);
    expect(result).toEqual({
      ok: false,
      code: "mfa_locked",
      retryAfterSeconds: 840,
    });

    const expectedLockout = new Date(windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
    const updateCalls = (prisma.totpCredential.updateMany as jest.Mock).mock.calls as Array<
      [Record<string, unknown>]
    >;
    expect(updateCalls[0]?.[0]).toEqual(
      expect.objectContaining({ data: { failedAttempts: 5 } }),
    );
    expect(updateCalls[1]?.[0]).toEqual(
      expect.objectContaining({ data: { lockoutUntil: expectedLockout } }),
    );
    expectLoggerContentFree(["wrong-password"]);
  });

  it("first enrollment succeeds with password only and resets the counters", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(null);
    const passwordHash = await bcrypt.hash("correct-password", 4);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ passwordHash });

    await expect(verifyReauth(USER_ID, "correct-password", undefined, NOW)).resolves.toEqual({
      ok: true,
    });
    expect(prisma.totpCredential.create).toHaveBeenCalledWith({
      data: { userId: USER_ID, failedAttempts: 1, windowStartedAt: NOW },
    });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });
    expectLoggerContentFree(["correct-password"]);
  });

  it("requireEnabled rejects an absent/not-enabled credential as invalid_code", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      baseRow({ enabledAt: null }),
    );
    const passwordHash = await bcrypt.hash("correct-password", 4);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ passwordHash });

    await expect(
      verifyReauth(USER_ID, "correct-password", "123456", NOW, { requireEnabled: true }),
    ).resolves.toEqual({ ok: false, code: "invalid_code" });
    expect(prisma.totpCredential.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
      }),
    );
  });

  it("enrolled re-auth accepts a TOTP code and a recovery code and counts a missing/wrong code as a failure", async () => {
    const secretBase32 = generateTotpSecret().base32;
    const windowStartedAt = new Date(NOW.getTime() - 60_000);
    const row = baseRow({
      enabledAt: NOW,
      secretEncrypted: encrypt(secretBase32),
      failedAttempts: 1,
      windowStartedAt,
    });
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(row);
    const passwordHash = await bcrypt.hash("correct-password", 4);
    (prisma.user.findUnique as jest.Mock).mockResolvedValue({ passwordHash });

    // Missing current code → invalid_code failure (attempt 2 of 5).
    await expect(verifyReauth(USER_ID, "correct-password", undefined, NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });

    // Valid TOTP code → succeed, replay guard advanced, failures reset.
    const code = buildTotp(secretBase32, LABEL).generate({ timestamp: NOW.getTime() });
    (prisma.totpCredential.updateMany as jest.Mock).mockClear();
    await expect(verifyReauth(USER_ID, "correct-password", code, NOW)).resolves.toEqual({
      ok: true,
    });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { lastTotpCounter: expect.any(Number) } }),
    );
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });

    // Unused recovery code → consumed and succeeds.
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockClear();
    await expect(
      verifyReauth(USER_ID, "correct-password", "abcde-fghij", NOW),
    ).resolves.toEqual({ ok: true });
    expect(prisma.totpRecoveryCode.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, codeHash: sha256("ABCDEFGHIJ"), usedAt: null },
      data: { usedAt: NOW },
    });

    // Already-consumed recovery code → invalid_recovery failure.
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValueOnce({ count: 0 });
    await expect(
      verifyReauth(USER_ID, "correct-password", "abcde-fghij", NOW),
    ).resolves.toEqual({ ok: false, code: "invalid_recovery" });
  });
});
