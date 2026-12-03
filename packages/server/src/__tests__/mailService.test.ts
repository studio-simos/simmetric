// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-01, Plan 01 Task 1/3 / VALIDATION W0) — mailService
 * battery: lazy nodemailer require, carrier matrix (smtp / log),
 * fail-soft send, per-call SMTP_PASS decrypt with log redaction.
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    user: { findUnique: jest.fn() },
    systemConfig: { findFirst: jest.fn(async () => null) },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

// D-01 contract: nodemailer is lazy-required inside the send path. jest.mock
// registers the stub in jest's module registry so the lazy require resolves
// to it; per-test behavior rides mockNodemailer.createTransport.
const mockNodemailer = { createTransport: jest.fn() };
jest.mock("nodemailer", () => mockNodemailer);

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { deliverResetLink, getMailConfig, sendMail } from "../services/mailService";

const mockedPrisma = prisma as unknown as {
  user: { findUnique: jest.Mock };
  systemConfig: { findFirst: jest.Mock };
};
const mockedLogger = logger as unknown as {
  warn: jest.Mock;
};
const mockedNodemailer = mockNodemailer as unknown as { createTransport: jest.Mock };

// Per-test transport wiring — deliverResetLink lazy-requires nodemailer
// inside the send path (D-01); jest.mock registers the stub in jest's
// module registry, and createTransport is controlled here.
function stubTransport(sendMailFn: jest.Mock): void {
  mockedNodemailer.createTransport.mockImplementation(() => ({ sendMail: sendMailFn }));
}

const USER_ID = "u-11111111-1111-4111-8111-111111111111";

describe("Phase 208 mailService (D-01..D-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) {
      delete process.env[key];
    }
  });

  describe("getMailConfig (D-02)", () => {
    it("returns null when SMTP_HOST or SMTP_FROM is unset (empty = NOT configured)", async () => {
      expect(await getMailConfig()).toBeNull();
    });

    it("resolves DB > ENV > default and parses port/secure", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_PORT = "465";
      process.env.SMTP_SECURE = "true";
      process.env.SMTP_FROM = "no-reply@example.com";
      const config = await getMailConfig();
      expect(config).toEqual(
        expect.objectContaining({ host: "smtp.example.com", port: 465, secure: true, from: "no-reply@example.com" }),
      );
    });

    it("treats a failed SMTP_PASS decrypt as not configured (log carrier stays available, D-02)", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_FROM = "no-reply@example.com";
      process.env.SMTP_PASS = "not-a-valid-ciphertext";
      expect(await getMailConfig()).toBeNull();
      expect(mockedLogger.warn).toHaveBeenCalledWith(expect.stringContaining("SMTP_PASS decrypt failed"));
    });
  });

  describe("carrier matrix (D-03/D-04)", () => {
    it("SMTP configured + send OK → { carrier: 'smtp', delivered: true }", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_SECURE = "false";
      process.env.SMTP_FROM = "no-reply@example.com";
      mockedPrisma.user.findUnique.mockResolvedValue({ email: "user@example.com" });
      const sendMailMock = jest.fn(async () => ({}));
      stubTransport(sendMailMock);

      const result = await deliverResetLink(USER_ID, "https://app.example.com/reset-password?token=x");
      expect(result).toEqual({ carrier: "smtp", delivered: true });
      expect(sendMailMock).toHaveBeenCalledWith(expect.objectContaining({ to: "user@example.com" }));
    });

    it("SMTP configured + send throws → warn + fall through to { carrier: 'log' } (recovery never depends on SMTP)", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_FROM = "no-reply@example.com";
      mockedPrisma.user.findUnique.mockResolvedValue({ email: "user@example.com" });
      stubTransport(
        jest.fn(async () => {
          throw new Error("relay down");
        }),
      );

      const result = await deliverResetLink(USER_ID, "https://base/reset-password?token=x");
      expect(result).toEqual({ carrier: "log", delivered: false });
      expect(mockedLogger.warn).toHaveBeenCalledWith(expect.stringContaining("send failed (relay down)"));
      // D-03: the log carrier still carries the link for the operator.
      const warnText = mockedLogger.warn.mock.calls.map((c) => String(c[0])).join("\n");
      expect(warnText).toContain("reset link for user");
      expect(warnText).toContain("https://base/reset-password?token=x");
    });

    it("SMTP unset → { carrier: 'log' } and the WARN log carries the reset link (operator side-channel, D-03)", async () => {
      mockedPrisma.user.findUnique.mockResolvedValue({ email: "user@example.com" });
      const result = await deliverResetLink(USER_ID, "https://base/reset-password?token=y");
      expect(result).toEqual({ carrier: "log", delivered: false });
      expect(mockedLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining("[mail] SMTP not configured — reset link for user"),
      );
    });

    it("generic sendMail failure never throws (D-04)", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_FROM = "no-reply@example.com";
      stubTransport(
        jest.fn(async () => {
          throw new Error("nope");
        }),
      );
      const result = await sendMail({ to: "a@b.com", subject: "s", text: "t" });
      expect(result).toEqual({ carrier: "smtp", delivered: false });
    });
  });

  describe("secret discipline (D-02)", () => {
    it("SMTP_PASS is decrypted per send and never appears in logs", async () => {
      process.env.SMTP_HOST = "smtp.example.com";
      process.env.SMTP_FROM = "no-reply@example.com";
      process.env.SMTP_USER = "mailer";
      process.env.SMTP_PASS = "plaintext-secret-should-never-log";
      mockedPrisma.user.findUnique.mockResolvedValue({ email: "user@example.com" });
      stubTransport(jest.fn(async () => ({})));

      await deliverResetLink("u-1", "https://base/reset-password?token=z");
      const allWarnText = JSON.stringify(mockedLogger.warn.mock.calls);
      expect(allWarnText).not.toContain("plaintext-secret-should-never-log");
    });
  });
});