// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  INTERNAL_SEARXNG_BASE_URL,
  INTERNAL_SEARXNG_TEMPLATE,
  SEARCH_PROVIDERS,
  WEB_SEARCH_TEST_CODES,
  isSearchProvider,
  isWebSearchTestCode,
  normalizeWebSearchTestResult,
  resolveSearchProvider,
  webSearchTestMessageKey,
  type WebSearchTestCode,
  type WebSearchTestResult,
} from "@/lib/web-search";

describe("SEARCH_PROVIDERS", () => {
  it("sono i due che il server sa eseguire", () => {
    expect([...SEARCH_PROVIDERS]).toEqual(["searxng", "tavily"]);
  });
});

describe("preset interno SearXNG", () => {
  it("la base è il servizio compose alla porta 8080", () => {
    expect(INTERNAL_SEARXNG_BASE_URL).toBe("http://searxng:8080");
  });

  it("il template della richiesta è base più /search con q e format", () => {
    expect(INTERNAL_SEARXNG_TEMPLATE).toBe(
      `${INTERNAL_SEARXNG_BASE_URL}/search?q=%s&format=json`,
    );
    expect(INTERNAL_SEARXNG_TEMPLATE).toBe(
      "http://searxng:8080/search?q=%s&format=json",
    );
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

const FAILURE_CODES: WebSearchTestCode[] = [
  "json_disabled",
  "unauthorized",
  "not_found",
  "rate_limited",
  "timeout",
  "dns",
  "connection_refused",
  "tls",
  "invalid_url",
  "unexpected_response",
];

describe("WEB_SEARCH_TEST_CODES", () => {
  it("sono i dodici codici chiusi del classificatore server", () => {
    expect([...WEB_SEARCH_TEST_CODES]).toEqual([
      "ok",
      "json_disabled",
      "unauthorized",
      "not_found",
      "rate_limited",
      "timeout",
      "dns",
      "connection_refused",
      "tls",
      "invalid_url",
      "http_error",
      "unexpected_response",
    ]);
    expect(WEB_SEARCH_TEST_CODES).toHaveLength(12);
  });

  it("isWebSearchTestCode accetta solo i codici dell'insieme", () => {
    expect(isWebSearchTestCode("ok")).toBe(true);
    expect(isWebSearchTestCode("unexpected_response")).toBe(true);
    expect(isWebSearchTestCode("mystery")).toBe(false);
    expect(isWebSearchTestCode("")).toBe(false);
    expect(isWebSearchTestCode(1)).toBe(false);
  });
});

describe("normalizeWebSearchTestResult", () => {
  it("tiene ok, code e status validi", () => {
    expect(
      normalizeWebSearchTestResult({ ok: true, code: "ok", status: 200, detail: "Search OK" }),
    ).toEqual({ ok: true, code: "ok", status: 200 });
  });

  it("senza status resta senza status", () => {
    expect(normalizeWebSearchTestResult({ ok: true, code: "ok" })).toEqual({
      ok: true,
      code: "ok",
      status: null,
    });
  });

  it.each([...WEB_SEARCH_TEST_CODES])("accetta il codice chiuso %s", (code) => {
    const normalized = normalizeWebSearchTestResult({ ok: code === "ok", code, status: 200 });
    expect(normalized?.code).toBe(code);
  });

  it("un codice fuori insieme diventa null", () => {
    expect(normalizeWebSearchTestResult({ ok: false, code: "mystery", status: 502 })).toEqual({
      ok: false,
      code: null,
      status: 502,
    });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "200"])(
    "scarta uno status non intero positivo: %s",
    (status) => {
      expect(
        normalizeWebSearchTestResult({ ok: false, code: "timeout", status })?.status,
      ).toBeNull();
    },
  );

  it("scarta detail: non compare nel risultato", () => {
    const normalized = normalizeWebSearchTestResult({
      ok: false,
      code: "timeout",
      detail: "SENTINEL",
    });
    expect(normalized).toEqual({ ok: false, code: "timeout", status: null });
    expect(normalized).not.toHaveProperty("detail");
  });

  it.each([
    null,
    undefined,
    "ok",
    42,
    [],
    {},
    { code: "ok" },
    { ok: true },
    { ok: "true", code: "ok" },
    { ok: true, code: 7 },
  ])("un payload malformato ricade su null: %s", (raw) => {
    expect(normalizeWebSearchTestResult(raw)).toBeNull();
  });
});

describe("webSearchTestMessageKey", () => {
  it("successo con status usa testOk con status e ms", () => {
    expect(webSearchTestMessageKey({ ok: true, code: "ok", status: 200 }, 37)).toEqual({
      key: "settings.webSearch.testOk",
      params: { status: 200, ms: 37 },
    });
  });

  it("successo senza status usa testOkNoStatus con ms", () => {
    expect(webSearchTestMessageKey({ ok: true, code: "ok", status: null }, 37)).toEqual({
      key: "settings.webSearch.testOkNoStatus",
      params: { ms: 37 },
    });
  });

  it.each(FAILURE_CODES)("il codice %s usa testError.<code>", (code) => {
    expect(webSearchTestMessageKey({ ok: false, code, status: null }, 5)).toEqual({
      key: `settings.webSearch.testError.${code}`,
    });
  });

  it("http_error con status usa testError.http_error con lo status", () => {
    expect(webSearchTestMessageKey({ ok: false, code: "http_error", status: 503 }, 5)).toEqual({
      key: "settings.webSearch.testError.http_error",
      params: { status: 503 },
    });
  });

  it("http_error senza status ricade su testError.unknown", () => {
    expect(webSearchTestMessageKey({ ok: false, code: "http_error", status: null }, 5)).toEqual({
      key: "settings.webSearch.testError.unknown",
    });
  });

  it("codice null o ok senza successo ricadono su testError.unknown", () => {
    const cases: WebSearchTestResult[] = [
      { ok: false, code: null, status: null },
      { ok: true, code: null, status: 200 },
      { ok: false, code: "ok", status: 200 },
    ];
    for (const result of cases) {
      expect(webSearchTestMessageKey(result, 5)).toEqual({
        key: "settings.webSearch.testError.unknown",
      });
    }
  });
});
