// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 208 (AUTH-01/AUTH-02, CLOUD-05) — auth lifecycle contracts.
 * Shared source of truth for the forgot/reset endpoints, the admin mail
 * config, and the test-email action (routes safeParse; frontend reuses the
 * inferred types — NO per-package re-declaration).
 */

import { z } from "zod";

// D-08: the request body is an opaque identifier — username OR email. The
// response is uniform either way (D-08), so the schema only bounds input.
export const forgotPasswordSchema = z.object({
  identifier: z.string().min(1, "Identifier is required").max(200).trim(),
});
type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

// D-06/D-09: consume-on-read token + new password (parity with the
// registerSchema policy — min 8, max 128). confirm must equal password.
export const resetPasswordSchema = z
  .object({
    token: z.string().min(32, "Invalid reset token").max(256),
    password: z.string().min(8, "Password must be at least 8 characters").max(128),
    confirmPassword: z.string().min(8, "Password confirmation is required").max(128),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: "Passwords do not match",
    path: ["confirmPassword"],
  });
type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

// D-02: admin SMTP config write (Settings → Security panel). All fields
// optional (partial saves are normal per the settings PUT { updated,
// rejected } contract). SMTP_PASS is write-only — decrypted per call at
// send time, never echoed in GET payloads (repo secret doctrine).
export const updateMailConfigSchema = z.object({
  SMTP_HOST: z.string().max(255).optional(),
  SMTP_PORT: z
    .string()
    .refine((v) => v === "" || (/^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 65535), {
      message: "SMTP port must be an integer between 1 and 65535",
    })
    .optional(),
  SMTP_SECURE: z.enum(["true", "false"]).optional(),
  SMTP_USER: z.string().max(255).optional(),
  SMTP_PASS: z.string().max(512).optional(),
  SMTP_FROM: z.string().max(255).optional(),
});
type UpdateMailConfigInput = z.infer<typeof updateMailConfigSchema>;

// D-16: admin test-email action. Requires a reachable host + from address.
export const mailTestSchema = z.object({
  to: z.string().email("Recipient must be a valid email address"),
});
type MailTestInput = z.infer<typeof mailTestSchema>;

// AUTH-02/D-13: policy toggles (admin-settable, DB-overridable tiers).
const authPolicyValueSchema = z.enum(["true", "false"]);