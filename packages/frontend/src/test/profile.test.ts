// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { getDisplayName } from "@/lib/profile";

describe("getDisplayName", () => {
  it("joins first and last name", () =>
    expect(getDisplayName({ firstName: "Ada", lastName: "Lovelace", username: "ada" })).toBe(
      "Ada Lovelace",
    ));

  it("falls back to the username", () =>
    expect(getDisplayName({ firstName: null, lastName: null, username: "ada" })).toBe("ada"));

  it("falls back to a generic label", () => expect(getDisplayName({})).toBe("Utente"));
});
