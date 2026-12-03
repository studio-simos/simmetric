// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

// ===== Phase 207 — Quota engine contracts (CLOUD-03/04/06) =====
// Shared source of truth — routes safeParse these; the frontend reuses the
// inferred types. NO re-declaration in consuming packages (repo convention).

/** Quota kinds riding the reset ledger. Only "tokens" and "cost" reset
 * (storage is a cap, not a rolling allowance — D-12); kind "cost" is the
 * Phase 216 addition (additive string members, 207 D-02 mechanism). */
export const quotaKindSchema = z.enum(["tokens", "storage", "cost"]);
type QuotaKindInput = z.infer<typeof quotaKindSchema>;

/**
 * The structured quota breach family (D-04): { error, quota: "<kind>" }.
 *
 * ONE closed set of "what ran out". It is NOT `quotaKindSchema`: that one is
 * the metered kinds a preset/tier can bind (tokens/storage/cost — what gets
 * *measured*), whereas this family is what a caller has to react to, which
 * also includes ownership ceilings ("users" from the 206 ceiling, "widgets"
 * from the per-owner widget ceiling). Keep them separate on purpose.
 *
 * Advisory fields (limit/used/resetAt/…) are allowed for UX but are NOT the
 * contract — error + quota always ride the payload. Every kind in the set is
 * emitted by a real producer; `quotaBreach()` is the only blessed constructor,
 * so an unknown kind fails compilation instead of drifting.
 */
export const QUOTA_BREACH_KINDS = ["tokens", "storage", "cost", "users", "widgets"] as const;
export type QuotaBreachKind = (typeof QUOTA_BREACH_KINDS)[number];
export const quotaBreachKindSchema = z.enum(QUOTA_BREACH_KINDS);

export const quotaBreachPayloadSchema = z.object({
  error: z.string().min(1),
  quota: quotaBreachKindSchema,
  // Advisory numerics are nullish, not merely optional: the producers emit an
  // explicit `null` for an unset limit (unlimited), and a schema that rejects
  // what the wire carries is the same lie this family is being fixed for.
  limit: z.number().int().nonnegative().nullish(),
  used: z.number().int().nonnegative().nullish(),
  // Token breaches key their advisory on token counts (costQuotaService), the
  // same way cost breaches key theirs on cents. Both ride the same payload —
  // this schema describes the family's wire shape, so every advisory a real
  // producer emits is declared here; the cost subtype only narrows the kind.
  limitTokens: z.number().int().nonnegative().nullish(),
  usedTokens: z.number().int().nonnegative().nullish(),
  limitCents: z.number().int().nonnegative().nullish(),
  usedCents: z.number().int().nonnegative().nullish(),
  windowStart: z.string().datetime().optional(),
  resetAt: z.string().datetime().optional(),
});
export type QuotaBreachPayload = z.infer<typeof quotaBreachPayloadSchema>;

/** The advisory fields a caller may attach; the contract is error + quota. */
export type QuotaBreachAdvisory = Partial<
  Pick<
    QuotaBreachPayload,
    "limit" | "used" | "limitTokens" | "usedTokens" | "limitCents" | "usedCents" | "windowStart" | "resetAt"
  >
>;

/** The one blessed constructor for the family. Every producer goes through it,
 * so adding a kind is one edit here and a compile error at any site that used
 * a string the set does not carry. */
export function quotaBreach(
  kind: QuotaBreachKind,
  error: string,
  advisory: QuotaBreachAdvisory = {},
): QuotaBreachPayload {
  return { error, quota: kind, ...advisory };
}

/** Runtime recognition at a seam that receives unknown JSON (SSE frames). */
export function isQuotaBreachPayload(value: unknown): value is QuotaBreachPayload {
  return quotaBreachPayloadSchema.safeParse(value).success;
}

/** Phase 216 (D-11): the cost-breach advisory fields are keyed in CENTS
 * (integer — the € display divides by 100 at the UI edge, COST-01 no-float
 * doctrine). error + quota remain the contract the handlers key on. */
export const quotaCostBreachPayloadSchema = quotaBreachPayloadSchema.extend({
  // A cost breach is a cost breach: narrowing the inherited kind set keeps the
  // subtype honest now that the base family also carries ownership ceilings.
  // The cents advisories it used to re-declare are inherited from the base.
  quota: z.literal("cost"),
});
type QuotaCostBreachPayload = z.infer<typeof quotaCostBreachPayloadSchema>;

/** Phase 216 (D-08): the install-level € preset — decimal string, ""/"0"
 * sentinel = NOT configured (fail-open to unlimited); ≤ 2 fraction digits. */
export const costQuotaPresetSchema = z
  .string()
  .regex(/^$|^0$|^(?!0\d)\d{1,7}(\.\d{1,2})?$/, "€ preset must be empty, 0, or a non-negative decimal with ≤ 2 fraction digits");
