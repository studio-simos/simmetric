// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { BillingProvider } from "@simmetric-chat/shared";

/**
 * Phase 4 saas-plugin (D-01, BILL-01 gate) — the BillingProvider single-slot
 * registry.
 *
 * Module-level `null` by default (community builds — no SaaS plugin), set by
 * the SaaS plugin at boot via `ctx.registerBillingProvider(p)` which forwards
 * here (pluginLoaderCore.ts buildSaaSPluginContext — the THIRD real forward
 * alongside the Phase 186 D-06 quota enforcer and the Phase 2 D-13 provisioner;
 * this replaces the Phase 186 D-07 throwing stub — wiring the plugin's billing
 * registration against the stub would exit(1) the whole platform at boot).
 *
 * Same overwrite-slot IoC shape as `setTenantProvisioner`
 * (services/tenantProvisionerRegistry.ts) and `setQuotaEnforcer`
 * (middleware/license.ts) — a plain assignment with NO
 * duplicate-registration throw; `null` is accepted so tests can reset the
 * slot. The slot has NO core consumer in v0.1: it exists so the BILL-01
 * registration contract is exercisable now and the plugin's own services can
 * consume the registered provider via `getBillingProvider()` (the slot is not
 * write-only — the 02-01 D-13 pattern verbatim).
 *
 * Pitfall 3 (alias-import): the loader ctx member MUST import this setter
 * aliased (`setBillingProvider as addBillingProvider`) — a body calling
 * `setBillingProvider` via an import of the same name would be a recursive
 * self-call (stack overflow at boot, Phase 145 Pitfall 1 recurrence).
 *
 * PLAN-08 discipline holds here too: the slot stores an OPAQUE provider
 * object — NO LemonSqueezy vocabulary may appear in this module (the slot is
 * provider-agnostic by design; the strategy pattern permits a later swap).
 */

let billingProvider: BillingProvider | null = null;

/** D-01 (Phase 4): register/clear the billing provider (single slot; null resets). */
export function setBillingProvider(p: BillingProvider | null): void {
  billingProvider = p;
}

/** Phase 4 consumer seam: read the registered provider (null when none). */
export function getBillingProvider(): BillingProvider | null {
  return billingProvider;
}