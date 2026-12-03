// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { BilledCostStamper } from "@simmetric-chat/shared";
import type { Prisma } from "@prisma/client";
import { logger } from "../utils/logger";

/**
 * quick 261026-l47 (TB-02), TB-03 part 3 — the `billing-stamp` IoC slot.
 *
 * Every usage ledger write that carries a client-billed amount (six sites: the
 * two orchestrator run finalizers and the four quota-settle writes in
 * `costQuotaService.ts`) decorates its row through `resolveBilledCostStamper()`.
 * This slot is now the ONLY implementation of billed-cost stamping in the
 * core: the private plugin is the provider, and it registers through this seam.
 *
 * Single-slot overwrite IoC — the same shape as `setBillingProvider`
 * (services/billingProviderRegistry.ts), `setTenantProvisioner` and
 * `setQuotaEnforcer`: a plain assignment, `null` resets, no
 * duplicate-registration throw.
 *
 * Three invariants this module exists to hold:
 *
 *  - AN EMPTY SLOT IS A NO-OP. With nothing registered the resolver returns ONE
 *    module-level no-op — the same FUNCTION REFERENCE on every call, restored
 *    verbatim by `setBilledCostStamper(null)` — that resolves `{}`. The six
 *    sites spread that answer and the orchestrator maps
 *    `billedData.billedCost ?? null`, so the row carries NO `billedCost` key:
 *    exactly the Community row shape, with no config read and no log line.
 *  - LICENSED-WITHOUT-PLUGIN NO LONGER STAMPS (deliberate, TB-03 part 3). The
 *    plugin is the stamping provider; a licensed deployment that does not
 *    install it records no billed amount. This is the contract, not a bug.
 *  - FAIL-OPEN. A registered stamper executes inside the core money path, in a
 *    finalizer whose outer `finally` is unguarded. The wrapper therefore
 *    catches ANY throw, logs one warn (the error message only — never the cost
 *    amount, the principal or a stack) and resolves `{}`, so a broken plugin
 *    can degrade billing but can never abort a run or skip the ledger write. A
 *    nullish answer is contained the same way.
 *
 * Pitfall (alias-import): `pluginLoaderCore.ts` MUST import the setter aliased
 * (`setBilledCostStamper as addBilledCostStamper`) — a ctx method body calling
 * an import of the same name would be a recursive self-call (the Phase 145
 * Pitfall 1 recurrence).
 */

let billedCostStamper: BilledCostStamper | null = null;

/**
 * The empty-slot answer: a NO-OP stamper. Zero parameters (still assignable to
 * the one-argument resolver type, and no unused-parameter lint) resolving an
 * empty object, so the six spread sites write a row with no `billedCost` key.
 * Module-level and never re-created — teardown restores THIS exact reference.
 */
const noOpBilledCostStamper = async (): Promise<{ billedCost?: Prisma.Decimal }> => ({});

/** Register/clear the billed-cost stamper (single slot; null resets). */
export function setBilledCostStamper(fn: BilledCostStamper | null): void {
  billedCostStamper = fn;
}

/** Read the registered stamper (null when none — the empty-slot no-op posture). */
export function getBilledCostStamper(): BilledCostStamper | null {
  return billedCostStamper;
}

/**
 * The seam the six write sites call, PER RUN (never a reference hoisted at
 * module load — teardown must take effect on the next run).
 *
 * Empty slot → the module-level no-op reference itself (no billed amount).
 * Occupied slot → a wrapper around the registered stamper.
 */
export function resolveBilledCostStamper(): (
  cost: Prisma.Decimal | null,
) => Promise<{ billedCost?: Prisma.Decimal }> {
  const registered = billedCostStamper;
  if (registered === null) return noOpBilledCostStamper;

  return async (cost: Prisma.Decimal | null): Promise<{ billedCost?: Prisma.Decimal }> => {
    try {
      // The shared contract is structural (no @prisma/client in shared); the
      // plugin passes real Decimal instances — same generated client — so the
      // bridge is a cast at this single documented boundary.
      const stamped = await registered(cost);
      // A plugin that resolves nullish is contained the same way a throw is:
      // the spread must never be handed `null` inside the finalizer.
      return (stamped ?? {}) as unknown as { billedCost?: Prisma.Decimal };
    } catch (err: unknown) {
      logger.warn(
        `[billing-stamp] Registered stamper failed — row stays unstamped: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {};
    }
  };
}
