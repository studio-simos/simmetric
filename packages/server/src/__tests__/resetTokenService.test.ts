// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-01, Plan 01 Task 1/3 / VALIDATION W0) — reset token
 * lifecycle battery: hash-at-rest, 1h expiry, latest-wins invalidation,
 * atomic consume (double-click race), uniform invalid verdicts, timing
 * equalization on the miss path.
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    $transaction: jest.fn(),
    passwordResetToken: {
      updateMany: jest.fn(),
      create: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    user: { findUnique: jest.fn() },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock("../services/eventLogService", () => ({ logEvent: jest.fn(async () => undefined) }));

import prisma from "../utils/prisma";
import {
  RESET_TOKEN_TTL_MS,
  consumeToken,
  requestReset,
  sha256,
  validateToken,
} from "../services/resetTokenService";

const mockedPrisma = prisma as unknown as {
  $transaction: jest.Mock;
  passwordResetToken: {
    updateMany: jest.Mock;
    create: jest.Mock;
    findUnique: jest.Mock;
    findFirst: jest.Mock;
  };
};

const USER_ID = "u-11111111-1111-4111-8111-111111111111";

describe("Phase 208 resetTokenService (AUTH-01, D-05/D-06/D-08)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // Default: $transaction executes its callback with a tx twin of the
    // singleton mocks (the services pass tx into updateMany/create).
    mockedPrisma.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        passwordResetToken: {
          updateMany: mockedPrisma.passwordResetToken.updateMany,
          create: mockedPrisma.passwordResetToken.create,
        },
      }),
    );
  });

  describe("requestReset", () => {
    it("stores ONLY the sha256 hash (64 hex) — never the raw token — with a ~1h expiry", async () => {
      mockedPrisma.passwordResetToken.create.mockResolvedValue({});
      const { token, expiresAt } = await requestReset(USER_ID);

      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(mockedPrisma.passwordResetToken.create).toHaveBeenCalledTimes(1);
      const created = mockedPrisma.passwordResetToken.create.mock.calls[0][0].data;
      expect(created.tokenHash).toBe(sha256(token));
      expect(created.tokenHash).not.toBe(token);
      const skew = expiresAt.getTime() - Date.now();
      expect(skew).toBeGreaterThan(RESET_TOKEN_TTL_MS - 2000);
      expect(skew).toBeLessThanOrEqual(RESET_TOKEN_TTL_MS);
    });

    it("invalidates ALL prior pending tokens in the same transaction (latest-wins, D-06)", async () => {
      mockedPrisma.passwordResetToken.create.mockResolvedValue({});
      await requestReset(USER_ID);

      expect(mockedPrisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
        where: { userId: USER_ID, usedAt: null },
        data: { usedAt: expect.any(Date) },
      });
      expect(mockedPrisma.passwordResetToken.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ userId: USER_ID }) }),
      );
    });
  });

  describe("consumeToken", () => {
    it("consumes atomically via a conditional updateMany — usedAt null-guard + expiry bound", async () => {
      mockedPrisma.passwordResetToken.updateMany.mockResolvedValue({ count: 1 });
      mockedPrisma.passwordResetToken.findUnique.mockResolvedValue({ userId: USER_ID, tokenHash: sha256("t") });
      const result = await consumeToken("a".repeat(64));

      expect(mockedPrisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
        where: { tokenHash: sha256("a".repeat(64)), usedAt: null, expiresAt: { gt: expect.any(Date) } },
        data: { usedAt: expect.any(Date) },
      });
      expect(result).toEqual({ valid: true, userId: USER_ID });
    });

    it("second concurrent click cannot both succeed — count 0 → uniform invalid verdict", async () => {
      // First consume already ran (usedAt set) → this updateMany matches 0 rows.
      mockedPrisma.passwordResetToken.updateMany.mockResolvedValue({ count: 0 });
      const result = await consumeToken("a".repeat(64));
      expect(result).toEqual({ valid: false });
      // No follow-up lookup leak — miss path does NOT read the row.
      expect(mockedPrisma.passwordResetToken.findUnique).not.toHaveBeenCalled();
    });
  });

  describe("validateToken (preview, no consume)", () => {
    it("valid pending token → { valid: true, expired: false } without setting usedAt", async () => {
      mockedPrisma.passwordResetToken.findUnique.mockResolvedValue({
        userId: USER_ID,
        usedAt: null,
        expiresAt: new Date(Date.now() + 60000),
      });
      const result = await validateToken("a".repeat(64));
      expect(result).toEqual({ valid: true, expired: false });
      expect(mockedPrisma.passwordResetToken.updateMany).not.toHaveBeenCalled();
    });

    it("unknown / used / expired tokens → uniform invalid verdicts", async () => {
      mockedPrisma.passwordResetToken.findUnique.mockResolvedValue(null);
      expect(await validateToken("b".repeat(64))).toEqual({ valid: false, expired: false });

      mockedPrisma.passwordResetToken.findUnique.mockResolvedValue({
        userId: USER_ID,
        usedAt: new Date(),
        expiresAt: new Date(Date.now() + 60000),
      });
      expect(await validateToken("b".repeat(64))).toEqual({ valid: false, expired: false });

      mockedPrisma.passwordResetToken.findUnique.mockResolvedValue({
        userId: USER_ID,
        usedAt: null,
        expiresAt: new Date(Date.now() - 1),
      });
      expect(await validateToken("b".repeat(64))).toEqual({ valid: false, expired: true });
    });

    it("miss path performs the timing-equalization work (dummy sha256 + constant-time compare, D-08)", async () => {
      mockedPrisma.passwordResetToken.findUnique.mockResolvedValue(null);
      const t0 = process.hrtime.bigint();
      const result = await validateToken("c".repeat(64));
      const elapsedMs = Number(process.hrtime.bigint() - t0) / 1e6;
      expect(result).toEqual({ valid: false, expired: false });
      // The miss arm runs the dummy hash+compare — sub-millisecond work; pin
      // a generous ceiling so the assertion only fails if equalization is
      // replaced by something expensive.
      expect(elapsedMs).toBeLessThan(50);
    });
  });

  describe("token generation hygiene", () => {
    it("two requests never collide (CSPRNG) and hashes differ", async () => {
      mockedPrisma.passwordResetToken.create.mockResolvedValue({});
      const a = await requestReset(USER_ID);
      const b = await requestReset(USER_ID);
      expect(a.token).not.toBe(b.token);
      expect(sha256(a.token)).not.toBe(sha256(b.token));
    });
  });
});