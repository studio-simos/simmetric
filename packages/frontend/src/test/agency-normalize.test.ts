// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeAgencyCeiling,
  normalizeAgencySubUsers,
  normalizeCreatedSubUser,
  normalizeDelegatablePermissions,
  normalizeTempPassword,
} from "@/lib/agency-normalize";

describe("normalizeAgencySubUsers", () => {
  it("legge l'involucro users e conserva le sovvenzioni", () => {
    const rows = normalizeAgencySubUsers({
      users: [
        {
          id: "s1",
          username: "mario",
          email: "m@b.it",
          disabledAt: null,
          mustChangePassword: true,
          createdAt: "2026-11-01T10:00:00.000Z",
          permissions: ["document:upload", 7],
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.permissions).toEqual(["document:upload"]);
    expect(rows[0]?.createdAt).toBe("2026-11-01T10:00:00.000Z");
  });

  it("scarta la riga senza id o username", () => {
    expect(normalizeAgencySubUsers({ users: [{ username: "x" }, { id: "s2" }, null] })).toEqual([]);
  });

  it("tollera un corpo che non è né array né involucro", () => {
    expect(normalizeAgencySubUsers("nope")).toEqual([]);
  });

  it("riporta a null una data illeggibile invece di stamparla", () => {
    const rows = normalizeAgencySubUsers({
      users: [{ id: "s1", username: "mario", email: "m@b.it", createdAt: "non una data" }],
    });
    expect(rows[0]?.createdAt).toBeNull();
  });
});

describe("normalizeAgencyCeiling", () => {
  it("legge i tre numeri", () => {
    expect(normalizeAgencyCeiling({ maxSponsoredUsers: 5, active: 2, remaining: 3 })).toEqual({
      maxSponsoredUsers: 5,
      active: 2,
      remaining: 3,
    });
  });

  it("riporta a zero i valori non numerici e restituisce null su un corpo illeggibile", () => {
    expect(normalizeAgencyCeiling({ maxSponsoredUsers: "5", active: -1, remaining: 1.9 })).toEqual({
      maxSponsoredUsers: 0,
      active: 0,
      remaining: 1,
    });
    expect(normalizeAgencyCeiling(null)).toBeNull();
  });
});

describe("normalizeDelegatablePermissions", () => {
  it("legge l'elenco e scarta le voci non stringa", () => {
    expect(normalizeDelegatablePermissions({ permissions: ["a", 3, "b"] })).toEqual(["a", "b"]);
    expect(normalizeDelegatablePermissions({})).toEqual([]);
  });
});

describe("normalizeCreatedSubUser", () => {
  it("distingue la password generata dalla sua assenza", () => {
    expect(
      normalizeCreatedSubUser({
        user: { id: "s1", username: "mario", email: "m@b.it", mustChangePassword: true },
        generatedPassword: "abc",
      }),
    ).toEqual({
      id: "s1",
      username: "mario",
      email: "m@b.it",
      mustChangePassword: true,
      generatedPassword: "abc",
    });

    expect(
      normalizeCreatedSubUser({
        user: { id: "s1", username: "mario", email: "m@b.it", mustChangePassword: true },
      })?.generatedPassword,
    ).toBeNull();
  });

  it("restituisce null quando manca l'utente", () => {
    expect(normalizeCreatedSubUser({ generatedPassword: "abc" })).toBeNull();
  });
});

describe("normalizeTempPassword", () => {
  it("restituisce la password o null", () => {
    expect(normalizeTempPassword({ tempPassword: "xyz" })).toBe("xyz");
    expect(normalizeTempPassword({})).toBeNull();
  });
});
