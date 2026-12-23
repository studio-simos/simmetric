// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

// ===== Phase 279 (SEC-01..04) — Core TOTP MFA contracts =====

export const mfaVerifyRequestSchema = z.strictObject({
  challengeId: z.string().trim().min(1).max(128),
  code: z.string().trim().min(1).max(64),
});

export const mfaEnrollStartRequestSchema = z.strictObject({
  password: z.string().min(1).max(256),
  code: z.string().trim().min(1).max(64).optional(),
  enrollmentToken: z.string().min(1).optional(),
});

export const mfaEnrollConfirmRequestSchema = z.strictObject({
  code: z.string().trim().min(1).max(64),
  enrollmentToken: z.string().min(1).optional(),
});

export const mfaDisableRequestSchema = z.strictObject({
  password: z.string().min(1).max(256),
  code: z.string().trim().min(1).max(64),
});

export const mfaRegenerateRecoveryCodesRequestSchema = z.strictObject({
  password: z.string().min(1).max(256),
  code: z.string().trim().min(1).max(64),
});

export const mfaPolicyRequirementSchema = z.enum(["optional", "instance", "roles"]);

export const mfaPolicySchema = z
  .strictObject({
    requirement: mfaPolicyRequirementSchema,
    roleIds: z.array(z.string().uuid()),
  })
  .transform((policy) => ({
    ...policy,
    roleIds: Array.from(new Set(policy.roleIds)).sort(),
  }));

export type MfaVerifyRequestInput = z.infer<typeof mfaVerifyRequestSchema>;
export type MfaEnrollStartRequestInput = z.infer<typeof mfaEnrollStartRequestSchema>;
export type MfaEnrollConfirmRequestInput = z.infer<typeof mfaEnrollConfirmRequestSchema>;
export type MfaDisableRequestInput = z.infer<typeof mfaDisableRequestSchema>;
export type MfaRegenerateRecoveryCodesRequestInput = z.infer<
  typeof mfaRegenerateRecoveryCodesRequestSchema
>;
export type MfaPolicy = z.infer<typeof mfaPolicySchema>;
export type MfaPolicyRequirement = z.infer<typeof mfaPolicyRequirementSchema>;
