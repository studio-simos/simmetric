// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 216 (COST-01/02/03, D-01..D-08) — cost-quota engine core.
//
// Money doctrine: ALL cents math converts through `Prisma.Decimal` and lands
// as INTEGER cents — never float (COST-01; research P3). The consumption
// truth stays inside the EXISTING WorkspaceTokenUsage ledger (207 D-01 —
// no second meter for chat; ingest rows join the same table from 216-02):
// `getCostUsageCents` prices the windowed rows — the FROZEN snapshot where
// one exists (203), the SC-4 fallback + warn-once where pricing was N/A
// (D-06/P5) or the row's currency sits outside the ledger's dominant one
// (P3 — never silently free, never excluded).
//
// Atomicity (D-03, SC-2): `reserveCostQuota` is ONE interactive transaction —
// a conditional `updateMany` (`spentCents + estimate <= limitCents`) whose
// predicate Postgres evaluates row-locked so N concurrent gates SERIALIZE
// instead of all passing a stale check, plus the hold insert in the same tx.
// `settleCostHold` finalizes the hold and refunds `estimate − actual`; the
// in-flight overshoot (actual > estimate) is the accepted window (207 D-06
// carried — no mid-stream kill); at rest the invariant spent(settled) +
// Σ(open holds) ≤ limit always holds. NOT middleware (207 D-03 carried —
// the check needs domain data, not request shape).
//
// Reset = ledger anchor (207 D-02 carried): `resetCostQuota` writes the
// QuotaReset(kind "cost") anchor and rebuilds the balance from ledger-sum +
// open holds — usage/cost history is NEVER deleted or zeroed (203 snapshot
// doctrine, P1). QuotaBalance/QuotaHold are DERIVED STATE, not a second
// meter — reconciled from the ledger on reset/config writes/on demand.

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
// Phase 18 (HARDEN-02, D-05): the preset-lookup catch is a boundary site — a
// settings/driver failure must log a fixed code plus the error class, never
// the raw `err.message`.
import { describeBoundaryError } from "../utils/boundaryError";
import { getSetting } from "./systemConfigService";
import {
  calculateCost,
  getModelPricingForUser,
  type ModelPricing,
} from "./modelPricingService";
// quick 261015-gou: the client-billed decoration for the ledger rows —
// freeze-at-sale (D-2), original 203 snapshot NEVER mutated (D-3), settle
// cents stay original (D-4), fallback arms bill too (D-5). Fail-open.
// quick 261026-l47 (TB-02): routed through the billing-stamp IoC slot —
// resolved PER WRITE, so registration/teardown takes effect on the next
// settle; the empty slot returns the core stamp reference unchanged.
import { resolveBilledCostStamper } from "./billedCostStamperRegistry";
// quick 20261006-quota-tiers (QT-3): the named-plan catalog schemas — the
// QUOTA_COST_TIERS setting validates through the shared schema (fail-open to
// the preset arm on a broken catalog, D-08 doctrine).
import { quotaBreach, quotaTierCatalogSchema } from "@simmetric-chat/shared";
import { prisma as _prismaTypeOnly } from "../utils/prisma";
import { QuotaError, windowStart, resetTokenQuota, resolveTokenQuota } from "./quotaService";

void _prismaTypeGuard;
function _prismaTypeGuard(): void {
  // Type-only guard: keeps the `prisma` default-import above the only source
  // (utils/prisma) — never a second client instance.
}

/** The cost meter kind — additively riding QuotaReset.kind + state tables
 * (repo A4: string, not enum). */
export const COST_KIND = "cost";
/** quick 20261006-token-wall (QT-4): the TOKEN-COUNT wall kind — the SAME
 * balance/hold rows with the unit-per-kind convention (the Int columns carry
 * TOKENS for kind "tokens", cents for kind "cost"); kind "tokens" matches
 * the reset ledger (QuotaReset kinds — the reset job already sweeps it). */
export const TOKENS_KIND = "tokens";

/** A reservation may stay pending at most this long before the sweep voids
 * it (crashed-run holds must not leak their spend room). */
export const QUOTA_HOLD_TTL_MS = 30 * 60 * 1000;

const RESET_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

/** SC-4 built-in floor — cents per 1M tokens, NON-ZERO (P5: an unpriced
 * model must never bypass the quota). Used when the fallback settings are
 * themselves unset. */
const FALLBACK_INPUT_CENTS_PER_1M_DEFAULT = new Prisma.Decimal(500);
const FALLBACK_OUTPUT_CENTS_PER_1M_DEFAULT = new Prisma.Decimal(1500);

export interface CostLimitResolution {
  /** null = unlimited (no quota binds this user) — integer CENTS */
  limitCents: number | null;
  // quick QT-3: "tier" — the limit resolved through the QUOTA_COST_TIERS
  // catalog from the user's assigned tier.
  source: "override" | "tier" | "preset" | "unlimited" | "unset";
}

/**
 * The D-08 chain, cost edition (order matters — mirrors resolveTokenQuota
 * verbatim): 1. costQuotaUnlimited → exempt from everything; 2. per-user
 * override (cents); 2b. quick QT-3: the user's NAMED TIER through the
 * QUOTA_COST_TIERS catalog (a broken/unknown tier falls through); 3. install
 * preset QUOTA_COST_EUR_DEFAULT (DB > ENV >
 * default, ""/"0" sentinel = unset) converted €→cents ×100; 4. unset →
 * unlimited (fail-open: existing installs without config see ZERO change).
 * A configured cost quota binds admin too (207 D-10).
 */
/**
 * quick QT-3 (20261006-quota-tiers): parse the QUOTA_COST_TIERS catalog from
 * the system settings into { tierName → limitCents }. Validated by the
 * shared quotaTierCatalogSchema; a broken/unset catalog returns {} (the tier
 * arm then falls through to the preset — D-08 fail-open, config trouble
 * never bricks the quota). Empty-string setting = NO catalog.
 */
export async function getCostTierCatalog(): Promise<Record<string, number>> {
  // "" / whitespace-only is the schema's UNSET sentinel (NO catalog). Return
  // BEFORE JSON.parse: the schema accepts the empty string, but JSON.parse("")
  // throws "Unexpected end of JSON input" — which surfaced as a 500 on
  // GET /api/quota/tiers for every install that never configured the catalog.
  const raw = String((await getSetting("QUOTA_COST_TIERS"))?.value ?? "").trim();
  if (raw === "") return {};
  const parsed = quotaTierCatalogSchema.safeParse(raw);
  if (!parsed.success) {
    logger.warn(`[cost-quota] QUOTA_COST_TIERS invalid — the tier arm is off: ${parsed.error.issues[0]?.message ?? "unknown"}`);
    return {};
  }
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(JSON.parse(parsed.data) as Record<string, { limitEur: number }>)) {
    out[name] = new Prisma.Decimal(value.limitEur).times(100).round().toNumber();
  }
  return out;
}

