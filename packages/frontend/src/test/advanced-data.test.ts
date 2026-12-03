// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";
import { applyMarkup, num, testPattern } from "@/lib/advanced-data";

describe("advanced helpers", () => {
  it("applies 20% markup", () => expect(applyMarkup(100, 20, 0)).toBe(120));
  it("adds flat fee per request", () => expect(applyMarkup(10, 0, 0.5, 4)).toBe(12));
  it("formats euro decimals", () => expect(num(718.357, 4)).toBe("718,3570"));
  it("tests a regex literal", () =>
    expect(testPattern("/\\bPR-\\d{3}\\b/g", "vedi PR-123 e PR-9")).toEqual(["PR-123"]));
  it("flags invalid regex", () => expect(testPattern("/(/g", "x")).toBeNull());
});
