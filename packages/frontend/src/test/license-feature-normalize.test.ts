// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { readLicenseFeature } from "@/lib/license-feature-normalize";

describe("readLicenseFeature", () => {
  it("legge un flag booleano", () => {
    expect(readLicenseFeature({ features: { widget_enabled: true } }, "widget_enabled")).toBe(true);
    expect(readLicenseFeature({ features: { widget_enabled: false } }, "widget_enabled")).toBe(
      false,
    );
  });

  it("un flag assente o non booleano non è «spento»: è sconosciuto", () => {
    expect(readLicenseFeature({ features: {} }, "widget_enabled")).toBeNull();
    expect(readLicenseFeature({ features: { widget_enabled: 3 } }, "widget_enabled")).toBeNull();
    expect(
      readLicenseFeature({ features: { widget_enabled: "true" } }, "widget_enabled"),
    ).toBeNull();
  });

  it("un corpo illeggibile è sconosciuto", () => {
    expect(readLicenseFeature(null, "widget_enabled")).toBeNull();
    expect(readLicenseFeature({}, "widget_enabled")).toBeNull();
    expect(readLicenseFeature({ features: [] }, "widget_enabled")).toBeNull();
    expect(readLicenseFeature("x", "widget_enabled")).toBeNull();
  });
});
