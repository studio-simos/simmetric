// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeProviderKeySave,
  normalizeProviderKeys,
  normalizeVerifyResult,
  validateApiKey,
} from "@/lib/provider-key-normalize";

describe("normalizeProviderKeys", () => {
  it("legge la busta {keys} e anche un array nudo", () => {
    const row = { providerId: "p1", maskedKey: "sk-1****abcd", updatedAt: "2026-01-01T00:00:00Z" };
    expect(normalizeProviderKeys({ keys: [row] })).toEqual([
      { providerId: "p1", maskedKey: "sk-1****abcd", updatedAt: "2026-01-01T00:00:00Z" },
    ]);
    expect(normalizeProviderKeys([row])).toHaveLength(1);
  });

  it("scarta una riga senza providerId: non si può revocare ciò che non si sa nominare", () => {
    expect(normalizeProviderKeys({ keys: [{ maskedKey: "x" }, { providerId: "" }] })).toEqual([]);
  });

  it("una maschera assente o malformata diventa null, non una stringa inventata", () => {
    const keys = normalizeProviderKeys({
      keys: [{ providerId: "p1" }, { providerId: "p2", maskedKey: 42 }],
    });
    expect(keys.map((k) => k.maskedKey)).toEqual([null, null]);
  });

  it("una data illeggibile diventa null", () => {
    expect(
      normalizeProviderKeys({ keys: [{ providerId: "p1", updatedAt: "ieri" }] })[0]?.updatedAt,
    ).toBeNull();
    expect(normalizeProviderKeys({ keys: [{ providerId: "p1" }] })[0]?.updatedAt).toBeNull();
  });

  it("un payload che non è né busta né array non produce righe", () => {
    expect(normalizeProviderKeys(null)).toEqual([]);
    expect(normalizeProviderKeys({ keys: "no" })).toEqual([]);
  });
});

describe("normalizeProviderKeySave", () => {
  it("restituisce il provider e la maschera che il server ha calcolato", () => {
    expect(normalizeProviderKeySave({ providerId: "p1", maskedKey: "sk-1****abcd" })).toEqual({
      providerId: "p1",
      maskedKey: "sk-1****abcd",
    });
  });

  it("senza providerId non c'è nulla da mostrare", () => {
    expect(normalizeProviderKeySave({ maskedKey: "x" })).toBeNull();
    expect(normalizeProviderKeySave(null)).toBeNull();
  });
});

describe("normalizeVerifyResult", () => {
  it("legge l'esito positivo", () => {
    expect(normalizeVerifyResult({ verified: true })).toEqual({ verified: true, reason: null });
  });

  it("conserva il motivo del fallimento", () => {
    expect(normalizeVerifyResult({ verified: false, error: "auth" })).toEqual({
      verified: false,
      reason: "auth",
    });
  });

  it("un esito che non è booleano vale come fallito", () => {
    expect(normalizeVerifyResult({})).toEqual({ verified: false, reason: null });
  });
});

describe("validateApiKey", () => {
  it("rifiuta il vuoto", () => {
    expect(validateApiKey("")).toBe("empty");
    expect(validateApiKey("   ")).toBe("empty");
  });

  it("rispecchia i limiti dello schema del server: 8 e 512 caratteri", () => {
    expect(validateApiKey("1234567")).toBe("tooShort");
    expect(validateApiKey("12345678")).toBeNull();
    expect(validateApiKey("x".repeat(512))).toBeNull();
    expect(validateApiKey("x".repeat(513))).toBe("tooLong");
  });

  it("gli spazi attorno a una chiave incollata non contano", () => {
    expect(validateApiKey("  sk-1234567890  ")).toBeNull();
  });
});
