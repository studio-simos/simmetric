// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { TenantResolver } from "@simmetric-chat/shared";

/**
 * Phase 11 (TEAM-06 — D-02/D-03) — the TenantResolver single-slot registry.
 *
 * Module-level `null` by default (community builds — no SaaS plugin), set by
 * the SaaS plugin at boot via `ctx.registerTenantResolver(r)` which forwards
 * here (pluginLoaderCore.ts buildSaaSPluginContext).
 *
 * UNLIKE the tenantProvisioner slot, this slot HAS a core consumer: the
 * tenant middleware's `resolveOrgFor` (middleware/tenantContext.ts) consults
 * it AFTER the API-key arm and BEFORE the first-live-membership arm. With no
 * resolver registered, `getTenantResolver()` returns null and resolution is
 * byte-identical to the pre-seam behaviour (success criterion 4).
 *
 * Same overwrite-slot IoC shape as `setTenantProvisioner` — a plain
 * assignment with NO duplicate-registration throw; `null` is accepted so
 * tests can reset the process-global slot. A resolver that throws is caught
 * by the core consumer (one warn, then fall through), so a plugin bug can
 * never 404 every authenticated request.
 *
 * Pitfall 3 (alias-import): the loader ctx member MUST import this setter
 * aliased (`setTenantResolver as addTenantResolver`) — a body calling
 * `setTenantResolver` via an import of the same name would be a recursive
 * self-call (stack overflow at boot, Phase 145 Pitfall 1 recurrence).
 */

let tenantResolver: TenantResolver | null = null;

/** Phase 11 (D-02): register/clear the tenant resolver (single slot; null resets). */
export function setTenantResolver(p: TenantResolver | null): void {
  tenantResolver = p;
}

/** Phase 11 (D-02) consumer seam: read the registered resolver (null when none). */
export function getTenantResolver(): TenantResolver | null {
  return tenantResolver;
}