export async function resolveCostQuota(userId: string): Promise<CostLimitResolution> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { costQuotaLimitCents: true, costQuotaUnlimited: true, costQuotaTier: true },
  });
  if (!user) {
    // Fail-closed identity (207 idiom): no user row → no resolution; the
    // gate's unset arm reserves nothing, so a stale principal cannot ride.
    return { limitCents: null, source: "unset" };
  }
  if (user.costQuotaUnlimited) {
    return { limitCents: null, source: "unlimited" };
  }
  if (user.costQuotaLimitCents != null) {
    return { limitCents: user.costQuotaLimitCents, source: "override" };
  }
  // quick QT-3: the NAMED PLAN arm — the user's tier resolves THROUGH the
  // QUOTA_COST_TIERS catalog (between the raw override and the install-wide
  // preset: an explicitly-assigned plan beats the generic default). A broken
  // catalog / an unknown tier name fails THIS ARM only (fallback to the
  // preset — fail-open, D-08).
  if (user.costQuotaTier != null) {
    const catalog = await getCostTierCatalog();
    const tierCents = catalog[user.costQuotaTier];
    if (tierCents != null) {
      return { limitCents: tierCents, source: "tier" };
    }
    logger.warn(
      `[cost-quota] Tier "${user.costQuotaTier}" not in the catalog (or catalog broken) → preset arm for ${userId}`,
    );
  }
  try {
    const preset = await getSetting("QUOTA_COST_EUR_DEFAULT");
    const raw = String(preset?.value ?? "").trim();
    if (raw !== "" && raw !== "0") {
      // € decimal string → integer cents via Decimal (never float × 100).
      const cents = new Prisma.Decimal(raw).times(100).round().toNumber();
      if (Number.isFinite(cents) && cents > 0) {
        return { limitCents: cents, source: "preset" };
      }
    }
  } catch (err: unknown) {
    // Preset lookup fails open to unlimited (D-08 tier semantics — config
    // trouble must not brick generation; 203-lookup fail-open doctrine).
    logger.warn(
      `[cost-quota] QUOTA_COST_EUR_DEFAULT lookup failed — resolving to unlimited: ${describeBoundaryError("cost_quota_preset_lookup_failed", err)}`,
    );
  }
  return { limitCents: null, source: "unset" };
}

/** USD-amount Decimal → integer cents (×100, rounded). P3 pin: the ONLY
 * place money crosses the cents boundary. */
export function costToCents(cost: Prisma.Decimal): number {
  return new Prisma.Decimal(cost).times(100).round().toNumber();
}

/** Round an ALREADY-CENTS Decimal to an integer (the fallback arms emit
 * cents directly — never ×100 again). */
export function centsRound(v: Prisma.Decimal): number {
  return v.round().toNumber();
}

/** Per-ROW rounding (rows independently auditable in the fallback arm); the
 * settlement path prefers costToCents on the run's summed total. */
export function costToCentsPerRow(cost: Prisma.Decimal): number {
  return new Prisma.Decimal(cost).times(100).round().toNumber();
}

// ─── SC-4 fallback pricing (rows with NO pricing resolution never run free) ─
// quick 261116-ojl: under the default-0 policy an unconfigured model is priced
// 0 / USD, so this fallback now covers only rows whose pricing resolution is
// GENUINELY N/A — no pricing row at all — and foreign-currency rows. Historical
// usage rows written with NULL costs keep the conservative fallback estimate:
// the snapshot contract forbids retroactive recalculation.

let fallbackWarnedModels = new Set<string>();

/** Warn once per model per process (window scans must not spam). */
export function warnFallbackOnce(model: string): void {
  if (fallbackWarnedModels.has(model)) return;
  fallbackWarnedModels.add(model);
  logger.warn(`[cost-quota] Pricing missing for model "${model}" — SC-4 fallback cents/1M applied (never free)`);
}

/** Test seam: clear the warn-once registry. */
export function resetFallbackWarnings(): void {
  fallbackWarnedModels = new Set();
}

export interface FallbackRates {
  inputCentsPerMillion: Prisma.Decimal;
  outputCentsPerMillion: Prisma.Decimal;
}

/** Fallback rates in cents per 1M tokens: settings first ("0"/"" sentinel →
 * the built-in NON-ZERO floor). quick 261116-ojl: applied ONLY where pricing
 * resolution is genuinely N/A — a model with NO pricing row at all — and to
 * foreign-currency rows; an unconfigured model now carries the default 0 / USD
 * and never falls back (D-06/D-07). Historical usage rows written with NULL
 * costs keep this conservative estimate because the snapshot contract forbids
 * retroactive recalculation. */
/** Fallback rate key union — the two SC-4 settings (ConfigKey members,
 * shared schema). */
type FallbackRateKey =
  | "QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M"
  | "QUOTA_COST_FALLBACK_OUTPUT_CENTS_PER_1M";

