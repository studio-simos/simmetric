// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-05, D-12/D-13) — sanitized web-search failure log tests.
 * Table-driven coverage of sanitizeBodyPreview (control chars, whitespace,
 * truncation, JSON/HTML preservation, redaction) and logWebSearchFailure
 * (no-op on success, warn/error level split, host+path only, no query/userinfo
 * or sensitive sentinel values, optional status/bodyPreview).
 */

jest.mock("../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

import {
  sanitizeBodyPreview,
  logWebSearchFailure,
} from "../../services/webSearchFailureLog";
import type { WebSearchErrorCode } from "../../services/webSearchErrorClassifier";

const mockLogger = require("../../utils/logger").logger as {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
};

describe("sanitizeBodyPreview (Phase 292, SEARCH-05, D-12)", () => {
  it("removes control characters and collapses whitespace runs", () => {
    expect(sanitizeBodyPreview("a\u0000b\u0007c\u007fd")).toBe("abcd");
    expect(sanitizeBodyPreview("  hello    world \n next\tline  ")).toBe(
      "hello world next line",
    );
  });

  it("truncates to 200 characters by default and honours a custom maxChars", () => {
    const long = "x".repeat(500);
    expect(sanitizeBodyPreview(long)).toHaveLength(200);
    expect(sanitizeBodyPreview(long, 50)).toHaveLength(50);
  });

  it("preserves JSON and HTML content (does not cut at { or <)", () => {
    const json = '{"error":"bad_request","detail":"missing field"}';
    expect(sanitizeBodyPreview(json)).toBe(json);
    expect(sanitizeBodyPreview("<html><body>502 Bad Gateway</body></html>")).toBe(
      "<html><body>502 Bad Gateway</body></html>",
    );
  });

  it("returns an empty string for null/undefined", () => {
    expect(sanitizeBodyPreview(null)).toBe("");
    expect(sanitizeBodyPreview(undefined)).toBe("");
  });

  it("serializes non-string bodies via JSON.stringify", () => {
    expect(sanitizeBodyPreview({ error: "bad" })).toBe('{"error":"bad"}');
  });

  const redactionCases: Array<[string, string]> = [
    ["key=abc123", "key=[redacted]"],
    ["apikey=abc123", "apikey=[redacted]"],
    ["token=abc123", "token=[redacted]"],
    ["secret=abc123", "secret=[redacted]"],
    ["password=abc123", "password=[redacted]"],
    ["Authorization: FooBar", "authorization=[redacted]"],
    ["Authorization: Bearer TOKENVAL", "authorization=[redacted]"],
    ["Bearer abc.def", "Bearer [redacted]"],
    ['"apikey":"KEYVAL"', '"apikey=[redacted]"'],
    ['"Authorization":"Bearer AUTHVAL"', '"authorization=[redacted]"'],
    // WR-02 regressions: quoted values with spaces, multi-token header
    // values and cookie/session pairs must not leak.
    ['{"password": "my super secret pass"}', '{"password=[redacted]"}'],
    [
      'Authorization: Digest username="alice", response="deadbeef"',
      "authorization=[redacted]",
    ],
    ["cookie: session=abcdef; other=1", "cookie=[redacted]"],
    ['{"session": "one two three"}', '{"session=[redacted]"}'],
  ];
  it.each(redactionCases)("redacts sensitive pattern %s", (input, expected) => {
    expect(sanitizeBodyPreview(input)).toBe(expected);
  });

  it("redacts case-insensitively and never leaves the secret value", () => {
    const out = sanitizeBodyPreview(
      "APIKEY=SECRET-A TOKEN: SECRET-B BEARER SECRET-C PASSWORD: SECRET-D",
    );
    expect(out).not.toContain("SECRET-A");
    expect(out).not.toContain("SECRET-B");
    expect(out).not.toContain("SECRET-C");
    expect(out).not.toContain("SECRET-D");
    expect(out).toContain("[redacted]");
  });

  it("redacts multi-line header blocks before collapsing whitespace", () => {
    const out = sanitizeBodyPreview(
      'HTTP/1.1 500 Bad Gateway\r\nAuthorization: Digest username="alice", response="deadbeef"\r\nCookie: session=abcdef; other=1\r\n',
    );
    expect(out).not.toContain("alice");
    expect(out).not.toContain("deadbeef");
    expect(out).not.toContain("abcdef");
    expect(out).not.toContain("other=1");
    expect(out).toContain("authorization=[redacted]");
    expect(out).toContain("cookie=[redacted]");
  });
});

describe("logWebSearchFailure (Phase 292, SEARCH-05, D-12)", () => {
  beforeEach(() => {
    mockLogger.info.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  it("is a no-op on success", () => {
    logWebSearchFailure({
      url: new URL("http://searxng:8080/search"),
      result: { ok: true, code: "ok", status: 200 },
      durationMs: 12,
      source: "runtime",
    });
    expect(mockLogger.info).not.toHaveBeenCalled();
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  const warnCases: Array<[WebSearchErrorCode, number | undefined]> = [
    ["json_disabled", 403],
    ["unauthorized", 401],
    ["not_found", 404],
    ["rate_limited", 429],
    ["http_error", 400],
    ["timeout", undefined],
    ["dns", undefined],
    ["connection_refused", undefined],
    ["tls", undefined],
    ["invalid_url", undefined],
  ];
  it.each(warnCases)(
    "uses warn for code %s (status %s)",
    (code, status) => {
      const result =
        status === undefined ? { ok: false, code } : { ok: false, code, status };
      logWebSearchFailure({
        url: new URL("http://searxng:8080/search"),
        result,
        durationMs: 5,
        source: "runtime",
      });
      expect(mockLogger.warn).toHaveBeenCalledTimes(1);
      expect(mockLogger.error).not.toHaveBeenCalled();
    },
  );

  const errorCases: Array<[WebSearchErrorCode, number | undefined]> = [
    ["http_error", 500],
    ["http_error", 503],
    ["unexpected_response", 200],
    ["unexpected_response", undefined],
  ];
  it.each(errorCases)(
    "uses error for code %s (status %s)",
    (code, status) => {
      const result =
        status === undefined ? { ok: false, code } : { ok: false, code, status };
      logWebSearchFailure({
        url: null,
        result,
        durationMs: 5,
        source: "test",
      });
      expect(mockLogger.error).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    },
  );

  it("logs host and path from the URL with no query string, hash or userinfo", () => {
    const url = new URL(
      "http://alice:bob-secret@searxng.internal:8080/search?q=QUERY-SENTINEL#frag",
    );
    logWebSearchFailure({
      url,
      result: { ok: false, code: "timeout" },
      durationMs: 42,
      source: "runtime",
    });

    expect(mockLogger.warn).toHaveBeenCalledTimes(1);
    const [message, metadata] = mockLogger.warn.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(message).toBe("[web_search] search failed");
    expect(metadata.host).toBe("searxng.internal:8080");
    expect(metadata.path).toBe("/search");
    expect(metadata.code).toBe("timeout");
    expect(metadata.durationMs).toBe(42);
    expect(metadata.source).toBe("runtime");
    expect(metadata).not.toHaveProperty("status");
    expect(metadata).not.toHaveProperty("bodyPreview");
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("QUERY-SENTINEL");
    expect(serialized).not.toContain("alice");
    expect(serialized).not.toContain("bob-secret");
    expect(serialized).not.toContain("frag");
  });

  it("never logs the query, key or Authorization/Bearer values in the preview", () => {
    logWebSearchFailure({
      url: new URL("http://searxng.internal:8080/search?q=QUERY-SENTINEL"),
      result: { ok: false, code: "http_error", status: 500 },
      durationMs: 10,
      body: {
        apikey: "KEY-SENTINEL",
        header: "Authorization: Bearer AUTH-SENTINEL",
      },
      source: "test",
    });

    expect(mockLogger.error).toHaveBeenCalledTimes(1);
    const [, metadata] = mockLogger.error.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(metadata.status).toBe(500);
    expect(metadata.source).toBe("test");
    expect(metadata.bodyPreview).toBeDefined();
    expect(String(metadata.bodyPreview)).toContain("[redacted]");
    const serialized = JSON.stringify(metadata);
    expect(serialized).not.toContain("QUERY-SENTINEL");
    expect(serialized).not.toContain("KEY-SENTINEL");
    expect(serialized).not.toContain("AUTH-SENTINEL");
  });

  it("omits bodyPreview when the sanitized body is empty", () => {
    logWebSearchFailure({
      url: new URL("http://searxng:8080/search"),
      result: { ok: false, code: "http_error", status: 502 },
      durationMs: 3,
      body: "   ",
      source: "test",
    });
    const [, metadata] = mockLogger.error.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(metadata.status).toBe(502);
    expect(metadata).not.toHaveProperty("bodyPreview");
  });
});
