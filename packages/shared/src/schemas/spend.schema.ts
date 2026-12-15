// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

// Phase 269 (SPEND-VIEW-03, D-04/D-07): additive wire contract for the unified
// admin spend view. Amounts are plain numbers in each currency's own unit and
// `null` means N/A, never zero; blocks are never summed across currencies.

export const spendPrincipalTypeSchema = z.enum([
  "widget",
  "connector",
  "user",
  "unattributed",
]);
export type SpendPrincipalType = z.infer<typeof spendPrincipalTypeSchema>;

export const spendPrincipalRowSchema = z.object({
  type: spendPrincipalTypeSchema,
  id: z.string(),
  name: z.string().nullable(),
  runs: z.number().int().nonnegative(),
  tokens: z.number(),
  original: z.number(),
  billed: z.number().nullable(),
});
export type SpendPrincipalRow = z.infer<typeof spendPrincipalRowSchema>;

export const spendCurrencyBlockSchema = z.object({
  currency: z.string().min(1),
  original: z.number(),
  billed: z.number().nullable(),
  principals: z.array(spendPrincipalRowSchema),
});
export type SpendCurrencyBlock = z.infer<typeof spendCurrencyBlockSchema>;

export const spendOrphanBucketsSchema = z.object({
  chatless: z.number().int().nonnegative(),
  danglingChat: z.number().int().nonnegative(),
  softDeletedChat: z.number().int().nonnegative(),
  // The ledger carries no message link, so the server cannot derive this count;
  // optional rather than a fabricated zero (RESEARCH A1 / Open Q1).
  softDeletedMessage: z.number().int().nonnegative().optional(),
});
export type SpendOrphanBuckets = z.infer<typeof spendOrphanBucketsSchema>;

export const spendBucketsSchema = z.object({
  unpriced: z.number().int().nonnegative(),
  nullCurrency: z.number().int().nonnegative(),
  orphans: spendOrphanBucketsSchema,
});
export type SpendBuckets = z.infer<typeof spendBucketsSchema>;

export const spendDefaultOrgSchema = z.object({
  bucket: z.literal("default-org"),
  rows: z.number().int().nonnegative(),
});
export type SpendDefaultOrg = z.infer<typeof spendDefaultOrgSchema>;

export const spendAggregationSchema = z.object({
  currencies: z.array(spendCurrencyBlockSchema),
  buckets: spendBucketsSchema,
  defaultOrg: spendDefaultOrgSchema.nullable(),
});
export type SpendAggregation = z.infer<typeof spendAggregationSchema>;

export const spendResponseSchema = spendAggregationSchema.extend({
  days: z.number().int().min(1).max(365),
});
export type SpendResponse = z.infer<typeof spendResponseSchema>;
