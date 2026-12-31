// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-03, D-11) — shared SearXNG URL normalizer matrix.
 */

import {
  normalizeSearxngUrl,
  SEARXNG_TIMEOUT_MS,
} from "../../services/webSearchUrl";

describe("webSearchUrl (Phase 292, SEARCH-03, D-11)", () => {
  it("exports the shared 10s timeout", () => {
    expect(SEARXNG_TIMEOUT_MS).toBe(10_000);
  });

  const cases: Array<[string, string | null]> = [
    ["http://searxng:8080", "http://searxng:8080/search"],
    ["http://searxng:8080/", "http://searxng:8080/search"],
    ["http://searxng:8080/search", "http://searxng:8080/search"],
    ["http://searxng:8080/search/", "http://searxng:8080/search"],
    ["http://searxng:8080/searx", "http://searxng:8080/searx/search"],
    ["http://searxng:8080/searchx", "http://searxng:8080/searchx/search"],
    ["http://searxng:8080/searx/search", "http://searxng:8080/searx/search"],
    ["http://searxng:8080//searx//", "http://searxng:8080/searx/search"],
    [
      "https://searxng.example.internal:9443/base",
      "https://searxng.example.internal:9443/base/search",
    ],
    ["  http://searxng:8080  ", "http://searxng:8080/search"],
    [
      "http://searxng:8080/search?q=ignored&format=html#frag",
      "http://searxng:8080/search",
    ],
    [
      "http://searxng:8080?q=ignored&format=json#frag",
      "http://searxng:8080/search",
    ],
    ["http://user:pass@searxng:8080", null],
    ["http://user@searxng:8080", null],
    ["ftp://searxng:8080", null],
    ["file:///etc/passwd", null],
    ["javascript:alert(1)", null],
    ["not a url", null],
    ["", null],
  ];
  it.each(cases)("normalizeSearxngUrl(%s) -> %s", (raw, expected) => {
    const result = normalizeSearxngUrl(raw);
    expect(result ? result.href : null).toBe(expected);
  });

  it("is idempotent: normalizing a normalized URL returns the same href", () => {
    const inputs = [
      "http://searxng:8080",
      "http://searxng:8080/searx",
      "http://searxng:8080/search/",
      "http://searxng:8080/searchx",
      "http://searxng:8080/searx/search",
    ];
    for (const raw of inputs) {
      const once = normalizeSearxngUrl(raw);
      expect(once).not.toBeNull();
      const twice = normalizeSearxngUrl(once!.href);
      expect(twice?.href).toBe(once!.href);
    }
  });

  it("adds no query parameters (callers build q, format and pageno server-side)", () => {
    const result = normalizeSearxngUrl("http://searxng:8080?q=present&format=json");
    expect(result).not.toBeNull();
    expect(result!.search).toBe("");
    expect(result!.href).toBe("http://searxng:8080/search");
  });
});
