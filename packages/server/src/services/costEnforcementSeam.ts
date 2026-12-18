// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type {
  BillingProvider,
  CostBalanceInput,
  CostBalanceResult,
  CostEnforcementPosture,
  CostLimitResolution,
  CostResetInput,
  CostResetResult,
  CostResolutionInput,
  PendingDocumentHold,
  SettleHoldOptions,
  UsageReserveInput,
  UsageReserveVerdict,
} from "@simmetric-chat/shared";
import { getBillingProvider } from "./billingProviderRegistry";
import { isCommercialLicense } from "./licensePostureRegistry";
import { logger } from "../utils/logger";
import { describeBoundaryError } from "../utils/boundaryError";

/**
 * Phase 237 (CQ-01/CQ-02, D-05/D-06/D-08/D-10/D-13) — the cost-enforcement
 * seam.
 *
 * The ten cost/token enforcement operations are read from the EXISTING
 * single-slot `billingProviderRegistry` on every call — there is no second
 * registry. A `null` slot selects the module-level Community no-op below:
 * unlimited enforcement, empty hold ids, no database write. A late
 * registration or a `null` reset takes effect on the very next call.
 *
 * Degradation is DECLARED, never silent: the boot announcement names the
 * posture, and the first enforcement resolution without a capable provider
 * latches exactly ONE warning for the process (a money-path warn per call
 * would flood logs; a silent no-op is the defect this seam closes).
 *
 * Every contract type is structural and Prisma-free (shared zero-runtime-dep
 * rule): integer cents, `"cost" | "tokens"` discriminators and ISO strings.
 * No provider exception crosses the seam (D-07): a reserve throw becomes a
 * structural fail-closed denial the core facade maps onto its own
 * `QuotaError`, and a read/settle/attach throw is contained here — the read
 * members answer their Community no-op default, the settle and attach
 * members log the message only and return (the hold is left to the TTL
 * reaper). No in-flight stream is ever aborted by this module.
 *
 * Malformed `usedCents` is an explicit Community no-op contract (MONEY-12,
 * D-05): the provider validates `usedCents` with `assertEstimate` before any
 * read or write and throws `InvalidCostEstimateError`. `containRead`
 * intentionally absorbs that throw and answers the member's `communityNoOp`
 * default with zero provider writes (fail-open reads, D-07) — `buildCostBalance`
 * returns `{ limitCents: null, spentCents: input.usedCents + input.holdsCents,
 * holdsCents: input.holdsCents }` and `resetCostQuota` returns
 * `{ inserted: false, at: the current ISO time }`. This is intentional and
 * pinned by tests in `costEnforcementSeam.test.ts`.
 */

type ProviderMember = keyof Required<BillingProvider>;

/** The resolved surface every enforcement call uses (all members present). */
export type ResolvedCostEnforcement = Required<BillingProvider>;

const MEMBERS: readonly ProviderMember[] = [
  "getCostTierCatalog",
  "resolveCostQuota",
  "reserveUsageHold",
  "reserveCostQuota",
  "settleCostHold",
  "resetCostQuota",
  "voidExpiredHolds",
  "buildCostBalance",
  "attachHoldToDocument",
  "findPendingHoldByDocumentId",
] as const;

/**
 * The declared Community default: a module-level, stable-identity no-op.
 * `source: "unset"` (not `"unlimited"`) preserves today's read payload for an
 * unconfigured Community install; the declared-degradation signal lives in
 * the boot line, the latched warning and the plugin health block.
 */
const communityNoOp: ResolvedCostEnforcement = {
  getCostTierCatalog: async () => ({}),
  resolveCostQuota: async (_input: CostResolutionInput): Promise<CostLimitResolution> => ({
    limitCents: null,
    source: "unset",
  }),
  reserveUsageHold: async (
    _userId: string,
    _input: UsageReserveInput,
  ): Promise<UsageReserveVerdict> => ({
    allowed: true,
    costHoldId: "",
    tokenHoldId: "",
    estimateCents: 0,
  }),
  reserveCostQuota: async () => ({ allowed: true, holdId: "", estimateCents: 0 }),
  settleCostHold: async (
    _holdId: string,
    _actualCents: number | null,
    _opts?: SettleHoldOptions,
  ) => {},
  resetCostQuota: async (_input: CostResetInput): Promise<CostResetResult> => ({
    inserted: false,
    at: new Date().toISOString(),
  }),
  voidExpiredHolds: async (_cutoffIso?: string) => 0,
  buildCostBalance: async (input: CostBalanceInput): Promise<CostBalanceResult> => ({
    limitCents: null,
    spentCents: input.usedCents + input.holdsCents,
    holdsCents: input.holdsCents,
  }),
  attachHoldToDocument: async (_holdId: string, _documentId: string) => {},
  findPendingHoldByDocumentId: async (_documentId: string): Promise<PendingDocumentHold | null> => null,
};