type CostQuotaPreset = z.infer<typeof costQuotaPresetSchema>;

/** quick 20261006-quota-tiers (QT-3): the named-plan catalog — the
 * QUOTA_COST_TIERS system setting (a JSON string resolved server-side).
 * "" = NO catalog. Validation: a JSON object of 1..50 tiers; the name must
 * be [a-z0-9-]{1,30} (the per-user assignment regex keys on the same
 * alphabet); limitEur must be a positive ≤2-fraction decimal ≤ 1M€. */
export const quotaTierNameSchema = z
  .string()
  .regex(/^[a-z0-9-]{1,30}$/, "Tier name must be 1..30 chars of [a-z0-9-]");
export const quotaTierCatalogSchema = z.string().superRefine((raw, ctx) => {
  if (raw.trim() === "") return; // unset catalog
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "QUOTA_COST_TIERS must be valid JSON" });
    return;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "QUOTA_COST_TIERS must be a JSON object { \"tier\": { \"limitEur\": N } }" });
    return;
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 50) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "QUOTA_COST_TIERS needs 1..50 tiers" });
    return;
  }
  for (const [name, value] of entries) {
    if (!quotaTierNameSchema.safeParse(name).success) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Tier "${name}": name must be 1..30 chars of [a-z0-9-]` });
      continue;
    }
    const eur = (value as { limitEur?: unknown } | null)?.limitEur;
    if (typeof eur !== "number" || !Number.isFinite(eur) || eur <= 0 || eur > 1_000_000) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Tier "${name}": limitEur must be a positive number ≤ 1M€` });
      continue;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(String(eur))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Tier "${name}": limitEur accepts ≤ 2 fraction digits` });
      continue;
    }
  }
});
type QuotaTierCatalog = z.infer<typeof quotaTierCatalogSchema>;

/** QT-3: the tier list for the admin dialog (GET /api/quota/tiers) — name +
 * the € the resolution chain derives. */
export const quotaTierEntrySchema = z.object({ name: quotaTierNameSchema, limitEur: z.number() });
const quotaTierListSchema = z.array(quotaTierEntrySchema);
export type QuotaTierEntry = z.infer<typeof quotaTierEntrySchema>;

/** Admin per-user quota column update (D-07/D-09). Blank = inherit (null);
 * limits are bounded (zod V5 — no absurd values). */
export const updateQuotaInputSchema = z
  .object({
    // Phase 216 (COST-01/02, D-08/D-09): the WIRE limit = integer cents OR
    // the € decimal convenience field (the server converts; ≤ 2 fraction
    // digits — the client never authors cents).
    costQuotaLimitEur: z
      .number()
      .min(0, "€ limit cannot be negative")
      .max(1_000_000, "€ limit exceeds the maximum (1M€)")
      .nullable()
      .optional(),
    costQuotaLimitCents: z
      .number()
      .int("Cost quota must be a whole number of cents")
      .min(0, "Cost quota cannot be negative")
      .max(100_000_000, "Cost quota exceeds the maximum (1M cents)")
      .nullable()
      .optional(),
    costQuotaUnlimited: z.boolean().optional(),
    // quick QT-4 (20261006-token-wall): the TOKEN-COUNT wall's per-user arms
    // — the legacy fields RETURN to life as the wall's override (admin-only
    // keys at the route; preset QUOTA_TOKEN_DEFAULT otherwise). Nullable =
    // the inherit/clear sentinel (the wall's chain: unlimited flag > this
    // override > preset > unset).
    tokenQuotaLimit: z
      .number()
      .int("Token quota must be a whole number of tokens")
      .min(0, "Token quota cannot be negative")
      .max(100_000_000_000, "Token quota exceeds the maximum (100G tokens)")
      .nullable()
      .optional(),
    tokenQuotaUnlimited: z.boolean().optional(),
    // Phase 207 (D-07) storage arms — relaxed to OPTIONAL (users-badge
    // gap-close, 2026-10-06: the sponsor arm sends storage-only payloads;
    // absent = untouched — prisma skips undefined keys).
    storageQuotaGb: z
      .number()
      .min(0, "Storage quota cannot be negative")
      .max(1_000_000, "Storage quota exceeds the maximum (1e6 GB)")
      .nullable()
      .optional(),
    storageQuotaUnlimited: z.boolean().optional(),
    resetAnchorDate: z.string().datetime().nullable().optional(),
    // quick 20261006-quota-tiers (QT-3): the NAMED PLAN assignment — a tier
    // from the QUOTA_COST_TIERS catalog. null = clear the tier (bare default).
    // Mutually exclusive WITH the raw €/cents override (schema refine): the
    // two arms can never fight — assigning a tier clears the cents at the
    // route; assigning raw cents clears the tier.
    costQuotaTier: quotaTierNameSchema.nullable().optional(),
  })
  // 216 refine (cost-presence) RELAXED (users-badge storage gap-close,
  // 2026-10-06): the SPONSOR arm writes storage-only payloads — a body with
  // ONLY the storage fields is legal now; at least ONE quota field must be
  // present (all-blank bodies stay rejected — the inherit-inherit shape is
  // meaningless). The route layer stays presence-aware: cost keys present =
  // written, absent = untouched (the admin dialog always sends the full
  // body — byte-identical; a storage-only admin save no longer clears the
  // cost columns implicitly).
  .refine(
    (v) =>
      v.costQuotaLimitEur != null ||
      v.costQuotaLimitCents != null ||
      v.costQuotaUnlimited === true ||
      v.costQuotaTier !== undefined ||
      v.tokenQuotaLimit != null ||
      v.tokenQuotaUnlimited !== undefined ||
      v.storageQuotaGb != null ||
      v.storageQuotaUnlimited === true,
    { message: "One of the quota fields is required" },
  )
  // QT-3 exclusivity: a NON-NULL tier and a RAW €/cents override can never
  // be assigned in the SAME body (the resolve chain would bury one under the
  // other). Clearing the tier together with a raw assignment IS the tier→
  // custom switch and is allowed: { costQuotaTier: null, costQuotaLimitEur: 7 }.
  // (v.costQuotaTier ?? null) — undefined (absent key) is never an assignment.
  .refine(
    (v) => {
      const tierAssigned = (v.costQuotaTier ?? null) !== null;
      const centsPresent = v.costQuotaLimitEur != null || v.costQuotaLimitCents != null;
      return !(tierAssigned && centsPresent);
    },
    { message: "Assign either a named tier or a raw € limit, not both" },
  )
  .transform((v) => v);
export type UpdateQuotaInput = z.infer<typeof updateQuotaInputSchema>;

/** Admin manual reset body (D-09). Storage is rejected server-side (D-12);
 * the schema only admits the resettable kind. */
export const manualResetSchema = z.object({
  // Phase 216 (D-10/COST-05): the resettable kind is "cost" (207 D-12 verbatim:
  // storage is a cap, never reset; the token quota is INERT per D-09).
  kind: z.literal("cost"),
});
type ManualResetInput = z.infer<typeof manualResetSchema>;

/** Install-level preset write (D-08, Plan 04 system-config UI). "0"/"" = not
 * configured (chain falls through to unlimited). */
export const quotaPresetSchema = z.object({
  QUOTA_TOKEN_DEFAULT: z
    .string()
    .regex(/^$|^0$|^[1-9][0-9]*$/, "Token preset must be empty, 0 (unset), or a positive integer"),
  QUOTA_STORAGE_GB_DEFAULT: z
    .string()
    .regex(/^$|^(0|[0-9]+(\.[0-9]{1,2})?)$/, "Storage preset must be empty, 0 (unset), or a GB number (≤2 decimals)"),
});
type QuotaPresetInput = z.infer<typeof quotaPresetSchema>;

/** Admin usage read payload (GET /api/quota/:userId) — the read Plan 04's UI
 * and Phase 209 consume. */
export const quotaUsageSchema = z.object({
  userId: z.string().uuid(),
  // quick reopen-hydration fix: the user's stored recurring-reset anchor
  // (null = none) — the dialog's date preselect (the /me read exposes it
  // too: own data). ADDITIVE-optional: payloads without it stay valid.
  resetAnchorDate: z.string().nullable().optional(),
  // Phase 216 (D-08/COST-01): the COST block is the read contract (cents + €).
  cost: z.object({
    limitCents: z.number().int().nonnegative().nullable(),
    limitEur: z.number().nonnegative().nullable(),
    usedCents: z.number().int().nonnegative(),
    nextResetAt: z.string().datetime().nullable(),
    source: z.enum(["override", "tier", "preset", "unlimited", "unset"]),
    // QT-3: the user's assigned tier (null = no tier) — the dialog preselects.
    // ADDITIVE-optional: payloads without it (old fixtures/tests) stay valid.
    tier: quotaTierNameSchema.nullable().optional(),
  }),
  // quick QT-4 (20261006-token-wall): the TOKEN-wall read block — additive
  // optional (old payloads/tests stay valid); limit = the resolved chain,
  // used = the reconciled balance (window usage + pending holds).
  tokens: z
    .object({
      limit: z.number().int().nonnegative().nullable(),
      used: z.number().int().nonnegative(),
      source: z.enum(["override", "preset", "unlimited", "unset"]),
    })
    .optional(),
  storage: z
    .object({
      limitGb: z.number().nullable(),
      usedBytes: z.number().int().nonnegative(),
      source: z.enum(["override", "preset", "unlimited", "unset"]),
    })
    .nullable(),
});
export type QuotaUsage = z.infer<typeof quotaUsageSchema>;