export async function getFallbackRatesCents(): Promise<FallbackRates> {
  const read = async (
    key: FallbackRateKey,
    floor: Prisma.Decimal,
  ): Promise<Prisma.Decimal> => {
    try {
      const entry = await getSetting(key);
      const raw = String(entry?.value ?? "").trim();
      if (raw !== "" && raw !== "0") {
        const parsed = new Prisma.Decimal(raw);
        if (parsed.greaterThan(0)) return parsed;
      }
    } catch (err: unknown) {
      // Fallback-config lookup failing degrades to the built-in floor — the
      // SC-4 guarantee (never free) outranks the config store's mood.
      logger.warn(
        `[cost-quota] Fallback rate lookup failed for ${key} — built-in floor applied: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return floor;
  };
  return {
    inputCentsPerMillion: await read("QUOTA_COST_FALLBACK_INPUT_CENTS_PER_1M", FALLBACK_INPUT_CENTS_PER_1M_DEFAULT),
    outputCentsPerMillion: await read(
      "QUOTA_COST_FALLBACK_OUTPUT_CENTS_PER_1M",
      FALLBACK_OUTPUT_CENTS_PER_1M_DEFAULT,
    ),
  };
}

/** Fallback money in token terms (Decimal exact — cents/1M ÷ 1e6 per token). */
export function fallbackCost(
  rates: FallbackRates,
  promptTokens: number,
  completionTokens: number,
): { promptCost: Prisma.Decimal; completionCost: Prisma.Decimal; totalCost: Prisma.Decimal } {
  const promptCost = rates.inputCentsPerMillion.div(1_000_000).times(promptTokens);
  const completionCost = rates.outputCentsPerMillion.div(1_000_000).times(completionTokens);
  return { promptCost, completionCost, totalCost: promptCost.plus(completionCost) };
}

/**
 * D-01 consumption read: price the windowed WorkspaceTokenUsage rows
 * (chat/widget/connector AND ingest rows — same table) — frozen snapshot
 * where one exists, fallback estimate where it does not (D-06) — PLUS the
 * Σ of still-PENDING hold estimates (they are not spend yet, but the gate
 * and the reader must see them or N in-flight holds would each re-count the
 * same remaining budget).
 */
export async function getCostUsageCents(
  principalId: string,
): Promise<{ usedCents: number; holdsCents: number; windowStart: Date }> {
  const start = await windowStart(principalId, "cost");
  const rows = await prisma.workspaceTokenUsage.findMany({
    where: { userId: principalId, createdAt: { gt: start } },
    select: { totalCost: true, currency: true, promptTokens: true, completionTokens: true, model: true },
  });

  // Dominant currency = the most frequent non-null currency label (203
  // stamps it per row; single-currency install assumption per D-06).
  const currencyCounts = new Map<string, number>();
  for (const row of rows) {
    if (row.totalCost != null) {
      const cur = row.currency ?? "USD";
      currencyCounts.set(cur, (currencyCounts.get(cur) ?? 0) + 1);
    }
  }
  let dominant = "USD";
  let dominantCount = 0;
  for (const [cur, count] of currencyCounts) {
    if (count > dominantCount || (count === dominantCount && cur !== "USD" && dominant === "USD")) {
      dominant = cur;
      dominantCount = count;
    }
  }

  // money aggregation in Decimal — round ONCE at the end (T-203-01; the
  // review 261015 UAT G-quick-7 finding: per-row rounding evaporated
  // micro-runs — 26% of the user's real consumption vanished)
  let totalCents = new Prisma.Decimal(0);
  for (const row of rows) {
    if (row.totalCost != null && (row.currency ?? "USD") === dominant) {
      totalCents = totalCents.plus(new Prisma.Decimal(row.totalCost).times(100));
    } else {
      // Unpriced OR foreign-currency row → fallback estimate + warn-once
      // (never silently free, never excluded — P3/P5, D-06).
      warnFallbackOnce(row.model);
      const rates = await getFallbackRatesCents();
      const est = fallbackCost(rates, row.promptTokens, row.completionTokens);
      totalCents = totalCents.plus(est.totalCost);
    }
  }
  const usedCents = totalCents.round().toNumber();

  const pendingAgg = await prisma.quotaHold.aggregate({
    _sum: { estimateCents: true },
    where: { userId: principalId, kind: COST_KIND, status: "pending" },
  });
  const holdsCents = pendingAgg._sum.estimateCents ?? 0;
  return { usedCents, holdsCents, windowStart: start };
}

/**
 * quick QT-4 (20261006-token-wall): the TOKEN-wall balance reconciler — the
 * kind "tokens" mirror of buildCostBalance: limit from resolveTokenQuota,
 * spent = Σ(prompt+completion) of the windowed usage rows + the Σ of pending
 * holds' estimates. Unlimited/unset → drop the stale row (nothing gates).
 * resetTokenQuota('tokens') anchors + rebuilds through this (the cron sweep
 * keeps the token window on the same 30-day anchor clock).
 */
export async function buildTokensBalance(userId: string): Promise<{
  limitTokens: number | null;
  spentTokens: number;
  holdsTokens: number;
}> {
  const resolution = await resolveTokenQuota(userId);
  const pendingAgg = await prisma.quotaHold.aggregate({
    _sum: { estimateCents: true },
    where: { userId, kind: TOKENS_KIND, status: "pending" },
  });
  const holdsTokens = pendingAgg._sum.estimateCents ?? 0;
  if (resolution.limit == null) {
    await prisma.quotaBalance.deleteMany({ where: { userId, kind: TOKENS_KIND } });
    return { limitTokens: null, spentTokens: 0, holdsTokens: 0 };
  }
  const start = await windowStart(userId, "tokens");
  const rows = await prisma.workspaceTokenUsage.aggregate({
    _sum: { promptTokens: true, completionTokens: true },
    where: { userId, createdAt: { gt: start } },
  });
  const used = (rows._sum.promptTokens ?? 0) + (rows._sum.completionTokens ?? 0);
  const spentTokens = used + holdsTokens;
  const existing = await prisma.quotaBalance.findUnique({
    where: { userId_kind: { userId, kind: TOKENS_KIND } },
  });
  if (existing) {
    await prisma.quotaBalance.update({
      where: { id: existing.id },
      data: { limitCents: resolution.limit, spentCents: spentTokens },
    });
  } else {
    await prisma.quotaBalance.create({
      data: { userId, kind: TOKENS_KIND, limitCents: resolution.limit, spentCents: spentTokens },
    });
  }
  return { limitTokens: resolution.limit, spentTokens, holdsTokens };
}

/**
 * Cap-bounded reservation estimate for ONE turn (D-04): maxTotalTokens from
 * the budget tracker's resolution (agentConfig ?? env cap — budgetService
 * :142) bounds the reservation by the turn's HARD token ceiling; blended
 * rate = max(input, output) per token (worst-case mix). Unpriced models
 * estimate at the fallback blended rate (D-06/SC-4). ZERO when no quota
 * binds the principal (unlimited/unset — nothing reserved, legacy flow).
 */
export async function estimateTurnCents(
  principalId: string,
  providerId: string | undefined,
  model: string | undefined,
  maxTotalTokens: number,
): Promise<number> {
  const resolution = await resolveCostQuota(principalId);
  if (resolution.limitCents == null) return 0;
  let pricing: ModelPricing | null = null;
  try {
    pricing = await getModelPricingForUser(principalId, providerId, model);
  } catch (err: unknown) {
    logger.warn(
      `[cost-quota] Estimate pricing lookup failed — fallback rate applied: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const capped = new Prisma.Decimal(maxTotalTokens);
  if (pricing) {
    const blended = Prisma.Decimal.max(pricing.inputCostPerToken, pricing.outputCostPerToken);
    return Math.ceil(centsRound(blended.times(capped)));
  }
  warnFallbackOnce(model ?? "unknown");
  const rates = await getFallbackRatesCents();
  const blended = Prisma.Decimal.max(rates.inputCentsPerMillion, rates.outputCentsPerMillion).div(1_000_000);
  return Math.ceil(centsRound(blended.times(capped)));
}

/**
 * Ingest estimate (D-02/D-03 sites 3-4): chars/4 token heuristic × safety 2
 * (the parsed text is unknown to the server at dispatch; file bytes are).
 * A rate ≤ 0 (local embedding) charges nothing — its hold still gates
 * (blocks only when spent == limit) while reserving nothing.
 */
export function estimateIngestCents(fileSizeBytes: number, inputRateCentsPerToken: Prisma.Decimal): number {
  if (inputRateCentsPerToken.lte(0)) return 0;
  return Math.ceil(centsRound(inputRateCentsPerToken.times(estimateIngestTokens(fileSizeBytes))));
}

/** quick QT-4 (20261006-token-wall): the ingest token estimate — the SAME
 * bytes→tokens conversion the cents estimate used internally (4 bytes ≈ 1
 * token × 2 bytes-per-char factor) — now EXPOSED for the token-kind wall so
 * both walls price the same document identically. */
export function estimateIngestTokens(fileSizeBytes: number): number {
  return Math.ceil((fileSizeBytes / 4) * 2);
}

/**
 * quick QT-4 (20261006-token-wall) — the DUAL-WALL reserve: ONE transaction
 * carrying BOTH walls (the € budget, kind "cost"; the TOKEN-COUNT budget,
 * kind "tokens") so a generation/ingest starts only if BOTH pass, and the
 * holds land atomically together. Each wall's arm is INDEPENDENT: an
 * unbounded wall (unlimited/unset) reserves nothing and creates no hold row;
 * both unbounded = the legacy NOOP (byte-identical flow). Breaches: quota
 * "cost" (the existing family) or quota "tokens" (+limitTokens/usedTokens
 * advisories). The unit-per-kind convention applies: the kind "tokens"
 * balance/hold rows carry TOKEN counts in the integer columns (the schema's
 * A4 kind-extension idiom — no migration).
 */
export async function reserveUsageHold(
  principalId: string,
  usage: { estimateCents: number; estimateTokens: number },
): Promise<{ costHoldId: string; tokenHoldId: string; estimateCents: number }> {
  const [costResolution, tokenResolution] = await Promise.all([
    resolveCostQuota(principalId),
    resolveTokenQuota(principalId),
  ]);
  const costBounded = costResolution.limitCents != null;
  const tokensBounded = tokenResolution.limit != null;
  if (!costBounded && !tokensBounded) {
    // the legacy NOOP — nothing to gate, no writes (D-08)
    return { costHoldId: "", tokenHoldId: "", estimateCents: 0 };
  }
  return prisma.$transaction(async (tx) => {
    let costHoldId = "";
    // ── the COST wall (the reserveCostQuota arms, inlined so BOTH walls
    // share ONE transaction: a dual-wall reserve never partial-lands).
    if (costBounded) {
      const existing = await tx.quotaBalance.findUnique({
        where: { userId_kind: { userId: principalId, kind: COST_KIND } },
      });
      let spent = 0;
      if (existing) {
        await tx.quotaBalance.update({
          where: { id: existing.id },
          data: { limitCents: costResolution.limitCents! },
        });
        spent = existing.spentCents;
      } else {
        await tx.quotaBalance.create({
          data: { userId: principalId, kind: COST_KIND, limitCents: costResolution.limitCents!, spentCents: 0 },
        });
      }
      const arm = await tx.quotaBalance.updateMany({
        where: {
          userId: principalId,
          kind: COST_KIND,
          spentCents: { lte: costResolution.limitCents! - usage.estimateCents },
        },
        data: { spentCents: { increment: usage.estimateCents } },
      });
      if (arm.count === 0) {
        const usedCents = spent;
        throw new QuotaError(
          409,
          quotaBreach("cost", "Cost quota reached", { limitCents: costResolution.limitCents, usedCents }),
        );
      }
      const hold = await tx.quotaHold.create({
        data: {
          userId: principalId,
          kind: COST_KIND,
          estimateCents: usage.estimateCents, // unit-per-kind: cents for kind cost
          expiresAt: new Date(Date.now() + QUOTA_HOLD_TTL_MS),
        },
      });
      costHoldId = hold.id;
    }
    // ── the TOKEN wall (kind "tokens" — the unit-per-kind convention: the
    // integer columns of THIS kind's rows carry TOKEN counts).
    let tokenHoldId = "";
    if (tokensBounded) {
      const existing = await tx.quotaBalance.findUnique({
        where: { userId_kind: { userId: principalId, kind: TOKENS_KIND } },
      });
      let spentTokens = 0;
      if (existing) {
        await tx.quotaBalance.update({
          where: { id: existing.id },
          data: { limitCents: tokenResolution.limit! },
        });
        spentTokens = existing.spentCents;
      } else {
        await tx.quotaBalance.create({
          data: { userId: principalId, kind: TOKENS_KIND, limitCents: tokenResolution.limit!, spentCents: 0 },
        });
      }
      const arm = await tx.quotaBalance.updateMany({
        where: {
          userId: principalId,
          kind: TOKENS_KIND,
          spentCents: { lte: tokenResolution.limit! - usage.estimateTokens },
        },
        data: { spentCents: { increment: usage.estimateTokens } },
      });
      if (arm.count === 0) {
        const usedTokens = spentTokens;
        throw new QuotaError(
          409,
          quotaBreach("tokens", "Token quota reached", { limitTokens: tokenResolution.limit, usedTokens }),
        );
      }
      const hold = await tx.quotaHold.create({
        data: {
          userId: principalId,
          kind: TOKENS_KIND,
          // unit-per-kind: kind "tokens" rows carry TOKEN COUNTS in the
          estimateCents: usage.estimateTokens, // integer columns (see TOKENS_KIND)
          expiresAt: new Date(Date.now() + QUOTA_HOLD_TTL_MS),
        },
      });
      tokenHoldId = hold.id;
    }
    return { costHoldId, tokenHoldId, estimateCents: usage.estimateCents };
  });
}

/**
 * D-03 — THE atomic gate. One interactive transaction:
 *   1. resolution (unset/unlimited → a settled NOOP hold, ZERO writes — the
 *      legacy flow stays byte-identical for unlimited principals, D-08),
 *   2. balance row ensure + limit refresh (admin edits apply on this gate),
 *   3. THE conditional updateMany — `spentCents + estimate <= limitCents`
 *      evaluated ROW-LOCKED by Postgres: the first concurrent gate to reach
 *      the row serializes every other one. count === 0 → QuotaError(409,
 *      quota "cost") — the family the frontend/widget/connector key on
 *      (D-11; 206 D-12 / 207 D-04 verbatim),
 *   4. the hold row (pending, TTL) rides the SAME transaction.
 */
export async function reserveCostQuota(
  principalId: string,
  estimateCents: number,
  opts?: { ttlMs?: number },
): Promise<{ holdId: string; estimateCents: number }> {
  const ttlMs = opts?.ttlMs ?? QUOTA_HOLD_TTL_MS;
  const resolution = await resolveCostQuota(principalId);
  if (resolution.limitCents == null) {
    return { holdId: "", estimateCents: 0 };
  }
  return prisma.$transaction(async (tx) => {
    const existing = await tx.quotaBalance.findUnique({
      where: { userId_kind: { userId: principalId, kind: COST_KIND } },
    });
    let spent = 0;
    if (existing) {
      await tx.quotaBalance.update({
        where: { id: existing.id },
        data: { limitCents: resolution.limitCents! },
      });
      spent = existing.spentCents;
    } else {
      await tx.quotaBalance.create({
        data: { userId: principalId, kind: COST_KIND, limitCents: resolution.limitCents!, spentCents: 0 },
      });
    }
    // THE atomic arm — one statement, row-locked predicate (SC-2).
    const arm = await tx.quotaBalance.updateMany({
      where: {
        userId: principalId,
        kind: COST_KIND,
        spentCents: { lte: resolution.limitCents! - estimateCents },
      },
      data: { spentCents: { increment: estimateCents } },
    });
    if (arm.count === 0) {
      // The advisory reads the LIVE balance (settled + held-estimates — the
      // same counter the predicate evaluated), NOT the ledger window: right
      // after a reserve the balance IS the freshest truth (D-03 semantics).
      const usedCents = spent;
      // windowStart stays OUT of this payload — the reset advisory (resetAt)
      // is what the UX surfaces; windowStart is ledger noise.
      throw new QuotaError(409, quotaBreach("cost", "Cost quota reached", { limitCents: resolution.limitCents, usedCents }));
    }
    const hold = await tx.quotaHold.create({
      data: {
        userId: principalId,
        kind: COST_KIND,
        estimateCents,
        expiresAt: new Date(Date.now() + ttlMs),
      },
    });
    return { holdId: hold.id, estimateCents };
  });
}

/** resetAt advisory for the 409 payload — best-effort, never blocking the
 * contract (error+quota always ride; D-04/D-11). A missing anchor simply
 * omits the field. */
async function getCurrentSpend(principalId: string): Promise<number> {
  try {
    const usage = await getCostUsageCents(principalId);
    return usage.usedCents + usage.holdsCents;
  } catch {
    return 0; // the contract is error+quota — advisory fields never block
  }
}

/**
 * Settle (D-03): flip pending→settled FIRST (updateMany conditioned on
 * status — the settle-vs-void race serializes here; a count===0 means the
 * hold was already voided/settled and the balance is NOT touched twice),
 * then refund `estimate − actual`. actual > estimate is ACCEPTED (the
 * in-flight overage window — the run completes, the NEXT gate sees the
 * higher spent). Null actual → the fallback arm over the run's tokens
 * (D-06 + warn-once); null-without-fallback counts THE ESTIMATE
 * (fail-closed conservative).
 */
export interface SettleTokensFallback {
  promptTokens: number;
  completionTokens: number;
  model: string;
}

/**
 * CR-01 (Phase 263 review) — the image-spend LEDGER row. The image pipeline
 * charges through a `QuotaHold` (reserve + settle) only; without a
 * `WorkspaceTokenUsage` row the settled spend is invisible to
 * `getCostUsageCents` and is silently refunded by every `buildCostBalance`
 * rebuild — a cost-wall bypass. The row is written INSIDE the settle
 * transaction, and ONLY by the path whose conditional flip actually wins
 * (`flip.count !== 0`): exactly one ledger row per settled request, and never
 * a second one when the worker and the stale sweep race for the same hold.
 */
export interface SettleImageUsage {
  organizationId: string;
  workspaceId: string;
  userId: string;
  chatId?: string | null;
  model: string;
  currency: string | null;
  /** Produced images this settle charges for; a row is written only when > 0. */
  count: number;
}

/** One WorkspaceTokenUsage row for settled image spend (CR-01). */
function imageUsageRow(usage: SettleImageUsage, actualCents: number | null) {
  return {
    organizationId: usage.organizationId,
    userId: usage.userId,
    workspaceId: usage.workspaceId,
    chatId: usage.chatId ?? null,
    model: usage.model,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    totalCost: new Prisma.Decimal(actualCents ?? 0).div(100),
    currency: usage.currency,
  };
}

export async function settleCostHold(
  holdId: string,
  actualCents: number | null,
  opts?: { tokensFallback?: SettleTokensFallback; imageUsage?: SettleImageUsage },
): Promise<void> {
  if (!holdId) {
    // CR-01: the unlimited cost path reserves no hold, but the spend ledger row
    // is independent of the wall — `getCostUsageCents`/analytics price this
    // table, so image spend must be recorded here too. The caller guarantees a
    // single settle path via its transitioned/closed count.
    if (opts?.imageUsage && opts.imageUsage.count > 0) {
      await prisma.workspaceTokenUsage.create({
        data: imageUsageRow(opts.imageUsage, actualCents),
      });
    }
    return;
  }
  await prisma.$transaction(async (tx) => {
    const hold = await tx.quotaHold.findUnique({ where: { id: holdId } });
    if (!hold || hold.status !== "pending") return; // idempotent (voided/settled)
    // quick QT-4 (20261006-token-wall): the KIND-aware settle — a kind "tokens"
    // hold's integer columns carry TOKEN counts (unit-per-kind): the actual
    // tokens come from the tokensFallback's raw counts (prompt+completion —
    // EXACT the true-up, not the price fallback) or estimate-grade (null →
    // the reserve); the refund decrements the SAME (balance-kind-matched)
    // row's spentCents, clamped to ≥0-overage skips.
    let actual: number;
    if (hold.kind === TOKENS_KIND) {
      actual =
        actualCents != null
          ? actualCents // the raw token count passed explicitly
          : opts?.tokensFallback
            ? opts.tokensFallback.promptTokens + opts.tokensFallback.completionTokens
            : hold.estimateCents;
    } else if (actualCents != null) {
      actual = actualCents;
    } else if (opts?.tokensFallback) {
      const rates = await getFallbackRatesCents();
      warnFallbackOnce(opts.tokensFallback.model);
      const est = fallbackCost(rates, opts.tokensFallback.promptTokens, opts.tokensFallback.completionTokens);
      actual = centsRound(est.totalCost);
    } else {
      actual = hold.estimateCents;
    }
    // THE conditional flip is the settle-vs-settle/void serialization point:
    // two concurrent terminal paths both read "pending" above, but only ONE
    // updateMany matches the status predicate. The loser (count === 0) returns
    // WITHOUT touching the balance, so the refund runs exactly once (F6).
    const flip = await tx.quotaHold.updateMany({
      where: { id: hold.id, status: "pending" },
      data: { status: "settled", actualCents: actual, settledAt: new Date() },
    });
    if (flip.count === 0) return; // another settler won — no second refund
    const refund = hold.estimateCents - actual;
    if (refund !== 0) {
      // the estimate→actual true-up runs BOTH ways (216 doctrine verbatim):
      // refund = under-charge returned; negative = the overshoot lands on
      // the spent counter (the accepted in-flight window).
      await tx.quotaBalance.updateMany({
        where: { userId: hold.userId, kind: hold.kind, spentCents: { gte: refund } },
        data: { spentCents: { decrement: refund } },
      });
    }
    // CR-01: the image-spend ledger row rides the SAME transaction as the
    // winning flip, so `getCostUsageCents` (the consumption truth) prices it
    // and `buildCostBalance` preserves it across every rebuild. Token-kind
    // holds are not image spend; a zero-produced request writes no row.
    if (
      opts?.imageUsage &&
      opts.imageUsage.count > 0 &&
      hold.kind !== TOKENS_KIND
    ) {
      await tx.workspaceTokenUsage.create({
        data: imageUsageRow(opts.imageUsage, actual),
      });
    }
  });
}

/**
 * quick FT-2 (20261006-ocr-pricing) — the OCR-run settlement through the
 * LEDGER: ONE WorkspaceTokenUsage row priced via the 203/209 resolution for
 * the VISION model; an UNPRICED vision model writes the SC-4 FALLBACK-priced
 * row (the never-free doctrine carried to the ledger surface — a settled
 * estimate with no priced row would otherwise EVAPORATE at the next balance
 * reconcile, self-refunding the wall; the chat-class rows keep the snapshot
 * null-cost truth: only the ingest-class carries the fallback price). A
 * local-CPU run (tesseract: 0 tokens) writes NO row (D-02 local-first) and
 * settles 0. Both walls settle: cost = the row's actual cents; tokens = the
 * RAW prompt+completion sum (the exact true-up).
 */
export interface OcrRunUsage {
  promptTokens: number;
  completionTokens: number;
  model: string;
  /** the draft's workspace (the chat-attachment OCR); archive-bound OCR rows
   * ride the collector's synthetic "archive:<id>" namespace. */
  workspaceId?: string | null;
  /** the metering org (182): the archive's org when resolvable. */
  organizationId?: string | null;
}
export async function settleOcrRunHold(
  costHoldId: string,
  tokenHoldId: string,
  principalId: string,
  usage: OcrRunUsage,
): Promise<void> {
  const totalTokens = usage.promptTokens + usage.completionTokens;
  if (totalTokens <= 0) {
    // local-CPU/vision-less runs: $0 real — never a fallback row (D-02)
    if (costHoldId) await settleCostHold(costHoldId, 0);
    if (tokenHoldId) await settleCostHold(tokenHoldId, 0);
    return;
  }
  try {
    let actualCents: number;
    let promptCost: Prisma.Decimal | null = null;
    let completionCost: Prisma.Decimal | null = null;
    let totalCost: Prisma.Decimal | null = null;
    let currency: string | null = null;
    const pricing = await getModelPricingForUser(principalId, "ollama", usage.model);
    if (pricing) {
      const computed = calculateCost(pricing, usage.promptTokens, usage.completionTokens);
      promptCost = computed.promptCost;
      completionCost = computed.completionCost;
      totalCost = computed.totalCost;
      currency = computed.currency;
      actualCents = costToCents(computed.totalCost);
    } else {
      // SC-4 (D-08): the unpriced vision model NEVER bypasses the wall — the
      // ledger row carries the fallback-priced total (warn-once per model).
      warnFallbackOnce(usage.model);
      const rates = await getFallbackRatesCents();
      const est = fallbackCost(rates, usage.promptTokens, usage.completionTokens);
      promptCost = est.promptCost;
      completionCost = est.completionCost;
      totalCost = est.totalCost;
      currency = "USD";
      actualCents = centsRound(est.totalCost);
    }
    // quick 261015-gou: the billed stamp (D-5 covers the SC-4 fallback arm —
    // the wall CHARGED the client that fallback amount; D-3 originals intact).
    const billedData = await resolveBilledCostStamper()(totalCost);
    await prisma.workspaceTokenUsage.create({
      data: {
        organizationId: usage.organizationId || "00000000-0000-0000-0000-000000000000",
        userId: principalId,
        workspaceId: usage.workspaceId || `archive:none`,
        model: usage.model,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        totalTokens,
        promptCost,
        completionCost,
        totalCost,
        currency,
        ...billedData,
      },
    });
    if (costHoldId) await settleCostHold(costHoldId, actualCents);
    if (tokenHoldId) await settleCostHold(tokenHoldId, totalTokens);
  } catch (err: unknown) {
    // the settle-failure degrades to the reaper doctrine (the estimates hold
    // until the TTL expiry) — logged, never thrown into the pipeline.
    logger.error(
      `[cost-quota] OCR run settle failed for ${principalId} (${usage.model}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * quick FT-2 (20261006-ocr-pricing) — the WIKI/archive-page embed's LEDGER
 * settle (the collector-reported usage): ONE WorkspaceTokenUsage row in the
 * archive's synthetic workspace namespace ("archive:<id>" — the collector's
 * own vector-table convention); the row = the PRICED via the 203/209
 * resolution, else the SC-4 FALLBACK-priced (never free — the wall survives
 * the reconcile); settles BOTH holds (cost = the row's cents; tokens = the
 * raw count true-up). Local embeds never reach this arm (no usage reported
 * — the caller keeps the estimate-grade net-zero settle).
 */
export async function settleEmbedRunHold(
  costHoldId: string,
  tokenHoldId: string,
  principalId: string,
  usage: { embeddingTokens: number; model: string; workspaceId: string },
): Promise<void> {
  if (!costHoldId && !tokenHoldId) return;
  try {
    let actualCents: number;
    const pricing = await getModelPricingForUser(principalId, "openai", usage.model);
    if (pricing) {
      const computed = calculateCost(pricing, usage.embeddingTokens, 0);
      actualCents = costToCents(computed.totalCost);
      // quick 261015-gou: embedded-arm billed stamp (D-3).
      const billedData = await resolveBilledCostStamper()(computed.totalCost);
      await prisma.workspaceTokenUsage.create({
        data: {
          userId: principalId,
          workspaceId: usage.workspaceId,
          model: usage.model,
          promptTokens: usage.embeddingTokens,
          completionTokens: 0,
          totalTokens: usage.embeddingTokens,
          promptCost: computed.promptCost,
          completionCost: computed.completionCost,
          totalCost: computed.totalCost,
          currency: computed.currency,
          ...billedData,
        },
      });
    } else {
      // SC-4: the fallback-priced ledger row (never free)
      warnFallbackOnce(usage.model);
      const rates = await getFallbackRatesCents();
      actualCents = centsRound(fallbackCost(rates, usage.embeddingTokens, 0).totalCost);
      // quick 261015-gou (D-5): the wall charged the client the FALLBACK
      // amount — the row bills marked-up over that same figure.
      const billedData = await resolveBilledCostStamper()(
        new Prisma.Decimal(actualCents).div(100),
      );
      await prisma.workspaceTokenUsage.create({
        data: {
          userId: principalId,
          workspaceId: usage.workspaceId,
          model: usage.model,
          promptTokens: usage.embeddingTokens,
          completionTokens: 0,
          totalTokens: usage.embeddingTokens,
          promptCost: new Prisma.Decimal(actualCents).div(100),
          totalCost: new Prisma.Decimal(actualCents).div(100),
          currency: "USD",
          ...billedData,
        },
      });
    }
    if (costHoldId) await settleCostHold(costHoldId, actualCents);
    if (tokenHoldId) await settleCostHold(tokenHoldId, usage.embeddingTokens);
  } catch (err: unknown) {
    logger.error(
      `[cost-quota] Wiki embed settle failed for ${principalId} (${usage.model}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Ingest settle (D-02 completion arm): write ONE WorkspaceTokenUsage row for
 * the cloud-embedding usage the collector reported (cost via pricing
 * resolution — 203 fields stay truthful: null costs when N/A) and settle the
 * hold with the row's actual cents; local embeddings (no usage) settle 0
 * with NO row (local-first: $0 real, never a fallback row).
 */
export async function settleIngestHold(
  holdId: string,
  usage: {
    embeddingTokens: number;
    model: string;
    providerId: string;
    documentId: string;
    userId: string;
    workspaceId: string;
    organizationId?: string;
  },
): Promise<void> {
  if (!holdId) return; // unlimited principal — nothing to settle
  try {
    let actualCents: number | null = null;
    if (usage.embeddingTokens > 0) {
      const pricing = await getModelPricingForUser(usage.userId, usage.providerId, usage.model);
      let promptCost: Prisma.Decimal | null = null;
      let completionCost: Prisma.Decimal | null = null;
      let totalCost: Prisma.Decimal | null = null;
      let currency: string | null = null;
      if (pricing) {
        const computed = calculateCost(pricing, usage.embeddingTokens, 0);
        promptCost = computed.promptCost;
        completionCost = computed.completionCost;
        totalCost = computed.totalCost;
        currency = computed.currency;
        actualCents = costToCents(computed.totalCost);
      } else {
        // Snapshot stays TRUE (null = N/A, 203); the HOLD is priced at
        // fallback (SC-4) — never free.
        warnFallbackOnce(usage.model);
        const rates = await getFallbackRatesCents();
        actualCents = centsRound(fallbackCost(rates, usage.embeddingTokens, 0).totalCost);
      }
      const stamped = await resolveBilledCostStamper()(totalCost);
      await prisma.workspaceTokenUsage.create({
        data: {
          organizationId: usage.organizationId,
          userId: usage.userId,
          workspaceId: usage.workspaceId,
          model: usage.model,
          promptTokens: usage.embeddingTokens,
          completionTokens: 0,
          totalTokens: usage.embeddingTokens,
          promptCost,
          completionCost,
          totalCost,
          currency,
          ...stamped,
        },
      });
    } else {
      // Local embedding (or a zero-token cloud response): $0 real. Settle 0
      // EXPLICITLY — the null → fallback arm belongs to CLOUD-usage-at-NA,
      // not to local-first consumption (203/216 D-02: never a fallback row).
      await settleCostHold(holdId, 0);
      return;
    }
    await settleCostHold(holdId, actualCents);
  } catch (err: unknown) {
    // Settle failure degrades to the reaper: the hold keeps holding its
    // ESTIMATE (the conservative arm) until TTL expiry. Logged, never thrown
    // into the callback route (its own contract is status-notify shaped).
    logger.error(
      `[cost-quota] Ingest settle failed for hold ${holdId} (document ${usage.documentId}): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * D-03 reconciliation: rebuild the balance row from the TRUTH (ledger read +
 * open holds) and the CURRENT resolution (limit refresh — admin edits apply
 * live). Idempotent by construction; called on reset, by the config route
 * (216-03), and on demand.
 */
export async function buildCostBalance(userId: string): Promise<{
  limitCents: number | null;
  spentCents: number;
  holdsCents: number;
}> {
  const { usedCents, holdsCents } = await getCostUsageCents(userId);
  const resolution = await resolveCostQuota(userId);
  const spentCents = usedCents + holdsCents;
  if (resolution.limitCents == null) {
    // Unlimited/unset: no meter row (nothing gates) — drop a stale row.
    await prisma.quotaBalance.deleteMany({ where: { userId, kind: COST_KIND } });
    return { limitCents: null, spentCents, holdsCents };
  }
  const existing = await prisma.quotaBalance.findUnique({
    where: { userId_kind: { userId, kind: COST_KIND } },
  });
  if (existing) {
    await prisma.quotaBalance.update({
      where: { id: existing.id },
      data: { limitCents: resolution.limitCents, spentCents },
    });
  } else {
    await prisma.quotaBalance.create({
      data: { userId, kind: COST_KIND, limitCents: resolution.limitCents, spentCents },
    });
  }
  return { limitCents: resolution.limitCents, spentCents, holdsCents };
}

/**
 * D-10/COST-05: reset = ledger ANCHOR (207 D-02 verbatim — history never
 * touched) + balance rebuild in the same flow. The (userId, kind, at)
 * unique + latest-anchor in-tx re-check inside resetTokenQuota keep the
 * cron sweep idempotent (notBefore contract carried).
 */
export async function resetCostQuota(
  userId: string,
  triggeredBy: "manual" | "cron",
  opts?: { notBefore?: Date },
): Promise<{ inserted: boolean; at: Date }> {
  const result = await resetTokenQuota(userId, COST_KIND, triggeredBy, opts);
  if (result.inserted) {
    try {
      await buildCostBalance(userId);
    } catch (err: unknown) {
      logger.warn(
        `[cost-quota] Balance reconcile after reset failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return result;
}

/**
 * Reaper arm (quotaResetJob sweep): void expired PENDING holds and refund
 * their estimates (a crashed run's reservation must not leak spend room).
 * Idempotent — the status-flip UPDATE conditions on pending; a second run
 * finds nothing to flip.
 */
export async function voidExpiredHolds(cutoff = new Date()): Promise<number> {
  const expired = await prisma.quotaHold.findMany({
    where: { kind: COST_KIND, status: "pending", expiresAt: { lt: cutoff } },
    select: { id: true, userId: true, estimateCents: true },
  });
  let voided = 0;
  for (const hold of expired) {
    try {
      await prisma.$transaction(async (tx) => {
        // Conditional flip FIRST — the settle-vs-void race serializes here
        // exactly like the gate's conditional update (T-216-01a sibling).
        const flip = await tx.quotaHold.updateMany({
          where: { id: hold.id, status: "pending" },
          data: { status: "voided" },
        });
        if (flip.count === 0) return; // run settled it while we raced
        await tx.quotaBalance.updateMany({
          where: { userId: hold.userId, kind: COST_KIND, spentCents: { gte: hold.estimateCents } },
          data: { spentCents: { decrement: hold.estimateCents } },
        });
      });
      voided++;
    } catch (err: unknown) {
      logger.error(
        `[cost-quota] Void arm failed for hold ${hold.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return voided;
}
// ═══════════════ Ingest metering (D-02 — 216-02) ═══════════════

export interface IngestEmbeddingMetering {
  providerId?: string;
  model?: string;
  inputRateCentsPerToken: Prisma.Decimal;
}

/**
 * D-02 estimate metering: resolve the ACTIVE embedding config — the SAME
 * settings the collector consumes via /api/system/embedding-config
 * (settings.ts:25 handler is the drift twin; the route renders byte-shapes,
 * this resolves for pricing): local/ollama → rate 0 (local-first, $0 real);
 * cloud → per-token rate via the 209 principal-aware pricing (fallback floor
 * when N/A — SC-4).
 */
export async function resolveIngestEmbedding(principalId: string): Promise<IngestEmbeddingMetering> {
  const typeSetting = await getSetting("EMBEDDING_PROVIDER");
  const modelSetting = await getSetting("EMBEDDING_MODEL");
  const providerType = String(typeSetting?.value ?? "").trim() || "local";
  const configuredModel = String(modelSetting?.value ?? "").trim();
  if (providerType === "local" || providerType === "ollama") {
    return { inputRateCentsPerToken: new Prisma.Decimal(0) };
  }
  const providerInfo = await prisma.provider.findFirst({
    where: { isEnabled: true, type: providerType },
    include: {
      models: {
        where: { isEmbedding: true, isEnabled: true, isAvailable: true },
        orderBy: { isDefault: "desc" },
      },
    },
  });
  const providerId = providerInfo?.id;
  const model = configuredModel || providerInfo?.models[0]?.name;
  if (!providerInfo || !model) {
    return { inputRateCentsPerToken: new Prisma.Decimal(0) };
  }
  let rate: Prisma.Decimal;
  try {
    const pricing = await getModelPricingForUser(principalId, providerInfo.id, model);
    const rates = await getFallbackRatesCents();
    const inputCentsPerMillion = pricing
      ? new Prisma.Decimal(pricing.inputCostPerToken).times(1_000_000)
      : rates.inputCentsPerMillion;
    rate = inputCentsPerMillion.div(1_000_000);
  } catch (err: unknown) {
    const rates = await getFallbackRatesCents();
    rate = rates.inputCentsPerMillion.div(1_000_000);
    logger.warn(
      `[cost-quota] Ingest pricing lookup failed — fallback rate: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return { providerId: providerInfo.id, model, inputRateCentsPerToken: rate };
}

/**
 * D-03 site 3/4 ingest gate wrapper: estimate from the declared file size
 * (chars/4 ×2 × the embedding rate — 0 for local embeddings) + reserve.
 * Returns the holdId to attach to the Document row ("": unlimited principal
 * — nothing to attach or settle).
 */
/** quick FT-1/QT-4: the hold REFERENCES the caller carries into the
 * dispatch helpers (the cost + token walls' hold ids; estimateCents = the
 * caller's cents estimate bookkeeping — attach attaches by-id only). */
export interface QuotaHoldAttach {
  costHoldId: string;
  tokenHoldId: string;
  estimateCents?: number;
}

export async function reserveIngestHold(
  principalId: string,
  fileSizeBytes: number,
): Promise<QuotaHoldAttach> {
  const metering = await resolveIngestEmbedding(principalId);
  const estCents = estimateIngestCents(fileSizeBytes, metering.inputRateCentsPerToken);
  // quick QT-4: the DUAL wall — the token estimate rides the SAME bytes
  // conversion (0 for local embeddings: local ingest never counts toward the
  // token wall, mirroring its $0 cents doctrine — 216 D-02).
  const estTokens = metering.inputRateCentsPerToken.lte(0) ? 0 : estimateIngestTokens(fileSizeBytes);
  const hold = await reserveUsageHold(principalId, { estimateCents: estCents, estimateTokens: estTokens });
  return { costHoldId: hold.costHoldId, tokenHoldId: hold.tokenHoldId, estimateCents: hold.estimateCents };
}

/** Associate the dispatch hold with its document row (the server creates the
 * row AFTER the gate — the collector's terminal callback keys on documentId).
 * No-op for unlimited principals. */
export async function attachHoldToDocument(holdId: string, documentId: string): Promise<void> {
  if (!holdId) return;
  try {
    await prisma.quotaHold.update({ where: { id: holdId }, data: { documentId } });
  } catch (err: unknown) {
    logger.warn(
      `[cost-quota] Hold document-attach failed for ${holdId} → ${documentId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** The collector completion callback resolves the dispatch's hold by its
 * document (kind "cost", still pending). null = unlimited/crashed pre-reserve
 * — the settle arms simply skip. */
export async function findPendingHoldByDocumentId(
  documentId: string,
): Promise<{ id: string; tokenHoldId: string; userId: string } | null> {
  const cost = await prisma.quotaHold.findFirst({
    where: { documentId, kind: COST_KIND, status: "pending" },
  });
  // quick QT-4: the token wall's hold rides the SAME documentId — resolved in
  // PARALLEL so the doc's callback settles BOTH walls.
  const tokens = await prisma.quotaHold.findFirst({
    where: { documentId, kind: TOKENS_KIND, status: "pending" },
  });
  if (!cost) return null; // the cost hold remains the settle's existence anchor
  return { id: cost.id, tokenHoldId: tokens?.id ?? "", userId: cost.userId };
}
