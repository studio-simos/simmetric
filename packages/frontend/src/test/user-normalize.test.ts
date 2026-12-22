// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeAdminUser, normalizeAdminUsers } from "@/lib/user-normalize";

const anna = {
  id: "u1",
  username: "anna",
  email: "anna@b.it",
  createdAt: "2026-01-05T10:00:00.000Z",
  roles: [{ id: "r1", name: "Amministratore", isDefault: true }],
  permissions: ["admin:settings", "chat:read"],
  maxSponsoredUsers: null,
};

describe("normalizeAdminUser", () => {
  it("legge un utente con ruoli e permessi", () => {
    expect(normalizeAdminUser(anna)).toEqual({
      id: "u1",
      username: "anna",
      email: "anna@b.it",
      createdAt: "2026-01-05T10:00:00.000Z",
      roles: [{ id: "r1", name: "Amministratore", isDefault: true }],
      permissions: ["admin:settings", "chat:read"],
      maxSponsoredUsers: null,
    });
  });

  it("accetta un tetto intero non negativo, incluso 0", () => {
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: 5 })?.maxSponsoredUsers).toBe(5);
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: 0 })?.maxSponsoredUsers).toBe(0);
  });

  it("collassa a null ogni tetto non valido", () => {
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: null })?.maxSponsoredUsers).toBeNull();
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: -1 })?.maxSponsoredUsers).toBeNull();
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: 1.5 })?.maxSponsoredUsers).toBeNull();
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: "5" })?.maxSponsoredUsers).toBeNull();
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: Number.POSITIVE_INFINITY })?.maxSponsoredUsers).toBeNull();
    expect(normalizeAdminUser({ ...anna, maxSponsoredUsers: Number.NaN })?.maxSponsoredUsers).toBeNull();
    const { maxSponsoredUsers: _absent, ...withoutCeiling } = anna;
    expect(normalizeAdminUser(withoutCeiling)?.maxSponsoredUsers).toBeNull();
  });

  it("scarta gli utenti senza id o senza username", () => {
    expect(normalizeAdminUser({ ...anna, id: "" })).toBeNull();
    expect(normalizeAdminUser({ ...anna, username: "  " })).toBeNull();
    expect(normalizeAdminUsers([anna, { email: "x@y.z" }, null, 7])).toHaveLength(1);
  });

  it("tratta una data di creazione illeggibile come null", () => {
    expect(normalizeAdminUser({ ...anna, createdAt: "non-una-data" })?.createdAt).toBeNull();
    expect(normalizeAdminUser({ ...anna, createdAt: null })?.createdAt).toBeNull();
  });

  it("tratta ruoli e permessi assenti come elenchi vuoti", () => {
    const bare = normalizeAdminUser({ id: "u2", username: "bruno", email: "b@c.it" });
    expect(bare?.roles).toEqual([]);
    expect(bare?.permissions).toEqual([]);
  });
});
