// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-03, D-08) — closed web-search error taxonomy tests.
 * Table-driven coverage of all twelve codes, both response and error
 * classification, the fixed-detail guarantee and the runtime phrase map.
 */

import {
  WEB_SEARCH_ERROR_CODES,
  WEB_SEARCH_DETAIL,
  isWebSearchErrorCode,
  classifyWebSearchResponse,
  classifyWebSearchError,
  webSearchRuntimeError,
  type WebSearchErrorCode,
} from "../../services/webSearchErrorClassifier";

describe("webSearchErrorClassifier (Phase 292, SEARCH-03, D-08)", () => {
  it("exports the exact twelve-code closed taxonomy in order", () => {
    expect([...WEB_SEARCH_ERROR_CODES]).toEqual([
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
  });

  it("provides a non-empty fixed detail phrase for every code", () => {
    for (const code of WEB_SEARCH_ERROR_CODES) {
      expect(typeof WEB_SEARCH_DETAIL[code]).toBe("string");
      expect(WEB_SEARCH_DETAIL[code].length).toBeGreaterThan(0);
    }
  });

  it("isWebSearchErrorCode accepts every code and rejects out-of-set values", () => {
    for (const code of WEB_SEARCH_ERROR_CODES) {
      expect(isWebSearchErrorCode(code)).toBe(true);
    }
    expect(isWebSearchErrorCode("ECONNREFUSED")).toBe(false);
    expect(isWebSearchErrorCode("unknown")).toBe(false);
    expect(isWebSearchErrorCode(403)).toBe(false);
    expect(isWebSearchErrorCode(null)).toBe(false);
    expect(isWebSearchErrorCode(undefined)).toBe(false);
  });

  describe("classifyWebSearchResponse", () => {
    it("maps 200 with a results array (including an empty array) to ok", () => {
      expect(classifyWebSearchResponse(200, { results: [] })).toEqual({
        ok: true,
        code: "ok",
        status: 200,
      });
      expect(
        classifyWebSearchResponse(200, { results: [{ url: "https://example.com" }] }),
      ).toEqual({ ok: true, code: "ok", status: 200 });
    });

    const nonArrayBodies: unknown[] = [
      { unexpected: "shape" },
      { results: "not-an-array" },
      { results: null },
      null,
      undefined,
      "<html>error</html>",
    ];
    it.each(nonArrayBodies)(
      "maps 200 without a results array to unexpected_response (body %p)",
      (body) => {
        const result = classifyWebSearchResponse(200, body);
        expect(result.ok).toBe(false);
        expect(result.code).toBe("unexpected_response");
        expect(result.status).toBe(200);
        expect(result.detail).toBe(WEB_SEARCH_DETAIL.unexpected_response);
      },
    );

    const statusCases: Array<[number, WebSearchErrorCode]> = [
      [401, "unauthorized"],
      [403, "json_disabled"],
      [404, "not_found"],
      [429, "rate_limited"],
      [400, "http_error"],
      [500, "http_error"],
      [503, "http_error"],
    ];
    it.each(statusCases)(
      "maps HTTP %i to %s with status and fixed detail",
      (status, code) => {
        const result = classifyWebSearchResponse(status, { any: "body" });
        expect(result.ok).toBe(false);
        expect(result.code).toBe(code);
        expect(result.status).toBe(status);
        expect(result.detail).toBe(WEB_SEARCH_DETAIL[code]);
      },
    );
  });

  describe("classifyWebSearchError", () => {
    const responseStatusCases: Array<[number, WebSearchErrorCode]> = [
      [401, "unauthorized"],
      [403, "json_disabled"],
      [404, "not_found"],
      [429, "rate_limited"],
      [502, "http_error"],
    ];
    it.each(responseStatusCases)(
      "maps axios response.status %i through the status table to %s",
      (status, code) => {
        const err = Object.assign(
          new Error(`Request failed with status code ${status} SENTINEL`),
          { response: { status, data: { results: [] } } },
        );
        const result = classifyWebSearchError(err);
        expect(result.ok).toBe(false);
        expect(result.code).toBe(code);
        expect(result.status).toBe(status);
        expect(result.detail).toBe(WEB_SEARCH_DETAIL[code]);
        expect(result.detail).not.toContain("SENTINEL");
      },
    );

    const codeCases: Array<[string, WebSearchErrorCode]> = [
      ["ECONNABORTED", "timeout"],
      ["ETIMEDOUT", "timeout"],
      ["ERR_CANCELED", "timeout"],
      ["ENOTFOUND", "dns"],
      ["EAI_AGAIN", "dns"],
      ["ECONNREFUSED", "connection_refused"],
      ["ECONNRESET", "connection_refused"],
      ["EHOSTUNREACH", "connection_refused"],
      ["ENETUNREACH", "connection_refused"],
      ["EPIPE", "connection_refused"],
      ["DEPTH_ZERO_SELF_SIGNED_CERT", "tls"],
      ["SELF_SIGNED_CERT_IN_CHAIN", "tls"],
      ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "tls"],
      ["UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "tls"],
      ["CERT_HAS_EXPIRED", "tls"],
      ["ERR_TLS_CERT_ALTNAME_INVALID", "tls"],
      ["ERR_SSL_WRONG_VERSION_NUMBER", "tls"],
    ];
    it.each(codeCases)(
      "maps error code %s to %s without a status",
      (errCode, code) => {
        const err = Object.assign(new Error("network failure SENTINEL"), {
          code: errCode,
        });
        const result = classifyWebSearchError(err);
        expect(result.ok).toBe(false);
        expect(result.code).toBe(code);
        expect(result.status).toBeUndefined();
        expect(result.detail).toBe(WEB_SEARCH_DETAIL[code]);
        expect(result.detail).not.toContain("SENTINEL");
      },
    );

    it("maps an Error with message exactly 'Invalid URL' to invalid_url", () => {
      const result = classifyWebSearchError(new Error("Invalid URL"));
      expect(result).toMatchObject({ ok: false, code: "invalid_url" });
      expect(result.status).toBeUndefined();
      expect(result.detail).toBe(WEB_SEARCH_DETAIL.invalid_url);
    });

    it("reads a DNS cause code from the error cause chain", () => {
      const err = Object.assign(new Error("fetch failed"), {
        cause: { code: "ENOTFOUND" },
      });
      expect(classifyWebSearchError(err)).toMatchObject({
        ok: false,
        code: "dns",
      });
    });

    it("maps an unknown error to http_error without a status and never copies the message", () => {
      const result = classifyWebSearchError(new Error("something exploded SENTINEL"));
      expect(result.ok).toBe(false);
      expect(result.code).toBe("http_error");
      expect(result.status).toBeUndefined();
      expect(result.detail).toBe(WEB_SEARCH_DETAIL.http_error);
      expect(result.detail).not.toContain("SENTINEL");
    });

    it("maps non-Error values to http_error without a status", () => {
      expect(classifyWebSearchError("raw string SENTINEL")).toMatchObject({
        ok: false,
        code: "http_error",
      });
      expect(classifyWebSearchError(null)).toMatchObject({
        ok: false,
        code: "http_error",
      });
    });
  });

  describe("webSearchRuntimeError", () => {
    it("returns the three byte-identical legacy phrases", () => {
      expect(webSearchRuntimeError("json_disabled")).toBe(
        "SearXNG JSON format not enabled — check settings.yml search.formats",
      );
      expect(webSearchRuntimeError("timeout")).toBe("Web search timeout");
      expect(webSearchRuntimeError("unexpected_response")).toBe(
        "Web search failed: invalid response from SearXNG",
      );
    });

    it("returns an empty string for ok and a fixed non-empty phrase for every failure code", () => {
      expect(webSearchRuntimeError("ok")).toBe("");
      for (const code of WEB_SEARCH_ERROR_CODES) {
        if (code === "ok") continue;
        const phrase = webSearchRuntimeError(code);
        expect(phrase.length).toBeGreaterThan(0);
        expect(phrase).not.toContain("SENTINEL");
      }
      expect(webSearchRuntimeError("unauthorized")).toBe(
        "Web search failed: SearXNG requires authentication",
      );
      expect(webSearchRuntimeError("invalid_url")).toBe(
        "Web search failed: invalid SearXNG URL",
      );
      expect(webSearchRuntimeError("http_error")).toBe(
        "Web search failed: SearXNG returned an error",
      );
    });
  });
});
