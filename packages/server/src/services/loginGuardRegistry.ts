// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { LoginGuard } from "@simmetric-chat/shared";

/**
 * Phase 12 (AUTH-04 — D-01) — the LoginGuard single-slot registry.
 *
 * Module-level `null` by default (community builds — no SaaS plugin), set by
 * the SaaS plugin at boot via `ctx.registerLoginGuard(g)` which forwards here
 * (pluginLoaderCore.ts buildSaaSPluginContext).
 *
 * The slot HAS a core consumer: `authService.login` consults it at exactly
 * ONE point — after the password check and the `disabledAt` guard, BEFORE
 * `generateToken`. That covers both `POST /api/auth/login` and the LDAP
 * composite (both call the same service). With no guard registered,
 * `getLoginGuard()` returns null and the login response is byte-identical to
 * the pre-seam behaviour (AUTH-04).
 *
 * Same overwrite-slot IoC shape as `setTenantResolver` — a plain assignment
 * with NO duplicate-registration throw; `null` is accepted so tests can reset
 * the process-global slot. DELIBERATE divergence from the Phase 11 resolver
 * (CONTEXT D-04): the core does NOT swallow a guard throw into "allow" —
 * `authService.login` converts it to the typed `mfa_unavailable` refusal with
 * no token (fail-closed, because the guard is a security control).
 *
 * Pitfall 3 (alias-import): the loader ctx member MUST import this setter
 * aliased (`setLoginGuard as addLoginGuard`) — a body calling `setLoginGuard`
 * via an import of the same name would be a recursive self-call (stack
 * overflow at boot, Phase 145 Pitfall 1 recurrence).
 */

let loginGuard: LoginGuard | null = null;

/** Phase 12 (D-01): register/clear the login guard (single slot; null resets). */
export function setLoginGuard(guard: LoginGuard | null): void {
  loginGuard = guard;
}

/** Phase 12 (D-01) consumer seam: read the registered guard (null when none). */
export function getLoginGuard(): LoginGuard | null {
  return loginGuard;
}
