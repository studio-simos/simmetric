// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 279 (SEC-02, D-05/D-08/D-09/D-12/D-13/D-14) — mfaChallengeService unit battery.
 *
 * Covers hashed 32-byte challenge ids, 5-minute TTL, lockout-before-code with
 * shared counters (enroll/start re-auth shares the same rows), atomic
 * consumedAt single-use, conditional replay guard and concurrent submits,
 * normalization + single-use of recovery codes and best-effort cleanup.
 */

import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { encrypt } from "../services/encryptionService";
import { sha256 } from "../services/resetTokenService";
import {
  LOCKOUT_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_MS,
  buildTotp,
  generateTotpSecret,
  checkLockoutBeforeCode,
  claimAttempt,
  resetFailures,
  verifyReauth,
} from "../services/mfaService";
import {
  CHALLENGE_TTL_MS,
  LOCKOUT_MAX_ATTEMPTS as CHALLENGE_MAX_ATTEMPTS,
  LOCKOUT_WINDOW_MS as CHALLENGE_LOCKOUT_WINDOW_MS,
  checkLockoutBeforeCode as challengeCheckLockoutBeforeCode,
  claimAttempt as challengeClaimAttempt,
  resetFailures as challengeResetFailures,
  createChallenge,
  verifyChallenge,
  cleanupExpiredChallenges,
} from "../services/mfaChallengeService";

const USER_ID = "user-challenge-1";
const LABEL = "alice";
const NOW = new Date("2026-12-23T12:00:00.000Z");
const ENABLED_AT = new Date("2026-12-20T08:00:00.000Z");

function credentialRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "cred-1",
    userId: USER_ID,
    secretEncrypted: null,
    pendingSecretEncrypted: null,
    setupExpiresAt: null,
    enabledAt: ENABLED_AT,
    lastTotpCounter: null,
    failedAttempts: 0,
    windowStartedAt: null,
    lockoutUntil: null,
    createdAt: ENABLED_AT,
    updatedAt: ENABLED_AT,
    ...overrides,
  };
}

function challengeRow(challengeId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: "challenge-1",
    userId: USER_ID,
    idHash: sha256(challengeId),
    expiresAt: new Date(NOW.getTime() + 60_000),
    attempts: 0,
    consumedAt: null,
    createdAt: NOW,
    ...overrides,
  };
}

function validCode(secretBase32: string, timestampMs: number): string {
  return buildTotp(secretBase32, LABEL).generate({ timestamp: timestampMs });
}

