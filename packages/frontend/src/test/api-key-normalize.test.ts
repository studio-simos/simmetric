// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeApiKeys, normalizeCreatedApiKey } from "@/lib/api-key-normalize";

describe("normalizeApiKeys", () => {
  it("legge l'elenco e conserva il prefisso", () => {
    const keys = normalizeApiKeys([
      {
        id: "k1",
        name: "Script notturno",
        prefix: "sk_live_ab",
        createdBy: "u1",
        lastUsed: null,
        expiresAt: "2026-12-01T00:00:00.000Z",
        createdAt: "2026-11-01T10:00:00.000Z",
      },
    ]);

    expect(keys).toEqual([
      {
        id: "k1",
        name: "Script notturno",
        prefix: "sk_live_ab",
        createdAt: "2026-11-01T10:00:00.000Z",
        lastUsed: null,
        expiresAt: "2026-12-01T00:00:00.000Z",
      },
    ]);
  });

  it("scarta la riga senza id o nome", () => {
    expect(normalizeApiKeys([{ name: "x" }, { id: "k2" }, null])).toEqual([]);
  });

  it("una data illeggibile diventa null", () => {
    const keys = normalizeApiKeys([
      { id: "k1", name: "n", createdAt: "non una data", lastUsed: "nemmeno" },
    ]);
    expect(keys[0]?.createdAt).toBeNull();
    expect(keys[0]?.lastUsed).toBeNull();
  });

  it("un corpo che non è un array non è un elenco", () => {
    expect(normalizeApiKeys({ keys: [] })).toEqual([]);
  });
});

describe("normalizeCreatedApiKey", () => {
  it("legge la chiave in chiaro", () => {
    expect(
      normalizeCreatedApiKey({
        id: "k1",
        name: "n",
        key: "sk_live_segreta",
        expiresAt: null,
        createdAt: "2026-11-01T10:00:00.000Z",
      }),
    ).toEqual({ id: "k1", name: "n", key: "sk_live_segreta", expiresAt: null });
  });

  it("senza id o senza chiave non è una creazione leggibile", () => {
    expect(normalizeCreatedApiKey({ name: "n", key: "k" })).toBeNull();
    expect(normalizeCreatedApiKey({ id: "k1", name: "n" })).toBeNull();
  });
});
