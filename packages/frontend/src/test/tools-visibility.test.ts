// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { isToolVisible } from "@/lib/tools";

const item = {
  slug: "analytics",
  labelKey: "a",
  descriptionKey: "b",
  icon: (() => null) as never,
  menuSection: "analytics",
  permission: "analytics:read",
};

describe("isToolVisible", () => {
  it("mostra la card quando sezione e permesso sono concessi", () => {
    expect(isToolVisible(item, ["analytics"], ["analytics:read"])).toBe(true);
  });

  it("la nasconde quando manca la sezione o il permesso", () => {
    expect(isToolVisible(item, ["chat"], ["analytics:read"])).toBe(false);
    expect(isToolVisible(item, ["analytics"], [])).toBe(false);
  });

  it("non nasconde nulla quando il dato è sconosciuto", () => {
    expect(isToolVisible(item, undefined, undefined)).toBe(true);
  });

  it("un corpo non-array è sconosciuto: la card resta visibile e non lancia", () => {
    // A readable 200 body is not validated by `apiGet`: `{}`, `null` and a
    // string would each make `.includes` throw or answer about characters.
    for (const body of [{}, null, "analytics"] as const) {
      expect(() => isToolVisible(item, body, body)).not.toThrow();
      expect(isToolVisible(item, body, body)).toBe(true);
    }
  });

  it("una card con feature è nascosta solo su una risposta positiva di feature assente", () => {
    // Phase 264 (D-24): the tri-state licence answer. `true`/absent/unknown
    // (`null`) keep the card; only `false` hides it.
    const featured = { ...item, feature: "image_generation" };
    expect(
      isToolVisible(featured, ["analytics"], ["analytics:read"], {
        image_generation: true,
      }),
    ).toBe(true);
    expect(
      isToolVisible(featured, ["analytics"], ["analytics:read"], {}),
    ).toBe(true);
    expect(
      isToolVisible(featured, ["analytics"], ["analytics:read"], {
        image_generation: null,
      }),
    ).toBe(true);
    expect(isToolVisible(featured, ["analytics"], ["analytics:read"])).toBe(true);
    expect(
      isToolVisible(featured, ["analytics"], ["analytics:read"], {
        image_generation: false,
      }),
    ).toBe(false);
    // An unreadable features payload is unknown, never a denial.
    expect(isToolVisible(featured, ["analytics"], ["analytics:read"], null)).toBe(true);
    expect(isToolVisible(featured, ["analytics"], ["analytics:read"], [])).toBe(true);
  });

  it("le card senza sezione restano sempre visibili", () => {
    expect(
      isToolVisible(
        { slug: "chat", labelKey: "a", descriptionKey: "b", icon: (() => null) as never },
        [],
        [],
      ),
    ).toBe(true);
  });
});