function invalidCodeFor(secretBase32: string, nowMs: number): string {
  const totp = buildTotp(secretBase32, LABEL);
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

function newSecret() {
  const secret = generateTotpSecret();
  return { secretBase32: secret.base32, secretEncrypted: encrypt(secret.base32) };
}

beforeEach(() => {
  jest.clearAllMocks();
  (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.totpCredential.create as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.update as jest.Mock).mockResolvedValue({});
  (prisma.totpCredential.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(null);
  (prisma.totpChallenge.create as jest.Mock).mockResolvedValue({});
  (prisma.totpChallenge.updateMany as jest.Mock).mockResolvedValue({ count: 1 });
  (prisma.totpChallenge.deleteMany as jest.Mock).mockResolvedValue({ count: 0 });
  (prisma.user.findUnique as jest.Mock).mockResolvedValue({ username: LABEL });
});

describe("mfaChallengeService — re-exported lockout primitives", () => {
  it("re-exports the shared mfaService lockout primitives unchanged", () => {
    expect(CHALLENGE_MAX_ATTEMPTS).toBe(LOCKOUT_MAX_ATTEMPTS);
    expect(CHALLENGE_LOCKOUT_WINDOW_MS).toBe(LOCKOUT_WINDOW_MS);
    expect(CHALLENGE_TTL_MS).toBe(5 * 60 * 1000);
    expect(challengeCheckLockoutBeforeCode).toBe(checkLockoutBeforeCode);
    expect(challengeClaimAttempt).toBe(claimAttempt);
    expect(challengeResetFailures).toBe(resetFailures);
  });
});

describe("createChallenge (D-08/D-13)", () => {
  it("mints a 32-byte hex id, stores only its sha256 hash and a 5-minute TTL", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(credentialRow());

    const result = await createChallenge(USER_ID, NOW);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.challengeId).toMatch(/^[0-9a-f]{64}$/);
    const expectedExpiry = new Date(NOW.getTime() + CHALLENGE_TTL_MS);
    expect(result.expiresAt).toBe(expectedExpiry.toISOString());

    expect(prisma.totpChallenge.create).toHaveBeenCalledWith({
      data: {
        userId: USER_ID,
        idHash: sha256(result.challengeId),
        expiresAt: expectedExpiry,
      },
    });
    const createArgs = (prisma.totpChallenge.create as jest.Mock).mock.calls[0][0] as {
      data: { idHash: string };
    };
    expect(createArgs.data.idHash).not.toBe(result.challengeId);
    expect(prisma.totpChallenge.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lte: NOW } },
    });
  });

  it("returns invalid_code when the credential is missing or enabledAt is null", async () => {
    await expect(createChallenge(USER_ID, NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });

    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: null }),
    );
    await expect(createChallenge(USER_ID, NOW)).resolves.toEqual({
      ok: false,
      code: "invalid_code",
    });
    expect(prisma.totpChallenge.create).not.toHaveBeenCalled();
  });

  it("returns mfa_locked with retryAfterSeconds and creates no row when locked", async () => {
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        failedAttempts: 5,
        windowStartedAt: new Date(NOW.getTime() - 60_000),
        lockoutUntil: new Date(NOW.getTime() + 120_000),
      }),
    );

    const result = await createChallenge(USER_ID, NOW);

    expect(result).toEqual({ ok: false, code: "mfa_locked", retryAfterSeconds: 120 });
    expect(prisma.totpChallenge.create).not.toHaveBeenCalled();
    expect(prisma.totpCredential.updateMany).not.toHaveBeenCalled();
  });
});

describe("verifyChallenge — challenge lifecycle (D-08/D-09)", () => {
  it("returns invalid_challenge for an unknown id", async () => {
    await expect(
      verifyChallenge({ challengeId: "deadbeef", code: "123456" }, NOW),
    ).resolves.toEqual({ ok: false, code: "invalid_challenge" });
    expect(prisma.totpChallenge.findUnique).toHaveBeenCalledWith({
      where: { idHash: sha256("deadbeef") },
    });
  });

  it("returns challenge_used for a consumed challenge", async () => {
    const challengeId = "a".repeat(64);
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId, { consumedAt: new Date(NOW.getTime() - 1_000) }),
    );

    await expect(
      verifyChallenge({ challengeId, code: "123456" }, NOW),
    ).resolves.toEqual({ ok: false, code: "challenge_used" });
  });

  it("returns challenge_expired at the 5-minute boundary", async () => {
    const challengeId = "b".repeat(64);
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId, { expiresAt: NOW }),
    );

    await expect(
      verifyChallenge({ challengeId, code: "123456" }, NOW),
    ).resolves.toEqual({ ok: false, code: "challenge_expired" });
  });

  it("returns invalid_code when the credential is missing or not enabled", async () => {
    const challengeId = "c".repeat(64);
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ enabledAt: null }),
    );

    await expect(
      verifyChallenge({ challengeId, code: "123456" }, NOW),
    ).resolves.toEqual({ ok: false, code: "invalid_code" });
  });

  it("returns { ok: true, userId }, resets failures and consumes the challenge atomically", async () => {
    const challengeId = "d".repeat(64);
    const { secretBase32, secretEncrypted } = newSecret();
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        secretEncrypted,
        failedAttempts: 2,
        windowStartedAt: new Date(NOW.getTime() - 60_000),
      }),
    );

    const code = validCode(secretBase32, NOW.getTime());
    const result = await verifyChallenge({ challengeId, code }, NOW);

    expect(result).toEqual({ ok: true, userId: USER_ID });
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { failedAttempts: 0, windowStartedAt: null, lockoutUntil: null },
    });
    expect(prisma.totpChallenge.updateMany).toHaveBeenCalledWith({
      where: { idHash: sha256(challengeId), consumedAt: null },
      data: { consumedAt: NOW },
    });
  });

  it("returns challenge_used when the atomic consume updateMany reports count 0", async () => {
    const challengeId = "e".repeat(64);
    const { secretBase32, secretEncrypted } = newSecret();
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ secretEncrypted }),
    );
    (prisma.totpChallenge.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

    const result = await verifyChallenge(
      { challengeId, code: validCode(secretBase32, NOW.getTime()) },
      NOW,
    );

    expect(result).toEqual({ ok: false, code: "challenge_used" });
  });
});

