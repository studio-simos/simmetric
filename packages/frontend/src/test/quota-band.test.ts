// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { QUOTA_BAND_CLASS, quotaBand } from "@/lib/quota-band";

describe("quotaBand", () => {
  it("senza limite non c'è una fascia da colorare", () => {
    expect(quotaBand(10, null)).toBe("none");
    expect(quotaBand(10, 0)).toBe("none");
  });

  it("sotto l'80% è success", () => {
    expect(quotaBand(79, 100)).toBe("success");
    expect(quotaBand(0, 100)).toBe("success");
  });

  it("dall'80% al 100% è warning", () => {
    expect(quotaBand(80, 100)).toBe("warning");
    expect(quotaBand(100, 100)).toBe("warning");
  });

  it("oltre il 100% è destructive", () => {
    expect(quotaBand(101, 100)).toBe("destructive");
  });

  it("ogni fascia ha una classe testuale", () => {
    for (const band of ["success", "warning", "destructive", "none"] as const) {
      expect(QUOTA_BAND_CLASS[band]).toBeTruthy();
    }
  });
});
