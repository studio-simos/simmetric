// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 277 (RBAC-06 / D-07) — pinned truth table for the pure widget
 * credits-visibility resolver.
 *
 *   Community   (whiteLabel=false) → ALWAYS visible (true), every credits shape
 *   Enterprise  (whiteLabel=true)  → hidden (false) ONLY when credits.enabled
 *                                    === false; null/absent/malformed stay true
 */
import { resolveWidgetCreditsVisible } from "../services/widgetCreditsService";

describe("resolveWidgetCreditsVisible — pinned truth table (RBAC-06 / D-07)", () => {
  describe("Community (whiteLabel=false) always shows credits", () => {
    it.each([
      ["credits.enabled false", { enabled: false }],
      ["credits.enabled true", { enabled: true }],
      ["credits.enabled null", { enabled: null }],
      ["credits.enabled undefined", { enabled: undefined }],
      ["absent credits.enabled", {}],
      ["credits null", null],
      ["credits undefined", undefined],
    ] as const)("returns true for %s", (_label, credits) => {
      expect(resolveWidgetCreditsVisible({ whiteLabel: false, credits })).toBe(true);
    });
  });

  describe("Enterprise (whiteLabel=true) hides credits only when credits.enabled === false", () => {
    it("returns false when credits.enabled is false", () => {
      expect(
        resolveWidgetCreditsVisible({ whiteLabel: true, credits: { enabled: false } }),
      ).toBe(false);
    });

    it.each([
      ["credits.enabled true", { enabled: true }],
      ["credits.enabled null", { enabled: null }],
      ["credits.enabled undefined", { enabled: undefined }],
      ["absent credits.enabled", {}],
      ["credits null", null],
      ["credits undefined", undefined],
    ] as const)("returns true for %s", (_label, credits) => {
      expect(resolveWidgetCreditsVisible({ whiteLabel: true, credits })).toBe(true);
    });
  });

  describe("Edge empty — malformed credits objects stay visible", () => {
    it.each([
      ["empty object", {}],
      ["array", []],
      ["string", "garbage"],
      ["number", 0],
    ] as const)("returns true for Enterprise with %s", (_label, credits) => {
      expect(
        resolveWidgetCreditsVisible({
          whiteLabel: true,
          credits: credits as unknown as { enabled?: unknown } | null,
        }),
      ).toBe(true);
    });
  });
});
