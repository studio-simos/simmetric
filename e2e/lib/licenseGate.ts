// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Enterprise-tier gates for the E2E suites.
 *
 * The widget admin surface is still enterprise-gated (`widget_enabled`), and
 * the specs that drive it must SKIP with a documented reason instead of
 * failing on a Community runner — the same doctrine
 * `marketplace-lifecycle.spec.ts` already follows for its own gated arms.
 *
 * The chat connectors are NOT gated: since Phase 247 the four platform
 * adapters and the Discord WS gateway live in the community build, so
 * `e2e/connectors-*.spec.ts` run on any stack.
 */

import type { APIRequestContext } from "@playwright/test";
// The explicit `.ts` specifier is deliberate (243-05 Task 1): this module is
// loaded directly by Node's type-stripping loader in the plan's verify probe,
// and that loader does not resolve extensionless relative imports. Playwright's
// esbuild transform accepts the same `.ts` form. No local topology literal may
// survive here (CONTEXT D-07).
import { SERVER_ORIGIN } from "./endpoints.ts";

/** The full license payload (tier + feature flag map), or null when the
 *  endpoint is unreachable — callers decide how to treat an unknown tier. */
export async function readLicenseInfo(
  request: APIRequestContext,
): Promise<{ tier?: string; features?: Record<string, unknown> } | null> {
  const res = await request.get(`${SERVER_ORIGIN}/api/license/info`, { timeout: 8000 }).catch(() => null);
  if (!res || !res.ok()) return null;
  return (await res.json()) as { tier?: string; features?: Record<string, unknown> };
}

/**
 * Generic feature-flag gate. Unknown (unreachable license endpoint) counts as
 * OFF — fail-closed, so a broken harness skips loudly rather than running a
 * surface that cannot work.
 */
export async function featureEnabled(request: APIRequestContext, flag: string): Promise<boolean> {
  const info = await readLicenseInfo(request);
  return info?.features?.[flag] === true;
}

export const WIDGET_SKIP_REASON =
  "widget_enabled is false — the widget admin surface (list/quotas/archive) is enterprise-gated, " +
  "and the per-owner widget archive page and the per-owner quota table were not ported in v0.32: " +
  "there is no shipped node for their testids on a Community run";

/**
 * The shared loud-skip vocabulary for a surface the new tree does not port
 * (CONTEXT D-14/D-15, 243-05). Specs call `test.skip(true, notPortedReason(...))`
 * themselves, so this module keeps no `@playwright/test` runtime import and the
 * helper stays usable from a spec and from a Node probe alike.
 *
 * @param surface the un-ported surface, named first so the skip output says what
 * @param detail optional context (server state, what shipped instead, …)
 */
export function notPortedReason(surface: string, detail?: string): string {
  const base =
    `${surface} is not ported in v0.32 — this phase's boundary forbids new product features, ` +
    `so there is no node to assert against`;
  return detail ? `${base}; ${detail}` : base;
}
