// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TenantDataPurger } from "@simmetric-chat/shared";

/**
 * Phase 13 GDPR (D-12/D-28) — the TenantDataPurger single-slot registry.
 *
 * Module-level `null` by default. The core FILLS it once per SaaS context
 * build (`createTenantDataPurger(...)` in `buildSaaSPluginContext` — closure
 * only, no query, no I/O) and the ctx member
 * `registerTenantDataPurger(consume)` hands the slot's purger to the plugin's
 * consumer synchronously at boot.
 *
 * Direction (D-12): the core owns the callable — its FK order, the storage
 * provider, the collector URL/secret and `invalidateAuthCache` are all
 * community code the plugin cannot import. The plugin only receives it.
 *
 * Same overwrite-slot IoC shape as `setTenantResolver` /
 * `setLoginGuard` — a plain assignment with NO duplicate-registration throw;
 * `null` is accepted so tests can reset the process-global slot.
 *
 * Pitfall 3 (alias-import): the loader MUST import the setter aliased
 * (`setTenantDataPurger as addTenantDataPurger`) — a ctx method body calling
 * an import of the same name would be a recursive self-call (stack overflow
 * at boot, Phase 145 Pitfall 1 recurrence).
 *
 * A null slot at registration time is a BUILD-ORDER defect (the purger is
 * constructed before the ctx is returned), never a normal state: the forward
 * logs one error and calls no consumer (no silent no-op).
 */

let tenantDataPurger: TenantDataPurger | null = null;

/** Phase 13 (D-12): fill/clear the tenant-data purger (single slot; null resets). */
export function setTenantDataPurger(p: TenantDataPurger | null): void {
  tenantDataPurger = p;
}

/** Phase 13 (D-12) consumer seam: read the registered purger (null when none). */
export function getTenantDataPurger(): TenantDataPurger | null {
  return tenantDataPurger;
}
