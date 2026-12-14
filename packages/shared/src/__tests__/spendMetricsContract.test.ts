// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 268 (SPEND-VERIFY-02, D-05/D-18) — the spend metric contract pin and
 * the doc↔constants parity guard.
 *
 * The typed vocabulary in `../constants/spend` is the machine truth; the
 * operator-facing `docs/SPEND_METRICS.md` is its human mirror. The parity
 * assertions below make deleting or renaming a token on either side a red
 * build, so a prose edit cannot silently redefine what the cross-check
 * compares (D-05, T-268-07).
 */
import * as fs from "fs";
import * as path from "path";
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

  it("scopes image/OCR/ingest rows to Group B, never a sixth surface (D-07/D-18)", () => {
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("image/OCR/ingest rows");
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("non-conversation spend");
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("not a sixth surface");
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("Group B");
    expect(SPEND_NON_CONVERSATION_NOTE).toContain("orphanRows.chatless");
  });
});

/**
 * From `packages/shared/src/__tests__` the repository root is four parent
 * segments up; the doc is read as text so the guard needs no import of the
 * shared barrel and cannot pass by accident through a build artifact.
 */
const SPEND_DOC_PATH = path.resolve(__dirname, "../../../../docs/SPEND_METRICS.md");
const spendDoc = fs.readFileSync(SPEND_DOC_PATH, "utf-8");

describe("spend metric contract — docs/SPEND_METRICS.md parity (D-05)", () => {
  it("names every one of the five spend surfaces verbatim", () => {
    for (const source of SPEND_SOURCES) {
      expect(spendDoc).toContain(source);
    }
  });

  it("names every equality-group member and the containment source verbatim", () => {
    for (const source of SPEND_CONVERSATION_LINKED_GROUP) {
      expect(spendDoc).toContain(source);
    }
    for (const source of SPEND_ALL_PRICED_GROUP) {
      expect(spendDoc).toContain(source);
    }
    expect(spendDoc).toContain(SPEND_CONTAINMENT_SOURCE);
    expect(spendDoc).toContain(SPEND_COMPARISON_POPULATION);
  });

  it("states the one-cent tolerance verbatim", () => {
    expect(spendDoc).toContain(`${SPEND_TOLERANCE_CENTS} cent`);
  });

  it("names every report bucket and every orphan bucket key verbatim", () => {
    for (const bucket of SPEND_REPORT_BUCKETS) {
      expect(spendDoc).toContain(bucket);
    }
    for (const bucket of SPEND_ORPHAN_BUCKETS) {
      expect(spendDoc).toContain(bucket);
    }
  });

  it("states the null rule and the N/A i18n key", () => {
    expect(spendDoc).toContain(SPEND_NULL_RULE);
    expect(spendDoc).toContain(SPEND_DISPLAY_POLICY.notAvailableKey);
  });

  it("restates the Decision C display policy values", () => {
    expect(spendDoc).toContain("2 decimals by default, 4 below 1 cent");
    expect(spendDoc).toContain(String(SPEND_DISPLAY_POLICY.subCentThreshold));
    expect(spendDoc).toContain("<0,0001");
  });

  it("repeats the non-conversation note verbatim (D-07)", () => {
    expect(spendDoc).toContain(SPEND_NON_CONVERSATION_NOTE);
  });
});
