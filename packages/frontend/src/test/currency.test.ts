// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";
import { formatCurrencyAmount } from "@/lib/currency";

describe("formatCurrencyAmount", () => {
  it("formats with at least two decimals", () => {
    expect(formatCurrencyAmount(5, "USD")).toMatch(/5[.,]00/);
  });

  it("keeps up to six decimals for sub-cent amounts", () => {
    expect(formatCurrencyAmount(0.000015, "USD")).toMatch(/0[.,]000015/);
  });

  it("rounds beyond six decimals", () => {
    expect(formatCurrencyAmount(1.2345678, "USD")).toMatch(/1[.,]234568/);
  });

  it("falls back for an unknown currency code", () => {
    expect(formatCurrencyAmount(0.000015, "INVALID")).toBe("0.000015 INVALID");
  });
});
