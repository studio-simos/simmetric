// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Unit tests for formatSpendAmount — the single shared Decision C formatter
 * (SPEND-VERIFY-03, D-08/D-10/D-19).
 *
 * Pinned behaviour:
 * - 2 decimals by default, 4 below one cent.
 * - 0.009999 renders at four decimals (0.0100), not as a rounded cent.
 * - A positive value that vanishes at four decimals gets the `<0.0001` floor.
 * - Zero is an ordinary amount; negatives keep the precision rule and never
 *   receive the floor.
 * - A malformed currency falls back to the plain number plus the code.
 * - Every unavailable input (null, undefined, NaN, missing/empty currency)
 *   returns null so the caller renders the translated N/A key.
 *
 * A non-default locale (en-US here) is passed explicitly so the assertions do
 * not depend on the runner's machine locale.
 */
import { formatSpendAmount } from "../utils/formatSpend";
import { SPEND_DISPLAY_POLICY } from "../constants/spend";

describe("formatSpendAmount", () => {
  const enUS = { locale: "en-US" };

  it("renders the default precision: two decimals", () => {
    expect(formatSpendAmount(5, "USD", enUS)).toBe("$5.00");
  });

  it("renders four decimals below one cent", () => {
    expect(formatSpendAmount(0.0011, "USD", enUS)).toBe("$0.0011");
  });

  it("keeps four decimals when a sub-cent value rounds up to a cent (0.009999 -> 0.0100)", () => {
    expect(formatSpendAmount(0.009999, "USD", enUS)).toBe("$0.0100");
  });

  it("renders the honesty floor for a positive value that rounds to zero at four decimals", () => {
    const rendered = formatSpendAmount(0.000015, "USD", enUS);
    expect(rendered).toBe("<$0.0001");
    expect(rendered).toContain("0.0001");
    expect(rendered).toContain("$");
  });

  it("renders exact zero as an ordinary zero amount, never N/A and never a floor", () => {
    const rendered = formatSpendAmount(0, "USD", enUS);
    expect(rendered).toBe("$0.00");
    expect(rendered).not.toContain("<");
  });

  it("keeps the precision rule for negative amounts and never applies the floor", () => {
    expect(formatSpendAmount(-0.0011, "USD", enUS)).toBe("-$0.0011");
    const micro = formatSpendAmount(-0.000015, "USD", enUS);
    expect(micro).toBe("-$0.0000");
    expect(micro).not.toContain("<");
  });

  it("formats in the requested locale", () => {
    const rendered = formatSpendAmount(0.0011, "EUR", { locale: "it-IT" });
    expect(rendered).toContain("0,0011");
    expect(rendered).toContain("€");
  });

  it("falls back to the plain number plus the code for a malformed currency, preserving the floor", () => {
    expect(formatSpendAmount(0.0011, "ZZ", enUS)).toBe("0.0011 ZZ");
    expect(formatSpendAmount(0.000015, "ZZ", enUS)).toBe("<0.0001 ZZ");
  });

  it("returns null for every unavailable input", () => {
    expect(formatSpendAmount(null, "USD", enUS)).toBeNull();
    expect(formatSpendAmount(undefined, "USD", enUS)).toBeNull();
    expect(formatSpendAmount(Number.NaN, "USD", enUS)).toBeNull();
    expect(formatSpendAmount(5, null, enUS)).toBeNull();
    expect(formatSpendAmount(5, undefined, enUS)).toBeNull();
    expect(formatSpendAmount(5, "", enUS)).toBeNull();
    expect(formatSpendAmount(5, "   ", enUS)).toBeNull();
  });

  it("never converts currency: the amount stays in its own currency", () => {
    expect(formatSpendAmount(5, "EUR", enUS)).toBe("€5.00");
    expect(formatSpendAmount(5, "JPY", enUS)).toBe("¥5.00");
  });

  it("takes its digit counts from SPEND_DISPLAY_POLICY", () => {
    const twoDigits = formatSpendAmount(5, "USD", enUS);
    const fourDigits = formatSpendAmount(0.0011, "USD", enUS);
    expect(twoDigits?.split(".")[1]?.length).toBe(SPEND_DISPLAY_POLICY.defaultFractionDigits);
    expect(fourDigits?.split(".")[1]?.length).toBe(SPEND_DISPLAY_POLICY.subCentFractionDigits);
  });
});
