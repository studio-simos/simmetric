// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { MENU_SECTIONS, PERMISSION_NAMES } from "@simmetric-chat/shared/constants/permissions";
import { PERMISSION_GROUPS } from "@/lib/permission-groups";
import { normalizeRole, normalizeRoles } from "@/lib/role-normalize";

const raw = {
  id: "r1",
  name: "Editor",
  description: "Può scrivere",
  isDefault: false,
  permissions: ["chat:read", "chat:write"],
  menuSections: ["chat", "documents"],
};

describe("normalizeRoles", () => {
  it("legge un ruolo con permessi e voci di menu", () => {
    const [role] = normalizeRoles([raw]);
    expect(role?.name).toBe("Editor");
    expect(role?.description).toBe("Può scrivere");
    expect(role?.permissions).toEqual(["chat:read", "chat:write"]);
    expect(role?.menuSections).toEqual(["chat", "documents"]);
    expect(role?.isDefault).toBe(false);
  });

  it("scarta i ruoli senza id o senza nome", () => {
    const roles = normalizeRoles([{ name: "senza id" }, { id: "r2" }, raw]);
    expect(roles.map((role) => role.id)).toEqual(["r1"]);
  });

  it("conserva i permessi che il client non conosce", () => {
    const [role] = normalizeRoles([
      {
        ...raw,
        permissions: ["chat:read", "futuro:permesso"],
        menuSections: ["chat", "futuroMenu"],
      },
    ]);
    expect(role?.permissions).toEqual(["chat:read", "futuro:permesso"]);
    expect(role?.menuSections).toEqual(["chat", "futuroMenu"]);
  });

  it("tratta descrizione assente come null", () => {
    const [role] = normalizeRoles([{ id: "r1", name: "X" }]);
    expect(role?.description).toBeNull();
    expect(role?.permissions).toEqual([]);
    expect(role?.menuSections).toEqual([]);
  });

  it("rifiuta una risposta che non è un elenco", () => {
    expect(normalizeRoles(null)).toEqual([]);
    expect(normalizeRole({ name: "senza id" })).toBeNull();
  });
});

describe("vocabolari", () => {
  it("ogni permesso noto compare in un solo gruppo", () => {
    const seen = new Set<string>();
    for (const group of PERMISSION_GROUPS) {
      for (const permission of group.permissions) {
        expect(seen.has(permission)).toBe(false);
        seen.add(permission);
      }
    }
  });

  it("i gruppi coprono tutti i 49 permessi", () => {
    const grouped = PERMISSION_GROUPS.flatMap((group) => group.permissions);
    expect(PERMISSION_NAMES).toHaveLength(49);
    expect(grouped).toHaveLength(49);
    expect([...grouped].sort()).toEqual([...PERMISSION_NAMES].sort());
  });

  it("conosce i permessi di registro, analytics, widget, privacy e web studio", () => {
    for (const name of [
      "eventlog:read",
      "analytics:read",
      "widget:manage",
      "privacy:ledger:read",
      "webstudio:read",
      "webstudio:write",
      "image:generate",
    ]) {
      expect(PERMISSION_NAMES).toContain(name);
    }
  });

  it("conosce le 16 voci di menu", () => {
    expect(MENU_SECTIONS).toHaveLength(16);
    expect(MENU_SECTIONS).toContain("knowledgeBase");
  });
});
