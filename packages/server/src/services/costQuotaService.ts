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
// `settleCostHold` finalizes the hold and refunds `estimate − actual`; a
// pending hold whose resolved actual exceeds its estimate is rejected
// fail-closed before the transaction, so the estimate minus actual refund is
// never negative (the hold stays pending and the TTL reaper is the backstop);
// at rest the invariant spent(settled) + Σ(open holds) ≤ limit always holds.
// NOT middleware (207 D-03 carried — the check needs domain data, not request
// shape).
//
// Reset = ledger anchor (207 D-02 carried): `resetCostQuota` writes the
// QuotaReset(kind "cost") anchor and rebuilds the balance from ledger-sum +
// open holds — usage/cost history is NEVER deleted or zeroed (203 snapshot
// doctrine, P1). QuotaBalance/QuotaHold are DERIVED STATE, not a second
// meter — reconciled from the ledger on reset/config writes/on demand.

import crypto from "node:crypto";
import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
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
// QUOTA_COST_TIERS setting validates through the shared schema (the provider
// owns that parse post-port; the core only carries the raw string across the
// seam).
import { quotaBreach } from "@simmetric-chat/shared";
import type {
  CostBalanceInput,
  CostQuotaResolutionInput,
  CostResetInput,
  SettleHoldOptions,
  UsageReserveInput,
} from "@simmetric-chat/shared";
import { QuotaError, windowStart, resetTokenQuota, resolveTokenQuota } from "./quotaService";
// The two raw settings cross the seam through the new
// leaf module — never through `costEnforcementSeam.ts`, which stays
// byte-for-byte at its Phase 18 contract.
import { hasCostEnforcementProvider, resolveCostEnforcement } from "./costEnforcementSeam";
import { readCostResolutionInput } from "./costResolutionInput";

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
 * The D-08 chain (unlimited → override → tier →
 * preset) now lives in the enforcement provider. The core supplies the two
 * RAW settings through `readCostResolutionInput()` (so `ENV > Redis >
 * SystemConfig` precedence and org scoping stay core-owned) and the principal
 * identity; the provider answers the structural `CostLimitResolution`.
 *
 * Without an enforcement provider the declared Community answer is the empty
 * catalog and unlimited/unset: no user read, no settings read (D-08).
 */
export async function getCostTierCatalog(): Promise<Record<string, number>> {
  if (!hasCostEnforcementProvider()) return {};
  // The catalog is provider-owned policy but it is parsed from the
  // CORE-resolved raw setting, so the raw string crosses the seam exactly
  // like `resolveCostQuota`'s. The provider applies the `.trim()` /
  // empty-string guard before `JSON.parse`.
  return resolveCostEnforcement().getCostTierCatalog(await readCostResolutionInput());
}

