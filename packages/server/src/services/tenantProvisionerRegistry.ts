// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TenantProvisioner } from "@simmetric-chat/shared";

/**
 * Phase 2 saas-plugin (D-13, PROV-08 gate) — the TenantProvisioner
 * single-slot registry.
 *
 * Module-level `null` by default (community builds — no SaaS plugin), set
 * by the SaaS plugin at boot via `ctx.registerTenantProvisioner(p)` which
 * forwards here (pluginLoaderCore.ts buildSaaSPluginContext — the SECOND
 * real forward alongside the Phase 186 D-06 quota enforcer; this replaces
 * the Phase 186 throwing stub — wiring the plugin's signup journey against
 * the stub would exit(1) the whole platform at boot).
 *
 * Same overwrite-slot IoC shape as `setQuotaEnforcer` (middleware/license.ts)
 * — a plain assignment with NO duplicate-registration throw; `null` is
 * accepted so tests can reset the slot. The slot has NO core consumer in
 * v0.1: it exists so the registration contract is exercisable now and
 * Phase 4's billing-service can consume it via `getTenantProvisioner()`.
 *
 * Pitfall 3 (alias-import): the loader ctx member MUST import this setter
 * aliased (`setTenantProvisioner as addTenantProvisioner`) — a body calling
 * `setTenantProvisioner` via an import of the same name would be a
 * recursive self-call (stack overflow at boot, Phase 145 Pitfall 1
 * recurrence).
 */

let tenantProvisioner: TenantProvisioner | null = null;

/** D-13 (Phase 2): register/clear the tenant provisioner (single slot; null resets). */
export function setTenantProvisioner(p: TenantProvisioner | null): void {
  tenantProvisioner = p;
}

/** Phase 4 consumer seam: read the registered provisioner (null when none). */
export function getTenantProvisioner(): TenantProvisioner | null {
  return tenantProvisioner;
}