describe("verifyChallenge — lockout before code parsing (D-13)", () => {
  it("a locked account with a malformed code returns mfa_locked without parsing it", async () => {
    const challengeId = "f".repeat(64);
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        failedAttempts: 5,
        windowStartedAt: new Date(NOW.getTime() - 60_000),
        lockoutUntil: new Date(NOW.getTime() + 90_000),
      }),
    );

    const result = await verifyChallenge(
      { challengeId, code: "not-a-valid-code!!!" },
      NOW,
    );

    expect(result).toEqual({ ok: false, code: "mfa_locked", retryAfterSeconds: 90 });
    expect(prisma.totpRecoveryCode.updateMany).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalled();
    expect(prisma.totpCredential.updateMany).not.toHaveBeenCalled();
  });

  it("attempts 1-4 return invalid_code/invalid_recovery and the 5th returns mfa_locked with retryAfterSeconds", async () => {
    const challengeId = "1".repeat(64);
    const { secretBase32, secretEncrypted } = newSecret();
    const windowStartedAt = new Date(NOW.getTime() - 60_000);
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 0 });

    const wrongTotp = invalidCodeFor(secretBase32, NOW.getTime());
    const wrongRecovery = "abcde-fghij";

    // Attempts 1-4: 1-2 TOTP-shaped → invalid_code, 3-4 recovery-shaped → invalid_recovery.
    for (let attemptNumber = 1; attemptNumber <= 4; attemptNumber++) {
      (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
        credentialRow({
          secretEncrypted,
          failedAttempts: attemptNumber - 1,
          windowStartedAt: attemptNumber === 1 ? null : windowStartedAt,
        }),
      );
      const code = attemptNumber <= 2 ? wrongTotp : wrongRecovery;
      const result = await verifyChallenge({ challengeId, code }, NOW);
      expect(result).toEqual({
        ok: false,
        code: attemptNumber <= 2 ? "invalid_code" : "invalid_recovery",
      });
    }

    // Attempt 5: claim reaches attemptNumber 5 → persist lockout and return mfa_locked.
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        secretEncrypted,
        failedAttempts: 4,
        windowStartedAt,
      }),
    );
    (prisma.totpCredential.updateMany as jest.Mock).mockClear();
    const fifth = await verifyChallenge({ challengeId, code: wrongRecovery }, NOW);
    expect(fifth).toEqual({
      ok: false,
      code: "mfa_locked",
      retryAfterSeconds: 840,
    });
    const expectedLockout = new Date(windowStartedAt.getTime() + LOCKOUT_WINDOW_MS);
    expect(prisma.totpCredential.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID },
      data: { lockoutUntil: expectedLockout },
    });
  });

  it("a 6th attempt after lockout returns mfa_locked before any code parsing", async () => {
    const challengeId = "2".repeat(64);
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({
        failedAttempts: 5,
        windowStartedAt: new Date(NOW.getTime() - 60_000),
        lockoutUntil: new Date(NOW.getTime() + 500_000),
      }),
    );

    const result = await verifyChallenge({ challengeId, code: "wrong" }, NOW);

    expect(result).toEqual({ ok: false, code: "mfa_locked", retryAfterSeconds: 500 });
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.updateMany).not.toHaveBeenCalled();
  });

  it("a lockout recorded by enroll/start re-auth blocks verifyChallenge (shared counters)", async () => {
    const challengeId = "3".repeat(64);
    const windowStartedAt = new Date(NOW.getTime() - 60_000);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ failedAttempts: 4, windowStartedAt }),
    );

    // enroll/start re-auth path (shared counters in mfaService).
    const reauth = await verifyReauth(USER_ID, "wrong-password", undefined, NOW);
    expect(reauth).toEqual({ ok: false, code: "mfa_locked", retryAfterSeconds: 840 });
    const lockoutWrite = (prisma.totpCredential.updateMany as jest.Mock).mock.calls.find(
      (call: Array<{ data?: Record<string, unknown> }>) =>
        call[0]?.data?.lockoutUntil instanceof Date,
    );
    const lockoutUntil = lockoutWrite?.[0]?.data?.lockoutUntil as Date;
    expect(lockoutUntil).toEqual(new Date(windowStartedAt.getTime() + LOCKOUT_WINDOW_MS));

    // The login challenge now sees the persisted lockout (same credential row/counters).
    jest.clearAllMocks();
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ failedAttempts: 5, windowStartedAt, lockoutUntil }),
    );
    (prisma.totpCredential.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    const result = await verifyChallenge({ challengeId, code: "!!!" }, NOW);
    expect(result).toEqual({ ok: false, code: "mfa_locked", retryAfterSeconds: 840 });
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalled();
    expect(prisma.totpRecoveryCode.updateMany).not.toHaveBeenCalled();
  });
});

