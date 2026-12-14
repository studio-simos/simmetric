// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 268 (SPEND-VERIFY-01/04, D-01/D-03/D-18) — unit pin for the pure
 * five-source comparator. No database, no app boot: a fixture with a planted
 * delta must make the comparator disagree, and the one-cent boundary must be
 * exact at six decimal places.
 */

export {};

interface DeltaRow {
  currency: string;
  values?: Record<string, number>;
  deltaMicros: number;
  deltaCents: number;
  verdict: "OK" | "MISMATCH";
}

interface ContainmentRow {
  currency: string;
  widgetConnector: number;
  ledger: number;
  deltaMicros: number;
  deltaCents: number;
  verdict: "OK" | "MISMATCH";
}

interface MatrixResult {
  groupA: DeltaRow[];
  groupB: DeltaRow[];
  containment: ContainmentRow[];
  exitCode: 0 | 1;
}

const { toMicros, compareSpendSources } = require("../../scripts/lib/cost-source-matrix.cjs") as {
  toMicros: (value: string | number | null | undefined) => number | null;
  compareSpendSources: (
    totals: Record<string, Record<string, string | number>>,
    options?: { toleranceCents?: number },
  ) => MatrixResult;
};

type Totals = Record<string, Record<string, string | number>>;

function balancedTotals(overrides: Partial<Totals> = {}): Totals {
  return {
    ledgerA: { USD: "10.000000" },
    chipA: { USD: "10.000000" },
    panelA: { USD: "10.000000" },
    rollupA: { USD: "10.000000" },
    ledgerB: { USD: "10.000000" },
    panelB: { USD: "10.000000" },
    rollupB: { USD: "10.000000" },
    widgetConnector: { USD: "4.000000" },
    ...overrides,
  };
}

function usd(rows: DeltaRow[]): DeltaRow {
  const row = rows.find((candidate) => candidate.currency === "USD");
  expect(row).toBeDefined();
  return row as DeltaRow;
}

describe("cost source matrix — integer-micros comparator", () => {
  it("parses decimal amounts into exact integer micros", () => {
    expect(toMicros("10.010001")).toBe(10010001);
    expect(toMicros(1.5)).toBe(1500000);
    expect(toMicros("10")).toBe(10000000);
    expect(toMicros("-0.000001")).toBe(-1);
    expect(toMicros(null)).toBeNull();
  });

  it("accepts a one-cent delta and rejects one micro-unit beyond it", () => {
    const atBoundary = compareSpendSources(
      balancedTotals({ chipA: { USD: "10.010000" } }),
    );
    expect(usd(atBoundary.groupA).verdict).toBe("OK");
    expect(usd(atBoundary.groupA).deltaMicros).toBe(10000);
    expect(atBoundary.exitCode).toBe(0);

    const pastBoundary = compareSpendSources(
      balancedTotals({ chipA: { USD: "10.010001" } }),
    );
    expect(usd(pastBoundary.groupA).verdict).toBe("MISMATCH");
    expect(usd(pastBoundary.groupA).deltaMicros).toBe(10001);
    expect(pastBoundary.exitCode).toBe(1);
  });

  it("flags a widget/connector total above the conversation-linked ledger total", () => {
    const breach = compareSpendSources(
      balancedTotals({ widgetConnector: { USD: "10.010001" } }),
    );
    expect(breach.containment).toHaveLength(1);
    const breachRow = breach.containment[0] as ContainmentRow;
    expect(breachRow.verdict).toBe("MISMATCH");
    expect(breachRow.deltaMicros).toBe(10001);
    expect(breach.exitCode).toBe(1);

    // Equal to the ledger, or exactly one cent over, is contained.
    const contained = compareSpendSources(
      balancedTotals({ widgetConnector: { USD: "10.010000" } }),
    );
    expect((contained.containment[0] as ContainmentRow).verdict).toBe("OK");
    expect(contained.exitCode).toBe(0);
  });

  it("isolates a USD mismatch without marking EUR and never sums currencies", () => {
    const result = compareSpendSources(
      balancedTotals({
        ledgerA: { USD: "1.000000", EUR: "2.000000" },
        chipA: { USD: "2.000000", EUR: "2.000000" },
        panelA: { USD: "1.000000", EUR: "2.000000" },
        rollupA: { USD: "1.000000", EUR: "2.000000" },
      }),
    );

    expect(usd(result.groupA).verdict).toBe("MISMATCH");
    const eur = result.groupA.find((row) => row.currency === "EUR");
    expect(eur?.verdict).toBe("OK");
    // One row per currency, not one blended total.
    expect(result.groupA).toHaveLength(2);
    expect(result.exitCode).toBe(1);
  });

  it("returns an exit verdict of 1 on a groupB-only mismatch and 0 when all agree", () => {
    expect(compareSpendSources(balancedTotals()).exitCode).toBe(0);

    const groupBMiss = compareSpendSources(
      balancedTotals({ panelB: { USD: "9.000000" } }),
    );
    expect(usd(groupBMiss.groupB).verdict).toBe("MISMATCH");
    expect(usd(groupBMiss.groupA).verdict).toBe("OK");
    expect(groupBMiss.exitCode).toBe(1);
  });
});
