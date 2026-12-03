// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeDlpBackfill, normalizeDlpEvalResult } from "@/lib/dlp-eval-normalize";

const FULL = {
  noRun: false,
  passed: true,
  fpRate: 0.012,
  totalChecks: 120,
  perClass: [
    { entityClass: "GOV_ID", detected: 40, expected: 40, falsePositives: 0 },
    { entityClass: "FINANCIAL", detected: 80, expected: 80, falsePositives: 1 },
  ],
  lastRun: "2026-11-04T09:00:00.000Z",
  nerMode: "stub",
};

describe("normalizeDlpEvalResult", () => {
  it("legge il braccio no-run", () => {
    expect(normalizeDlpEvalResult({ noRun: true, passed: false })).toEqual({
      noRun: true,
      passed: false,
    });
  });

  it("legge il risultato completo con le righe per classe", () => {
    expect(normalizeDlpEvalResult(FULL)).toEqual(FULL);
  });

  it("tratta noRun assente come false", () => {
    const { noRun: _noRun, ...withoutNoRun } = FULL;
    void _noRun;
    expect(normalizeDlpEvalResult(withoutNoRun)).toMatchObject({ passed: true, fpRate: 0.012 });
  });

  it("omette le righe per classe malformate", () => {
    const result = normalizeDlpEvalResult({
      ...FULL,
      perClass: [FULL.perClass[0], { entityClass: "" }, null, { entityClass: "X", detected: -1 }],
    });
    expect(result?.noRun).toBe(false);
    expect(result?.noRun === false ? result.perClass : []).toHaveLength(1);
  });

  it("rifiuta i risultati incoerenti", () => {
    expect(normalizeDlpEvalResult({ noRun: true, passed: true })).toBeNull();
    expect(normalizeDlpEvalResult({ ...FULL, passed: "yes" })).toBeNull();
    expect(normalizeDlpEvalResult({ ...FULL, fpRate: -0.1 })).toBeNull();
    expect(normalizeDlpEvalResult({ ...FULL, totalChecks: 1.5 })).toBeNull();
    expect(normalizeDlpEvalResult({ ...FULL, perClass: "x" })).toBeNull();
    expect(normalizeDlpEvalResult({ ...FULL, lastRun: "" })).toBeNull();
    expect(normalizeDlpEvalResult({ ...FULL, nerMode: "magic" })).toBeNull();
    expect(normalizeDlpEvalResult(null)).toBeNull();
  });
});

describe("normalizeDlpBackfill", () => {
  it("legge i conteggi e conta la lista errori grezza", () => {
    expect(
      normalizeDlpBackfill({
        enqueued: 3,
        skipped: 1,
        totalEligible: 4,
        errors: ["x", 7],
      }),
    ).toEqual({ enqueued: 3, skipped: 1, totalEligible: 4, errorCount: 2 });
  });

  it("rifiuta conteggi non interi o una lista errori non array", () => {
    expect(
      normalizeDlpBackfill({ enqueued: -1, skipped: 0, totalEligible: 0, errors: [] }),
    ).toBeNull();
    expect(
      normalizeDlpBackfill({ enqueued: 1, skipped: 0, totalEligible: 1, errors: "x" }),
    ).toBeNull();
    expect(normalizeDlpBackfill({})).toBeNull();
  });
});
