// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 203 (MCC-01/02, D6) — per-model pricing service.
 *
 * `getModelPricing(providerId, modelName)` is consumed by the orchestrator's
 * `finally` usage-write seams (fire-and-forget — Pitfall 4: a cache/lookup
 * throw NEVER fails the run or the usage row; it fails open to no-cost).
 * `calculateCost` does ALL money math in `Prisma.Decimal` (never float —
 * Pitfall 5). `invalidatePricingCache` is called by the pricing PUT/RESET
 * routes (203-02).
 *
 * Cache: in-memory `Map` keyed `providerId:modelName`, TTL 5 min (spec
 * §2.3/§3 Fase 1). Null verdicts are cached too. quick 261116-ojl: a null
 * verdict now means a MISSING row or a legacy both-null row (pre default-0) —
 * it is still a cacheable answer, but it is a defensive path rather than the
 * normal unconfigured state, because every unconfigured model is priced
 * 0 / 0 / USD by discovery, by the pricing routes and by the migration.
 * Single-instance doctrine (RESEARCH A3).
 */

import { Prisma } from "@prisma/client";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

export interface ModelPricing {
  inputCostPerToken: Prisma.Decimal;
  outputCostPerToken: Prisma.Decimal;
  currency: string;
}

export interface ComputedCost {
  promptCost: Prisma.Decimal;
  completionCost: Prisma.Decimal;
  totalCost: Prisma.Decimal;
  currency: string;
}

const CACHE_TTL_MS = 5 * 60 * 1000; // spec §2.3 — 5 min TTL
const cache = new Map<string, { pricing: ModelPricing | null; fetchedAt: number }>();

function cacheKey(providerId: string, modelName: string): string {
  return `${providerId}:${modelName}`;
}

/**
 * Pricing lookup for one model (cache-first, 5-min TTL). Returns null only
 * when the model row is missing OR both rates are null (a legacy row written
 * before the default-0 policy) — a cached verdict. NEVER throws for a clean
 * miss; a DB throw propagates to the caller's fail-open catch (Pitfall 4).
 */
export async function getModelPricing(
  providerId: string | undefined,
  modelName: string | undefined,
): Promise<ModelPricing | null> {
  if (!providerId || !modelName) return null;

  const key = cacheKey(providerId, modelName);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) {
    return hit.pricing;
  }

  const model = await prisma.providerModel.findUnique({
    where: { providerId_name: { providerId, name: modelName } },
    select: { inputCostPerToken: true, outputCostPerToken: true, currency: true },
  });

  let pricing: ModelPricing | null = null;
  if (model && (model.inputCostPerToken !== null || model.outputCostPerToken !== null)) {
    pricing = {
      inputCostPerToken: model.inputCostPerToken ?? new Prisma.Decimal(0),
      outputCostPerToken: model.outputCostPerToken ?? new Prisma.Decimal(0),
      currency: model.currency ?? "USD",
    };
  }
  // else: no row, or a legacy both-null row (pre default-0) → null verdict,
  // cached. Defensive path: unconfigured models carry 0 / USD, not null. (D2)

  cache.set(key, { pricing, fetchedAt: Date.now() });
  return pricing;
}

/** Invalidate the cached pricing for one model (pricing PUT/RESET contract). */
export function invalidatePricingCache(providerId: string, modelName: string): void {
  cache.delete(cacheKey(providerId, modelName));
}

/** Invalidate the ENTIRE pricing cache (operator/migration convenience). */
export function invalidatePricingCacheAll(): void {
  cache.clear();
}

// ─── Phase 209 (COSTS-02, D-13): per-user pricing tier ───────────────────────────
// Resolution: user pricing row > provider/org row > null (N/A). User-level
// cache is keyed `user:<userId>:<providerId>:<modelName>` with the SAME TTL
// and N/A-cached semantics as the provider-level cache; the provider tier
// REUSES getModelPricing (and its cache) — no duplicated query path.

const userCache = new Map<string, { pricing: ModelPricing | null; fetchedAt: number }>();

function userCacheKey(userId: string, providerId: string, modelName: string): string {
  return `user:${userId}:${providerId}:${modelName}`;
}

/**
 * Per-user pricing lookup for the orchestrator's `finally` usage-write seam
 * (209 D-13). `userId` is the LEDGER principal (quotaPrincipal ?? userId,
 * 207 D-05) — the same principal the usage row attributes to. Absent userId
 * (legacy callers) degrades to the provider-level path byte-identically.
 */
export async function getModelPricingForUser(
  userId: string | undefined,
  providerId: string | undefined,
  modelName: string | undefined,
): Promise<ModelPricing | null> {
  if (!userId) return getModelPricing(providerId, modelName);
  if (!providerId || !modelName) return null;

  const key = userCacheKey(userId, providerId, modelName);
  const hit = userCache.get(key);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) {
    return hit.pricing;
  }

  const row = await prisma.userModelPricing.findUnique({
    where: { userId_providerId_modelName: { userId, providerId, modelName } },
    select: { inputCostPerToken: true, outputCostPerToken: true, currency: true },
  });

  let pricing: ModelPricing | null = null;
  if (row && (row.inputCostPerToken !== null || row.outputCostPerToken !== null)) {
    pricing = {
      inputCostPerToken: row.inputCostPerToken ?? new Prisma.Decimal(0),
      outputCostPerToken: row.outputCostPerToken ?? new Prisma.Decimal(0),
      currency: row.currency ?? "USD",
    };
  } else {
    // No per-user row (or row unset) → provider/org tier (203 path, cached there).
    pricing = await getModelPricing(providerId, modelName);
  }

  userCache.set(key, { pricing, fetchedAt: Date.now() });
  return pricing;
}

/** Invalidate one user-level pricing entry (209 COSTS-03 put/delete contract). */
export function invalidatePricingCacheForUser(userId: string, providerId: string, modelName: string): void {
  userCache.delete(userCacheKey(userId, providerId, modelName));
}

/** Invalidate EVERY user-level entry for one user (209 COSTS-03 copy contract, D-11). */
export function invalidatePricingCacheForUserAll(userId: string): void {
  const prefix = `user:${userId}:`;
  for (const key of userCache.keys()) {
    if (key.startsWith(prefix)) userCache.delete(key);
  }
}

/**
 * THE cost formula: promptCost = tokens × rate. ALL money math in Decimal
 * (T-203-01 — never float). `totalCost = promptCost + completionCost` with a
 * null one-rate arm folding to 0 (the SET rate exists; the other arm is
 * simply unpriced).
 */
export function calculateCost(
  pricing: ModelPricing,
  promptTokens: number,
  completionTokens: number,
): ComputedCost {
  const promptCost = pricing.inputCostPerToken.times(promptTokens);
  const completionCost = pricing.outputCostPerToken.times(completionTokens);
  const totalCost = promptCost.plus(completionCost);
  return { promptCost, completionCost, totalCost, currency: pricing.currency };
}