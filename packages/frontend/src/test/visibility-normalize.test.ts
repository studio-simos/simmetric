// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeRoleVisibility } from "@/lib/visibility-normalize";
import { SETTINGS_SUBSECTIONS, SETTINGS_TAB_KEYS } from "@/lib/visibility-types";

describe("normalizeRoleVisibility", () => {
  it("legge le sezioni con la loro provenienza", () => {
    expect(
      normalizeRoleVisibility({
        sections: [
          { sectionKey: "chat", visible: false, source: "override", canModify: false },
          {
            sectionKey: "security",
            visible: true,
            source: "default",
            canModify: true,
            parentTab: "security",
          },
        ],
      }),
    ).toEqual([
      {
        sectionKey: "chat",
        visible: false,
        source: "override",
        canModify: false,
        parentTab: null,
      },
      {
        sectionKey: "security",
        visible: true,
        source: "default",
        canModify: true,
        parentTab: "security",
      },
    ]);
  });

  it("tratta parentTab assente come null", () => {
    const rows = normalizeRoleVisibility({
      sections: [{ sectionKey: "chat", visible: true }],
    });
    expect(rows?.[0]?.parentTab).toBeNull();
  });

  it("scarta le voci senza sectionKey", () => {
    const rows = normalizeRoleVisibility({
      sections: [{ sectionKey: "chat", visible: true }, { visible: true }, null, 3],
    });
    expect(rows).toHaveLength(1);
  });

  it("restituisce null quando sections non è un elenco", () => {
    expect(normalizeRoleVisibility({})).toBeNull();
    expect(normalizeRoleVisibility(null)).toBeNull();
    expect(normalizeRoleVisibility({ sections: "no" })).toBeNull();
  });

  it("conosce le sei schede e il padre di ogni sottosezione", () => {
    expect(SETTINGS_TAB_KEYS).toHaveLength(6);
    expect(SETTINGS_SUBSECTIONS).toHaveLength(39);
    const tabs = new Set<string>(SETTINGS_TAB_KEYS);
    for (const sub of SETTINGS_SUBSECTIONS) {
      expect(tabs.has(sub.parent)).toBe(true);
    }
  });
});
