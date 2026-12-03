// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeWidgetUsers } from "@/lib/widget-user-normalize";

describe("normalizeWidgetUsers", () => {
  it("legge id e username e ignora il resto", () => {
    expect(
      normalizeWidgetUsers([
        {
          id: "u1",
          username: "anna",
          firstName: "Anna",
          lastName: "Rossi",
          avatar: null,
          email: "a@b.it",
        },
      ]),
    ).toEqual([{ id: "u1", username: "anna" }]);
  });

  it("omette le righe senza id o username", () => {
    expect(
      normalizeWidgetUsers([
        { id: "u1", username: "anna" },
        { id: "", username: "bob" },
        { id: "u2", username: "" },
        { id: "u3" },
        null,
      ]),
    ).toEqual([{ id: "u1", username: "anna" }]);
  });

  it("una risposta che non è un array è illeggibile", () => {
    expect(normalizeWidgetUsers({ users: [] })).toBeNull();
    expect(normalizeWidgetUsers(null)).toBeNull();
  });
});
