// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-01/02, Plan 01 Task 2 / VALIDATION W0) — shared
 * auth-lifecycle schema battery: SMTP CONFIG_DEFAULTS keys + zod bounds.
 */

import { CONFIG_DEFAULTS } from "../constants/permissions";
import {
  forgotPasswordSchema,
  mailTestSchema,
  resetPasswordSchema,
  updateMailConfigSchema,
} from "../schemas/authLifecycle.schema";
import { configKeySchema } from "../schemas/config.schema";

describe("Phase 208 auth lifecycle contracts (D-02, Plan 01 Task 2)", () => {
  describe("SMTP CONFIG_DEFAULTS keys", () => {
    it("exports SMTP_* keys with empty-string defaults (= NOT configured)", () => {
      expect(CONFIG_DEFAULTS.SMTP_HOST).toBe("");
      expect(CONFIG_DEFAULTS.SMTP_PORT).toBe("");
      expect(CONFIG_DEFAULTS.SMTP_SECURE).toBe("");
      expect(CONFIG_DEFAULTS.SMTP_USER).toBe("");
      expect(CONFIG_DEFAULTS.SMTP_PASS).toBe("");
      expect(CONFIG_DEFAULTS.SMTP_FROM).toBe("");
    });

    it("SMTP_* keys are valid ConfigKeys (getSetting resolvable)", () => {
      for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASS", "SMTP_FROM"]) {
        expect(configKeySchema.safeParse(key).success).toBe(true);
      }
    });
  });

  describe("forgotPasswordSchema", () => {
    it("accepts a username or email identifier and strips unknown fields", () => {
      const parsed = forgotPasswordSchema.safeParse({ identifier: " jdoe ", extra: 1 });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.identifier).toBe("jdoe");
      }
    });

    it("rejects empty and oversized identifiers", () => {
      expect(forgotPasswordSchema.safeParse({ identifier: "" }).success).toBe(false);
      expect(forgotPasswordSchema.safeParse({ identifier: "x".repeat(201) }).success).toBe(false);
    });
  });

  describe("resetPasswordSchema", () => {
    const base = { token: "a".repeat(64), password: "longenough1", confirmPassword: "longenough1" };

    it("accepts token + password + matching confirm", () => {
      const parsed = resetPasswordSchema.safeParse({ ...base, confirmPassword: base.password });
      expect(parsed.success).toBe(true);
    });

    it("rejects when password !== confirmPassword (field pinned to confirmPassword)", () => {
      const parsed = resetPasswordSchema.safeParse({ token: base.token, password: "longenough1", confirmPassword: "different1" });
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.flatten().fieldErrors.confirmPassword).toContain("Passwords do not match");
      }
    });

    it("rejects short passwords and short tokens (registerSchema policy parity, D-09)", () => {
      expect(resetPasswordSchema.safeParse({ ...base, password: "short" }).success).toBe(false);
      expect(resetPasswordSchema.safeParse({ token: "tiny", password: "longenough1", confirmPassword: "longenough1" }).success).toBe(false);
    });
  });

  describe("updateMailConfigSchema", () => {
    it("accepts valid partial writes and rejects out-of-range ports", () => {
      expect(
        updateMailConfigSchema.safeParse({ SMTP_HOST: "smtp.example.com", SMTP_PORT: "587", SMTP_SECURE: "false" })
          .success,
      ).toBe(true);
      expect(updateMailConfigSchema.safeParse({ SMTP_PORT: "0" }).success).toBe(false);
      expect(updateMailConfigSchema.safeParse({ SMTP_PORT: "99999" }).success).toBe(false);
      expect(updateMailConfigSchema.safeParse({ SMTP_PORT: "abc" }).success).toBe(false);
    });

    it("accepts the write-only SMTP_PASS field (storage tier encrypts at the write seam)", () => {
      expect(updateMailConfigSchema.safeParse({ SMTP_PASS: "supersecret" }).success).toBe(true);
    });
  });

  describe("mailTestSchema", () => {
    it("requires a valid recipient email", () => {
      expect(mailTestSchema.safeParse({ to: "ops@example.com" }).success).toBe(true);
      expect(mailTestSchema.safeParse({ to: "not-an-email" }).success).toBe(false);
    });
  });
});