describe("verifyChallenge — replay guard and recovery codes (D-12/D-14)", () => {
  it("rejects a code when the conditional replay updateMany reports count 0", async () => {
    const challengeId = "4".repeat(64);
    const { secretBase32, secretEncrypted } = newSecret();
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ secretEncrypted, lastTotpCounter: 999_999_999 }),
    );
    (prisma.totpCredential.updateMany as jest.Mock).mockImplementation(
      async (args: { data?: Record<string, unknown> }) => {
        if (args?.data && "lastTotpCounter" in args.data) return { count: 0 };
        return { count: 1 };
      },
    );

    const result = await verifyChallenge(
      { challengeId, code: validCode(secretBase32, NOW.getTime()) },
      NOW,
    );

    expect(result).toEqual({ ok: false, code: "invalid_code" });
    const replayCall = (prisma.totpCredential.updateMany as jest.Mock).mock.calls.find(
      (call: Array<{ data?: Record<string, unknown> }>) =>
        call[0]?.data && "lastTotpCounter" in call[0].data,
    );
    expect(replayCall?.[0]).toEqual({
      where: {
        userId: USER_ID,
        OR: [{ lastTotpCounter: null }, { lastTotpCounter: { lt: expect.any(Number) } }],
      },
      data: { lastTotpCounter: expect.any(Number) },
    });
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { consumedAt: NOW } }),
    );
  });

  it("concurrent Promise.all of the same code yields exactly one success", async () => {
    const challengeId = "5".repeat(64);
    const { secretBase32, secretEncrypted } = newSecret();
    const state: { counter: number | null } = { counter: null };
    (prisma.totpChallenge.findUnique as jest.Mock).mockResolvedValue(
      challengeRow(challengeId),
    );
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ secretEncrypted, lastTotpCounter: null }),
    );
    (prisma.totpCredential.updateMany as jest.Mock).mockImplementation(
      async (args: { data?: Record<string, unknown> }) => {
        if (args?.data && typeof args.data.lastTotpCounter === "number") {
          const next = args.data.lastTotpCounter;
          if (state.counter === null || state.counter < next) {
            state.counter = next;
            return { count: 1 };
          }
          return { count: 0 };
        }
        return { count: 1 };
      },
    );

    const code = validCode(secretBase32, NOW.getTime());
    const results = await Promise.all([
      verifyChallenge({ challengeId, code }, NOW),
      verifyChallenge({ challengeId, code }, NOW),
    ]);

    const successes = results.filter((r) => r.ok);
    const failures = results.filter((r) => !r.ok);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toEqual({ ok: false, code: "invalid_code" });
  });

  it("normalizes recovery codes and enforces single-use via the usedAt conditional update", async () => {
    const challengeId1 = "6".repeat(64);
    const challengeId2 = "7".repeat(64);
    const { secretEncrypted } = newSecret();
    (prisma.totpChallenge.findUnique as jest.Mock)
      .mockResolvedValueOnce(challengeRow(challengeId1))
      .mockResolvedValueOnce(challengeRow(challengeId2));
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(
      credentialRow({ secretEncrypted }),
    );
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 1 });

    const first = await verifyChallenge({ challengeId: challengeId1, code: "abcde-fghij" }, NOW);
    expect(first).toEqual({ ok: true, userId: USER_ID });
    expect(prisma.totpRecoveryCode.updateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, codeHash: sha256("ABCDEFGHIJ"), usedAt: null },
      data: { usedAt: NOW },
    });

    // Reuse of the same code: the conditional usedAt update reports count 0.
    (prisma.totpChallenge.updateMany as jest.Mock).mockClear();
    (prisma.totpRecoveryCode.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    const second = await verifyChallenge({ challengeId: challengeId2, code: "ABCDE-FGHIJ" }, NOW);
    expect(second).toEqual({ ok: false, code: "invalid_recovery" });
    expect(prisma.totpChallenge.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { consumedAt: NOW } }),
    );
  });
});

