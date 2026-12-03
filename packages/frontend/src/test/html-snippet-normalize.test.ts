// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeHtmlSnippet,
  normalizeHtmlSnippets,
  validateSnippetHtml,
  validateSnippetName,
} from "@/lib/html-snippet-normalize";

describe("normalizeHtmlSnippets", () => {
  it("legge le righe e scarta quelle senza id", () => {
    const rows = [
      { id: "s1", name: "Contatti", html: "<p>x</p>", createdAt: "2026-01-01T00:00:00Z" },
      { name: "senza id", html: "<p>y</p>" },
    ];
    expect(normalizeHtmlSnippets(rows)).toEqual([
      {
        id: "s1",
        name: "Contatti",
        html: "<p>x</p>",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: null,
      },
    ]);
  });

  it("un html assente o non stringa diventa vuoto, non 'undefined'", () => {
    expect(normalizeHtmlSnippets([{ id: "s1", name: "x" }])[0]?.html).toBe("");
    expect(normalizeHtmlSnippets([{ id: "s1", name: "x", html: 12 }])[0]?.html).toBe("");
  });

  it("una data illeggibile diventa null", () => {
    const snippet = normalizeHtmlSnippets([{ id: "s1", name: "x", updatedAt: "ieri" }])[0];
    expect(snippet?.updatedAt).toBeNull();
  });

  it("un payload che non è un array non produce righe", () => {
    expect(normalizeHtmlSnippets(null)).toEqual([]);
    expect(normalizeHtmlSnippets({ snippets: [] })).toEqual([]);
  });
});

describe("normalizeHtmlSnippet", () => {
  it("legge la riga restituita dalla scrittura", () => {
    expect(normalizeHtmlSnippet({ id: "s1", name: "Contatti", html: "<p>x</p>" })).toEqual({
      id: "s1",
      name: "Contatti",
      html: "<p>x</p>",
      createdAt: null,
      updatedAt: null,
    });
  });

  it("senza id non c'è nulla da mostrare", () => {
    expect(normalizeHtmlSnippet({ name: "x" })).toBeNull();
    expect(normalizeHtmlSnippet(null)).toBeNull();
  });
});

describe("validateSnippetName", () => {
  it("rifiuta un nome vuoto o di soli spazi", () => {
    expect(validateSnippetName("")).toBe("empty");
    expect(validateSnippetName("   ")).toBe("empty");
  });

  it("rispecchia il limite di 100 caratteri, misurato sul valore ripulito", () => {
    expect(validateSnippetName("x".repeat(100))).toBeNull();
    expect(validateSnippetName("x".repeat(101))).toBe("tooLong");
    expect(validateSnippetName(`  ${"x".repeat(100)}  `)).toBeNull();
  });
});

describe("validateSnippetHtml", () => {
  it("accetta il vuoto: uno snippet può nascere senza corpo", () => {
    expect(validateSnippetHtml("")).toBeNull();
  });

  it("rifiuta oltre 20000 caratteri", () => {
    expect(validateSnippetHtml("x".repeat(20000))).toBeNull();
    expect(validateSnippetHtml("x".repeat(20001))).toBe("tooLong");
  });
});