/**
 * Phase 18 (HARDEN-01, D-01/D-02) — the two members that carry a money-path
 * verdict. Only these deny; the read members stay fail-open (D-02).
 */
const RESERVE_MEMBERS: readonly ProviderMember[] = ["reserveUsageHold", "reserveCostQuota"] as const;
/** The posture block carries member names as plain strings. */
const RESERVE_MEMBER_SET = new Set<string>(RESERVE_MEMBERS);

/** One latched warning per process (never one log per money path call). */
let warningLatched = false;
/** One latched error per process for a degraded commercial enforcement posture. */
let errorLatched = false;
/** One boot posture line per process. */
let bootAnnounced = false;

function warnDegraded(message: string): void {
  if (warningLatched) return;
  warningLatched = true;
  logger.warn(`[cost-enforcement] ${message}`);
}

/**
 * D-01/D-03: a commercial licence with degraded enforcement is an ERROR, not a
 * warning — but still a log line, never a process exit. Latched once per
 * process so neither a money-path call nor the boot announcement floods logs.
 */
function errorDegraded(message: string): void {
  if (errorLatched) return;
  errorLatched = true;
  logger.error(`[cost-enforcement] ${message}`);
}

/**
 * D-01: the licence is the signal that distinguishes a legitimate Community
 * no-op from a commercial deployment running without enforcement. Reads the
 * leaf registry fed by `licenseService` — never env, never the core service.
 */
export function isCostEnforcementExpected(): boolean {
  return isCommercialLicense();
}

/**
 * T-237-01: the capability marker is the presence of `reserveUsageHold`, not
 * mere provider presence — a checkout-only provider is not an enforcement
 * provider. The SAME latched warning as `resolveCostEnforcement()` fires on
 * the first money-path call, so a facade that short-circuits on this
 * predicate still declares the degradation exactly once (D-10).
 */
export function hasCostEnforcementProvider(): boolean {
  const provider = getBillingProvider();
  if (provider === null || typeof provider.reserveUsageHold !== "function") {
    // HARDEN-01: under a commercial licence enforcement is EXPECTED. Returning
    // `true` here stops a future facade from short-circuiting to unlimited; the
    // reserve members themselves fail closed and the boot line declares it.
    if (isCostEnforcementExpected()) return true;
    warnDegraded(
      "no enforcement provider registered — Community no-op active (unlimited enforcement, no holds)",
    );
    return false;
  }
  const missing = missingMembersOf(provider);
  if (missing.length > 0) {
    warnDegraded(`enforcement provider is partial — Community no-op for: ${missing.join(", ")}`);
  }
  return true;
}

function missingMembersOf(provider: BillingProvider): ProviderMember[] {
  return MEMBERS.filter((member) => typeof provider[member] !== "function");
}

/**
 * Bind one member to the live provider when present, otherwise to the SAME
 * `communityNoOp` member. `bind(provider)` preserves the provider object as
 * `this`, exactly like a direct method call.
 */
function delegate<K extends ProviderMember>(
  provider: BillingProvider,
  member: K,
): ResolvedCostEnforcement[K] {
  const fn = provider[member];
  if (typeof fn === "function") {
    return (fn as (...args: never[]) => unknown).bind(provider) as unknown as ResolvedCostEnforcement[K];
  }
  return communityNoOp[member];
}

/**
 * A reserve throw is a FAIL-CLOSED denial (D-07): the structural verdict the
 * facade maps onto `QuotaError`, so the turn never starts.
 *
 * WR-01 (T-237-27): the raw boundary error text never reaches a log line.
 * Phase 18 (HARDEN-02, D-04) renders it through `describeBoundaryError` as a
 * fixed code plus a regex-capped class name. A provider or database error
 * text can name a table, a member, a host or a principal, and
 * `breachPayload` copies `breach.message` verbatim into the HTTP 409 `error`
 * field — so the returned text is a FIXED client-safe constant with no
 * provider, model, operation or database detail. The server log keeps only
 * the stable code and the error class name — enough to classify a fault, never
 * the detail that names infrastructure. This constant is a stable wire string; a client
 * asserting the old provider text is wrong and must not be accommodated by
 * reintroducing provider detail.
 *
 * WR-01 secondary observation (deliberate disposition, not an oversight): the
 * `kind: "cost"` attribution is retained for BOTH `reserveCostQuota` and
 * `reserveUsageHold`. A throw inside the dual-wall reserve carries no signal
 * identifying which wall failed (both walls write inside one transaction), so
 * inventing `kind: "tokens"` for `reserveUsageHold` would misattribute
 * cost-wall faults. The default stays on the primary money wall, and with the
 * fixed message the kind is no longer actionable for the client.
 */
