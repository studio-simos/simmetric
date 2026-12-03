// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { SEARCH_PROVIDERS, isSearchProvider, resolveSearchProvider } from "@/lib/web-search";

describe("SEARCH_PROVIDERS", () => {
  it("sono i due che il server sa eseguire", () => {
    expect([...SEARCH_PROVIDERS]).toEqual(["searxng", "tavily"]);
  });
});

describe("isSearchProvider", () => {
  it("riconosce i valori gestiti e rifiuta gli altri", () => {
    expect(isSearchProvider("searxng")).toBe(true);
    expect(isSearchProvider("tavily")).toBe(true);
    expect(isSearchProvider("google")).toBe(false);
    expect(isSearchProvider("")).toBe(false);
    expect(isSearchProvider("toString")).toBe(false);
  });
});

describe("resolveSearchProvider", () => {
  it("solo la stringa vuota è il default del server: SearXNG", () => {
    expect(resolveSearchProvider("")).toEqual({ kind: "known", provider: "searxng" });
  });

  it("i soli spazi non sono il vuoto: il server li tratta come un valore sconosciuto", () => {
    expect(resolveSearchProvider("   ")).toEqual({ kind: "unknown", value: "   " });
  });

  it("un valore gestito resta se stesso", () => {
    expect(resolveSearchProvider("tavily")).toEqual({ kind: "known", provider: "tavily" });
  });

  it("un valore ignoto si riporta come tale, senza ripiegare in silenzio", () => {
    expect(resolveSearchProvider("google")).toEqual({ kind: "unknown", value: "google" });
  });
});