describe("cleanupExpiredChallenges (best-effort)", () => {
  it("deletes expired rows with expiresAt lte now", async () => {
    await expect(cleanupExpiredChallenges(NOW)).resolves.toBeUndefined();
    expect(prisma.totpChallenge.deleteMany).toHaveBeenCalledWith({
      where: { expiresAt: { lte: NOW } },
    });
  });

  it("swallows a cleanup rejection with a content-free warn", async () => {
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => logger as never);
    (prisma.totpChallenge.deleteMany as jest.Mock).mockRejectedValueOnce(
      new Error("db down"),
    );

    await expect(cleanupExpiredChallenges(NOW)).resolves.toBeUndefined();

    expect(warnSpy).toHaveBeenCalledWith(
      "[mfa] expired challenge cleanup failed",
      expect.objectContaining({ error: "db down" }),
    );
    const serialized = JSON.stringify(warnSpy.mock.calls);
    expect(serialized).not.toContain("challengeId");
    expect(serialized).not.toContain("code");
    warnSpy.mockRestore();
  });

  it("createChallenge still succeeds when the fire-and-forget cleanup rejects", async () => {
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation(() => logger as never);
    (prisma.totpCredential.findUnique as jest.Mock).mockResolvedValue(credentialRow());
    (prisma.totpChallenge.deleteMany as jest.Mock).mockRejectedValueOnce(
      new Error("db down"),
    );

    const result = await createChallenge(USER_ID, NOW);
    await Promise.resolve();

    expect(result.ok).toBe(true);
    expect(prisma.totpChallenge.create).toHaveBeenCalledTimes(1);
    expect(warnSpy).toHaveBeenCalledWith(
      "[mfa] expired challenge cleanup failed",
      expect.any(Object),
    );
    warnSpy.mockRestore();
  });
});
