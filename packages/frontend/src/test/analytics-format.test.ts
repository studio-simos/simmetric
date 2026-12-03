// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { describe, expect, it } from "vitest";

import { formatAnalyticsDate, formatRate, formatTokens } from "@/lib/analytics-format";

describe("analytics formatting", () => {
  it("formatta token e percentuali nella lingua attiva", () => {
    expect(formatTokens(1234, "it")).toMatch(/1[.\s]?234/);
    expect(formatRate(0.426, "it")).toBe("42,6%");
    expect(formatRate(0.426, "en")).toBe("42.6%");
  });

  it("formatta una data ISO senza spostarla di fuso", () => {
    expect(formatAnalyticsDate("2026-11-03", "it")).toContain("3");
    // Parsing through `new Date("2026-01-01")` would land on 31 December in
    // negative-offset time zones: the local-date construction must not.
    expect(formatAnalyticsDate("2026-01-01", "en")).toMatch(/Jan/);
    expect(formatAnalyticsDate("2026-01-01", "en")).toContain("1");
  });

  it("lascia intatta una data che non sa leggere", () => {
    expect(formatAnalyticsDate("non-una-data", "it")).toBe("non-una-data");
    expect(formatAnalyticsDate("2026-02-31", "it")).toBe("2026-02-31");
  });
});