const RESERVE_FAILURE_MESSAGE = "Cost enforcement unavailable";

function containReserve<K extends ProviderMember>(
  provider: BillingProvider,
  member: K,
): ResolvedCostEnforcement[K] {
  const bound = delegate(provider, member);
  return (async (...args: unknown[]) => {
    try {
      return await (bound as (...a: unknown[]) => unknown)(...args);
    } catch (err: unknown) {
      logger.error(
        `[cost-enforcement] ${member} failed — failing closed: ${describeBoundaryError("cost_enforcement_unavailable", err)}`,
      );
      return { allowed: false, breach: { kind: "cost", message: RESERVE_FAILURE_MESSAGE } };
    }
  }) as unknown as ResolvedCostEnforcement[K];
}

/**
 * A read throw is FAIL-OPEN (D-07): the member answers its Community no-op
 * default so a broken plugin can never break the display path. The log line
 * carries a stable code and the error class only (HARDEN-02).
 */
function containRead<K extends ProviderMember>(
  provider: BillingProvider,
  member: K,
): ResolvedCostEnforcement[K] {
  const bound = delegate(provider, member);
  const noOp = communityNoOp[member];
  return (async (...args: unknown[]) => {
    try {
      return await (bound as (...a: unknown[]) => unknown)(...args);
    } catch (err: unknown) {
      logger.warn(
        `[cost-enforcement] ${member} failed — Community no-op answer: ${describeBoundaryError("cost_read_failed", err)}`,
      );
      return (noOp as (...a: unknown[]) => unknown)(...args);
    }
  }) as unknown as ResolvedCostEnforcement[K];
}

/**
 * A settle/attach throw is FAIL-OPEN (D-07): logged with a stable code and the
 * error class only (HARDEN-02), and the hold keeps holding its estimate until
 * the TTL reaper voids it. Never thrown into the caller — an in-flight stream
 * is never aborted.
 */
function containVoid<K extends ProviderMember>(
  provider: BillingProvider,
  member: K,
): ResolvedCostEnforcement[K] {
  const bound = delegate(provider, member);
  return (async (...args: unknown[]) => {
    try {
      await (bound as (...a: unknown[]) => unknown)(...args);
    } catch (err: unknown) {
      logger.warn(
        `[cost-enforcement] ${member} failed — hold left to the TTL reaper: ${describeBoundaryError("cost_settle_failed", err)}`,
      );
    }
  }) as unknown as ResolvedCostEnforcement[K];
}

function adaptProvider(provider: BillingProvider): ResolvedCostEnforcement {
  return {
    getCostTierCatalog: containRead(provider, "getCostTierCatalog"),
    resolveCostQuota: containRead(provider, "resolveCostQuota"),
    reserveUsageHold: containReserve(provider, "reserveUsageHold"),
    reserveCostQuota: containReserve(provider, "reserveCostQuota"),
    settleCostHold: containVoid(provider, "settleCostHold"),
    resetCostQuota: containRead(provider, "resetCostQuota"),
    voidExpiredHolds: containRead(provider, "voidExpiredHolds"),
    buildCostBalance: containRead(provider, "buildCostBalance"),
    attachHoldToDocument: containVoid(provider, "attachHoldToDocument"),
    findPendingHoldByDocumentId: containRead(provider, "findPendingHoldByDocumentId"),
  };
}

/**
 * HARDEN-01 (D-01/D-02): the reserve verdict when enforcement is expected but
 * cannot decide. The SAME fixed client-safe breach the contained-throw path
 * returns — never a provider/driver detail.
 */
type ReserveDenial = { allowed: false; breach: { kind: "cost"; message: string } };

async function denyReserve(): Promise<ReserveDenial> {
  return { allowed: false, breach: { kind: "cost", message: RESERVE_FAILURE_MESSAGE } };
}

/**
 * The commercial-degraded adapter: a DERIVED object that spreads the frozen
 * `communityNoOp` and overrides ONLY the two reserve members. The Community
 * no-op's identity and unlimited read answers are untouched.
 */
const commercialDegradedAdapter: ResolvedCostEnforcement = {
  ...communityNoOp,
  reserveUsageHold: denyReserve,
  reserveCostQuota: denyReserve,
};

