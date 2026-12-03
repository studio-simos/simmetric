// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (CLOUD-02, COSTS-01/02/03) — per-user model-layer contracts.
 *
 * Pricing payloads take PER-1M-TOKEN inputs (the 203 D1/D3 UX contract: the
 * tiny per-token number is unusable as a direct input) and are converted to
 * per-token decimal strings AT THIS BOUNDARY via perMillionToPerToken — the
 * server persists per-token Decimal(18,10) only. Currency: the same ISO-4217
 * subset as the 203 updateModelPricingSchema.
 */

import { z } from "zod";

const currencySchema = z.enum(["USD", "EUR", "GBP", "JPY", "CNY", "INR"]);

/** Admin or the target's sponsor sets the per-user cloud-model surface mode
 * (D-01; quick 7 — the sponsor-scope extension of CLOUD-02). */
export const setCloudModelModeSchema = z
  .object({ mode: z.enum(["all", "custom"]) })
  .strict();
/** @latentByDesign — paired inferred type of setCloudModelModeSchema. */
export type SetCloudModelModeInput = z.infer<typeof setCloudModelModeSchema>;

/** One allowlist row: (providerId, modelName) — CLOUD-02 custom-mode surface. */
export const userModelAccessSchema = z
  .object({
    providerId: z.string().uuid(),
    modelName: z.string().min(1).max(256),
  })
  .strict();
/** @latentByDesign — paired inferred type of userModelAccessSchema. */
export type UserModelAccessInput = z.infer<typeof userModelAccessSchema>;

/** Per-user pricing payload (D-10): per-1M UI inputs, converted at the boundary. */
export const setUserModelPricingSchema = z
  .object({
    inputCostPerMillion: z.number().nonnegative().finite().nullable().optional(),
    outputCostPerMillion: z.number().nonnegative().finite().nullable().optional(),
    currency: currencySchema.optional(),
  })
  .strict();
/** @latentByDesign — paired inferred type of setUserModelPricingSchema. */
export type SetUserModelPricingInput = z.infer<typeof setUserModelPricingSchema>;

/** Copy-config (D-11): whole-config bulk replace, source ≠ target. */
export const copyUserPricingSchema = z
  .object({
    sourceUserId: z.string().uuid(),
    targetUserId: z.string().uuid(),
  })
  .strict()
  .refine((v) => v.sourceUserId !== v.targetUserId, {
    message: "source and target users must differ",
  });
/** @latentByDesign — paired inferred type of copyUserPricingSchema. */
export type CopyUserPricingInput = z.infer<typeof copyUserPricingSchema>;

/** Per-user API key (COSTS-01): providerId uuid + bounded key, strict. */
export const userProviderKeySchema = z
  .object({
    providerId: z.string().uuid(),
    apiKey: z.string().min(8).max(512),
  })
  .strict();
/** @latentByDesign — paired inferred type of userProviderKeySchema. */
export type UserProviderKeyInput = z.infer<typeof userProviderKeySchema>;

/**
 * 203 D1 conversion — per-1M-token UI input → per-token decimal string with
 * the Decimal(18,10) scale. Null/undefined → null (the row's unset arm, which
 * the resolution chain treats as "no per-user row" → provider tier).
 */
export function perMillionToPerToken(perMillion: number | null | undefined): string | null {
  if (perMillion === null || perMillion === undefined) return null;
  return (perMillion / 1_000_000).toFixed(10);
}