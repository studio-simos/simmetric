// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 268 (SPEND-VERIFY-02, D-05/D-18) — the spend metric contract pin and
 * the doc↔constants parity guard (Task 2 extends this file with the doc read).
 *
 * The typed vocabulary in `../constants/spend` is the machine truth; the
 * operator-facing `docs/SPEND_METRICS.md` is its human mirror. The parity
 * assertions below make deleting or renaming a token on either side a red
 * build, so a prose edit cannot silently redefine what the cross-check
 * compares (D-05, T-268-07).
 */
import {
  SPEND_SOURCES,
  SPEND_CONVERSATION_LINKED_GROUP,
  SPEND_ALL_PRICED_GROUP,
  SPEND_CONTAINMENT_SOURCE,
  SPEND_COMPARISON_POPULATION,
  SPEND_TOLERANCE_CENTS,
  SPEND_NULL_RULE,
  SPEND_DISPLAY_POLICY,
  SPEND_REPORT_BUCKETS,
  SPEND_ORPHAN_BUCKETS,
  SPEND_NON_CONVERSATION_NOTE,
} from "../constants/spend";

describe("spend metric contract — typed vocabulary", () => {
  it("names exactly the five spend surfaces, in their fixed order", () => {
    expect(SPEND_SOURCES).toEqual(["ledger", "chip", "panel", "rollup", "widget-connector"]);
    expect(SPEND_SOURCES).toHaveLength(5);
  });

  it("splits the equality groups and the containment relation per D-18", () => {
    expect(SPEND_CONVERSATION_LINKED_GROUP).toEqual(["ledger", "chip", "panel", "rollup"]);
    expect(SPEND_ALL_PRICED_GROUP).toEqual(["ledger", "panel", "rollup"]);
    expect(SPEND_CONTAINMENT_SOURCE).toBe("widget-connector");
    expect(SPEND_COMPARISON_POPULATION).toBe("conversation-linked");
  });

  it("pins the one-cent per-pair per-currency tolerance (D-03)", () => {
    expect(SPEND_TOLERANCE_CENTS).toBe(1);
  });

  it("carries the Decision C display policy (D-08/D-19)", () => {
    expect(SPEND_DISPLAY_POLICY.defaultFractionDigits).toBe(2);
    expect(SPEND_DISPLAY_POLICY.subCentFractionDigits).toBe(4);
    expect(SPEND_DISPLAY_POLICY.subCentThreshold).toBe(0.01);
    expect(SPEND_DISPLAY_POLICY.notAvailableKey).toBe("common.notAvailable");
  });

  it("states the null-is-N/A rule without a zero fallback (D-05/D-17)", () => {
    expect(SPEND_NULL_RULE).toContain("null = N/A");
    expect(SPEND_NULL_RULE).toContain("excluded from totals");
    expect(SPEND_NULL_RULE).toContain("reported in buckets");
    expect(SPEND_NULL_RULE).toContain("never converted to zero");
    expect(SPEND_NULL_RULE).toContain("never FX-converted");
  });

  it("exports the report and orphan bucket names as closed tuples", () => {
    expect(SPEND_REPORT_BUCKETS).toEqual(["unpricedRows", "nullCurrencyRows", "orphanRows"]);
    expect(SPEND_ORPHAN_BUCKETS).toEqual([
      "chatless",
      "danglingChat",
      "softDeletedChat",
      "softDeletedMessage",
    ]);
  });

  it("keeps image/OCR/ingest rows outside the cross-check (D-07)", () => {
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("image/OCR/ingest rows");
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("non-conversation spend");
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("outside the five-surface cross-check");
  });
});