/**
 * A partial provider under a commercial licence: every present member keeps
 * its contained adapter, every MISSING reserve member denies. A reserve that
 * is present but throws still denies through `containReserve`.
 */
function adaptProviderWithDeniedReserves(
  provider: BillingProvider,
  missing: readonly ProviderMember[],
): ResolvedCostEnforcement {
  const adapted = adaptProvider(provider);
  if (missing.includes("reserveUsageHold")) adapted.reserveUsageHold = denyReserve;
  if (missing.includes("reserveCostQuota")) adapted.reserveCostQuota = denyReserve;
  return adapted;
}

/**
 * Resolve the enforcement surface PER CALL (never a reference hoisted at
 * module load — teardown and late registration must take effect immediately).
 *
 * - empty slot + Community → the module-level `communityNoOp` object itself,
 *                            one latched warning (D-01);
 * - empty slot + commercial → ONE error line and a derived adapter whose two
 *                            reserve members deny (HARDEN-01, D-02);
 * - partial + commercial with a missing reserve → ONE error line and an
 *                            adapter where the missing reserves deny;
 * - partial (other)         → a per-member adapter plus one latched warning;
 * - complete                → a per-member contained adapter.
 */
export function resolveCostEnforcement(): ResolvedCostEnforcement {
  const provider = getBillingProvider();
  if (provider === null) {
    if (!isCostEnforcementExpected()) {
      warnDegraded(
        "no enforcement provider registered — Community no-op active (unlimited enforcement, no holds)",
      );
      return communityNoOp;
    }
    errorDegraded(
      "commercial licence active but no enforcement provider — reserve members fail closed (code=cost_enforcement_unavailable)",
    );
    return commercialDegradedAdapter;
  }

  const missing = missingMembersOf(provider);
  if (missing.length > 0) {
    if (
      isCostEnforcementExpected() &&
      missing.some((member) => RESERVE_MEMBERS.includes(member))
    ) {
      errorDegraded(
        `enforcement provider is partial — reserve members fail closed for: ${missing.join(", ")} (code=cost_enforcement_unavailable)`,
      );
      return adaptProviderWithDeniedReserves(provider, missing);
    }
    warnDegraded(
      `enforcement provider is partial — Community no-op for: ${missing.join(", ")}`,
    );
  }
  return adaptProvider(provider);
}

/** The posture exposed at boot and on GET /api/plugins (never per request). */
export function getCostEnforcementPosture(): CostEnforcementPosture {
  const provider = getBillingProvider();
  if (provider === null) {
    return {
      mode: "community-noop",
      providerPresent: false,
      missingMembers: [...MEMBERS],
      warningLatched,
    };
  }

  const missing = missingMembersOf(provider);
  return {
    mode: missing.length === 0 ? "provider" : "partial",
    providerPresent: true,
    missingMembers: missing,
    warningLatched,
  };
}

/**
 * Declare the cost-enforcement posture once per process. Called by the boot
 * sequence AFTER the plugin loaders so it reports the final slot state, and
 * BEFORE `mountCatchAlls`.
 *
 * One info line when a complete provider is present; one ERROR line when a
 * commercial licence is active but enforcement is degraded (no provider, or a
 * missing reserve); one warn line when the Community no-op is active or the
 * provider is partial for non-money members. Member names only — never a
 * secret, a principal or an amount. Never a process exit (D-03).
 */
export function announceCostEnforcementPosture(): void {
  if (bootAnnounced) return;
  bootAnnounced = true;

  const posture = getCostEnforcementPosture();
  if (
    isCostEnforcementExpected() &&
    (posture.mode === "community-noop" ||
      posture.missingMembers.some((member) => RESERVE_MEMBER_SET.has(member)))
  ) {
    errorDegraded(
      `commercial licence active with degraded cost enforcement (mode=${posture.mode}) — reserve members fail closed (code=cost_enforcement_unavailable)`,
    );
    return;
  }
  if (posture.mode === "provider") {
    logger.info(
      "[cost-enforcement] enforcement provider present — limits, holds and resets are plugin-owned",
    );
    return;
  }
  if (posture.mode === "partial") {
    logger.warn(
      `[cost-enforcement] enforcement provider is partial — Community no-op for: ${posture.missingMembers.join(", ")}`,
    );
    return;
  }
  logger.warn(
    "[cost-enforcement] no enforcement provider — Community no-op: unlimited enforcement, no holds (declared degradation)",
  );
}

/** Test-only reset: clears both latches and the boot announcement. */
export function resetCostEnforcementStateForTests(): void {
  warningLatched = false;
  errorLatched = false;
  bootAnnounced = false;
}