export async function resolveCostQuota(userId: string): Promise<CostLimitResolution> {
  if (!hasCostEnforcementProvider()) {
    return { limitCents: null, source: "unset" };
  }
  const input: CostQuotaResolutionInput = {
    ...(await readCostResolutionInput()),
    userId,
  };
  return resolveCostEnforcement().resolveCostQuota(input);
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
    // CR-01 (2026-12-13 review): `inputCostPerToken`/`outputCostPerToken` are
    // per-token CURRENCY values (modelPricingService.calculateCost multiplies
    // them by token counts to get the cost). `costToCents` owns the only ×100
    // boundary; passing the raw product through `centsRound` reserved a priced
    // model at 1/100th of its cents, because it rounded a USD amount.
    return costToCents(blended.times(capped));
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
 * The DUAL-WALL reserve facade. The provider keeps the ONE
 * transaction carrying BOTH walls (the € budget, kind "cost"; the TOKEN-COUNT
 * budget, kind "tokens") so a generation/ingest starts only if BOTH pass and
 * the holds land atomically together. The core resolves the TOKEN wall
 * (`resolveTokenQuota` stays here) and hands it in as `tokenLimit`; the raw
 * settings ride in so the provider resolves the cost wall without reading
 * core tables.
 *
 * Without an enforcement provider the declared Community answer is the legacy
 * NOOP — empty hold ids, no settings read, no token-limit resolution, no write
 * (D-08).
 */
export async function reserveUsageHold(
  principalId: string,
  usage: { estimateCents: number; estimateTokens: number; dispatchId?: string },
): Promise<{ costHoldId: string; tokenHoldId: string; estimateCents: number }> {
  if (!hasCostEnforcementProvider()) {
    return { costHoldId: "", tokenHoldId: "", estimateCents: 0 };
  }
  const tokenResolution = await resolveTokenQuota(principalId);
  const input: UsageReserveInput = {
    ...(await readCostResolutionInput()),
    estimateCents: usage.estimateCents,
    estimateTokens: usage.estimateTokens,
    tokenLimit: tokenResolution.limit,
    ...(usage.dispatchId !== undefined ? { dispatchId: usage.dispatchId } : {}),
  };
  const verdict = await resolveCostEnforcement().reserveUsageHold(principalId, input);
  if (!verdict.allowed) {
    // A provider reserve THROW was already converted by the seam into this
    // same fail-closed verdict: the turn never starts.
    throw new QuotaError(409, breachPayload(verdict.breach));
  }
  return {
    costHoldId: verdict.costHoldId,
    tokenHoldId: verdict.tokenHoldId,
    estimateCents: verdict.estimateCents,
  };
}

/**
 * THE atomic single-wall gate, now
 * provider-owned. The core forwards the caller's `ttlMs` (defaulting to
 * `QUOTA_HOLD_TTL_MS`) merged with the raw resolution input, so an image hold
 * outlives its queue sweep; the provider keeps the row-locked conditional
 * update and the hold insert in ONE transaction.
 *
 * Without an enforcement provider the declared Community answer reserves
 * nothing and reads no setting (D-08).
 */
export async function reserveCostQuota(
  principalId: string,
  estimateCents: number,
  opts?: { ttlMs?: number; dispatchId?: string },
): Promise<{ holdId: string; estimateCents: number }> {
  if (!hasCostEnforcementProvider()) {
    return { holdId: "", estimateCents: 0 };
  }
  const verdict = await resolveCostEnforcement().reserveCostQuota(principalId, estimateCents, {
    ...(await readCostResolutionInput()),
    ttlMs: opts?.ttlMs ?? QUOTA_HOLD_TTL_MS,
    ...(opts?.dispatchId !== undefined ? { dispatchId: opts.dispatchId } : {}),
  });
  if (!verdict.allowed) {
    throw new QuotaError(409, breachPayload(verdict.breach));
  }
  return { holdId: verdict.holdId, estimateCents: verdict.estimateCents };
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
 * then refund `estimate − actual`. A pending hold whose resolved actual
 * exceeds its estimate is rejected fail-closed before the transaction (no
 * money movement — the hold stays pending and the balance is untouched);
 * non-pending holds remain idempotent no-ops. Null actual → the fallback arm
 * over the run's tokens (D-06 + warn-once); null-without-fallback counts THE
 * ESTIMATE (fail-closed conservative).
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

/** Map a structural provider breach onto the existing `QuotaError` family:
 * the advisory carries the wall-matched numbers, and the message falls back
 * to today's wire text when the provider omits one. */
function breachPayload(breach: {
  kind: "cost" | "tokens";
  message?: string;
  limitCents?: number;
  usedCents?: number;
  limitTokens?: number;
  usedTokens?: number;
}) {
  const message =
    breach.message ?? (breach.kind === "tokens" ? "Token quota reached" : "Cost quota reached");
  const advisory =
    breach.kind === "tokens"
      ? { limitTokens: breach.limitTokens, usedTokens: breach.usedTokens }
      : { limitCents: breach.limitCents, usedCents: breach.usedCents };
  return quotaBreach(breach.kind, message, advisory);
}

/**
 * The settle facade.
 *
 * The core keeps the work the provider must never own:
 *  - the PRICED `WorkspaceTokenUsage` image row (CR-01), written BEFORE the
 *    delegation whether or not a hold exists — exactly-once is the caller's
 *    transitioned/closed count;
 *  - the SC-4 `fallbackCents` for a COST hold with no actual and a token
 *    fallback (a TOKEN settle is the raw-count true-up: no pricing, no warn).
 *
 * `holdKind` is REQUIRED (D-07): every caller declares the wall it closes, so
 * the compiler enumerates the call sites instead of a `?? "cost"` default
 * mislabelling a token hold.
 */
export async function settleCostHold(
  holdId: string,
  actualCents: number | null,
  opts: {
    holdKind: "cost" | "tokens";
    tokensFallback?: SettleTokensFallback;
    imageUsage?: SettleImageUsage;
  },
): Promise<void> {
  // CR-01: the core-owned priced row lands before the delegation, including
  // the empty-hold (unlimited) arm. `getCostUsageCents`/analytics price this
  // table, so image spend must be recorded here too.
  if (opts.holdKind === "cost" && opts.imageUsage && opts.imageUsage.count > 0) {
    await prisma.workspaceTokenUsage.create({
      data: imageUsageRow(opts.imageUsage, actualCents),
    });
  }
  if (!holdId) return; // unlimited path reserved nothing
  const settleOpts: SettleHoldOptions = {
    holdKind: opts.holdKind,
    ...(opts.tokensFallback ? { tokensFallback: opts.tokensFallback } : {}),
  };
  try {
    if (opts.holdKind === "cost" && actualCents == null && opts.tokensFallback) {
      const rates = await getFallbackRatesCents();
      warnFallbackOnce(opts.tokensFallback.model);
      const est = fallbackCost(
        rates,
        opts.tokensFallback.promptTokens,
        opts.tokensFallback.completionTokens,
      );
      settleOpts.fallbackCents = centsRound(est.totalCost);
    }
    // A TOKEN-kind settle is today's RAW-COUNT true-up: only the
    // `tokensFallback` rides along — no fallback pricing, no setting read.
    await resolveCostEnforcement().settleCostHold(holdId, actualCents, settleOpts);
  } catch (err: unknown) {
    // Fail-open: the hold keeps its estimate until the TTL reaper. Message
    // only — never an amount, a principal or a stack.
    logger.warn(
      `[cost-quota] Hold settle failed for ${holdId} — TTL reaper will void: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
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
    if (costHoldId) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
    if (tokenHoldId) await settleCostHold(tokenHoldId, 0, { holdKind: "tokens" });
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
    if (costHoldId) await settleCostHold(costHoldId, actualCents, { holdKind: "cost" });
    if (tokenHoldId) await settleCostHold(tokenHoldId, totalTokens, { holdKind: "tokens" });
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
  usage: { embeddingTokens: number; model: string; workspaceId: string; organizationId: string },
): Promise<void> {
  // The owner is the ONLY gate. With no
  // ids the priced row is still written (the unlimited/reaped hold arm); the
  // two settle calls below stay id-scoped, so an empty id settles nothing.
  if (!principalId) return;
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
          organizationId: usage.organizationId,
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
          organizationId: usage.organizationId,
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
    if (costHoldId) await settleCostHold(costHoldId, actualCents, { holdKind: "cost" });
    if (tokenHoldId) await settleCostHold(tokenHoldId, usage.embeddingTokens, { holdKind: "tokens" });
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
  // NO early return on an empty hold id.
  // The priced row is the CORE-owned ledger truth and must be written on the
  // unlimited/reaped hold arm too; the owner gate is the caller's `userId`.
  // Only the settle itself is hold-scoped (`if (holdId)`), so an empty id
  // never dereferences a hold.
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
      if (holdId) await settleCostHold(holdId, 0, { holdKind: "cost" });
      return;
    }
    if (holdId) await settleCostHold(holdId, actualCents, { holdKind: "cost" });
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
 * The balance rebuild, now provider-owned. The ledger read
 * stays core: `getCostUsageCents` runs BEFORE the seam so the provider never
 * touches the ledger. Without an enforcement provider the declared Community
 * echo returns no limit and writes nothing (the rows are derived, not a
 * second meter).
 */
export async function buildCostBalance(userId: string): Promise<{
  limitCents: number | null;
  spentCents: number;
  holdsCents: number;
}> {
  const { usedCents, holdsCents } = await getCostUsageCents(userId);
  if (!hasCostEnforcementProvider()) {
    return { limitCents: null, spentCents: usedCents + holdsCents, holdsCents };
  }
  const input: CostBalanceInput = {
    ...(await readCostResolutionInput()),
    userId,
    usedCents,
    holdsCents,
  };
  return resolveCostEnforcement().buildCostBalance(input);
}

/**
 * D-10/COST-05: reset = ledger ANCHOR (207 D-02 verbatim — history never
 * touched) + balance rebuild through the provider. The (userId, kind, at)
 * unique + latest-anchor in-tx re-check inside resetTokenQuota keep the cron
 * sweep idempotent (notBefore contract carried). Without an enforcement
 * provider the declared Community no-op writes NO anchor and rebuilds no
 * derived balance.
 */
export async function resetCostQuota(
  userId: string,
  triggeredBy: "manual" | "cron",
  opts?: { notBefore?: Date },
): Promise<{ inserted: boolean; at: Date }> {
  if (!hasCostEnforcementProvider()) {
    return { inserted: false, at: new Date() };
  }
  // The ledger ANCHOR write stays core (D-02: history is never deleted or
  // zeroed); only the derived-balance rebuild is provider-owned.
  const result = await resetTokenQuota(userId, COST_KIND, triggeredBy, opts);
  let usedCents = 0;
  let holdsCents = 0;
  try {
    const usage = await getCostUsageCents(userId);
    usedCents = usage.usedCents;
    holdsCents = usage.holdsCents;
  } catch (err: unknown) {
    // Best-effort, exactly like the pre-port reconcile: the anchor landed.
    logger.warn(
      `[cost-quota] Balance read after reset failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  try {
    const input: CostResetInput = {
      ...(await readCostResolutionInput()),
      userId,
      usedCents,
      holdsCents,
      atIso: result.at.toISOString(),
      inserted: result.inserted,
    };
    const providerResult = await resolveCostEnforcement().resetCostQuota(input);
    return { inserted: providerResult.inserted, at: new Date(providerResult.at) };
  } catch (err: unknown) {
    logger.warn(
      `[cost-quota] Balance reconcile after reset failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return result;
  }
}

/**
 * Reaper arm (quotaResetJob sweep): void expired PENDING holds and refund
 * their estimates. Provider-owned post-port; the cutoff crosses the seam as an
 * ISO string because the contract is Date-free. The Community no-op sweeps
 * nothing (no DB read, zero count).
 */
export async function voidExpiredHolds(cutoff = new Date()): Promise<number> {
  if (!hasCostEnforcementProvider()) return 0;
  return resolveCostEnforcement().voidExpiredHolds(cutoff.toISOString());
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
    // CR-01 (2026-12-13 review): per-token CURRENCY → per-token CENTS is a
    // ×100 conversion; the ×1e6/÷1e6 pair left the priced arm in USD while the
    // fallback rates are already cents. The ×100 is Decimal-exact, so a
    // sub-cent per-token price keeps its full precision instead of rounding
    // to zero.
    rate = pricing
      ? new Prisma.Decimal(pricing.inputCostPerToken).times(100)
      : rates.inputCentsPerMillion.div(1_000_000);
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
  /** Phase 37 (MONEY-07): opaque UUID minted at the ingest dispatch gate and
   * carried to attach/forward/callback. Optional additive — test doubles that
   * omit it stay valid. */
  dispatchId?: string;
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
  // Phase 37 (MONEY-07): the core mints one opaque dispatch identity per
  // ingest dispatch; both walls' holds share it.
  const dispatchId = crypto.randomUUID();
  const hold = await reserveUsageHold(principalId, {
    estimateCents: estCents,
    estimateTokens: estTokens,
    dispatchId,
  });
  const attach: QuotaHoldAttach = {
    costHoldId: hold.costHoldId,
    tokenHoldId: hold.tokenHoldId,
    estimateCents: hold.estimateCents,
  };
  // Phase 37 CR-01: the unlimited/no-hold NOOP answer keeps its legacy exact
  // shape ({ costHoldId: "", tokenHoldId: "", estimateCents: 0 }); the
  // dispatchId is only carried when at least one hold was actually created.
  if (hold.costHoldId || hold.tokenHoldId) {
    attach.dispatchId = dispatchId;
  }
  return attach;
}

/**
 * Audit fix — release a just-reserved ingest hold pair (refund at 0 through
 * the fail-open settle facade). Used when a dispatch fails before the holds
 * were handed to a document (e.g. a concurrent row-create error), so the
 * estimate is not stranded until the TTL reaper. Idempotent: empty ids are a
 * no-op and an already-settled hold is ignored by the provider.
 */
export async function releaseIngestHold(hold: QuotaHoldAttach): Promise<void> {
  if (hold.costHoldId) await settleCostHold(hold.costHoldId, 0, { holdKind: "cost" });
  if (hold.tokenHoldId) await settleCostHold(hold.tokenHoldId, 0, { holdKind: "tokens" });
}

/** Associate the dispatch hold with its document row (the server creates the
 * row AFTER the gate — the collector's terminal callback keys on documentId).
 * Provider-owned post-port; no-op for unlimited principals and fail-open. */
export async function attachHoldToDocument(
  holdId: string,
  documentId: string,
  dispatchId?: string,
): Promise<void> {
  if (!holdId) return;
  try {
    const provider = resolveCostEnforcement();
    if (dispatchId === undefined) {
      await provider.attachHoldToDocument(holdId, documentId);
    } else {
      await provider.attachHoldToDocument(holdId, documentId, dispatchId);
    }
  } catch (err: unknown) {
    // Fail-open: the collector callback then finds no attached hold and the
    // reaper is the backstop. Message only.
    logger.warn(
      `[cost-quota] Hold document-attach failed for ${holdId} → ${documentId}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** The collector completion callback resolves the dispatch's pending holds by
 * document (the first pending hold of EITHER kind; both ids are returned, the
 * cost id empty for a token-only hold). Provider-owned; the no-op P1 answer is
 * `null` (no capability → never a pending hold, no DB hit). */
export async function findPendingHoldByDocumentId(
  documentId: string,
  dispatchId?: string,
): Promise<{ id: string; tokenHoldId: string; userId: string } | null> {
  if (!hasCostEnforcementProvider()) return null;
  const provider = resolveCostEnforcement();
  return dispatchId === undefined
    ? provider.findPendingHoldByDocumentId(documentId)
    : provider.findPendingHoldByDocumentId(documentId, dispatchId);
}
