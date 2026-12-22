// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 277 (RBAC-06 / D-07) — pure widget credits-visibility resolver.
 *
 * Credits footer visibility is a single server-side decision derived from the
 * existing white-label license capability and the stored credits blob. No
 * new license feature flag is introduced: the widget loader and client
 * consume the resulting `creditsVisible` flag verbatim (never recomputed).
 *
 * Truth table (pinned by widgetCreditsService.test.ts):
 *   - Community (`whiteLabel=false`): always visible (`true`), regardless of
 *     `credits.enabled`.
 *   - Enterprise (`whiteLabel=true`): hidden (`false`) ONLY when
 *     `credits.enabled === false`; null/absent/malformed credits stay visible.
 *
 * Editing the credits blob remains gated by admin + `widget_credits_editing`
 * in `routes/widgets.ts` — this resolver never authorizes writes.
 */
export interface WidgetCreditsVisibilityInput {
  whiteLabel: boolean;
  credits: { enabled?: unknown } | null | undefined;
}

export function resolveWidgetCreditsVisible(input: WidgetCreditsVisibilityInput): boolean {
  return !(input.whiteLabel && input.credits?.enabled === false);
}
