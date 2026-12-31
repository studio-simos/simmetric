// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 290 (DIAG-02, D-07) — MCP error classifier + sanitizer tests.
 *
 * Pins the closed 13-code taxonomy, the SDK "Error POSTing to endpoint"
 * message (which embeds the upstream body), distinct 401/403, retained 5xx
 * status, undici/TLS cause codes, the retryable matrix and the redaction
 * guarantees (no Authorization/Bearer/token/query/body ever escapes).
 */
import {
  MCP_ERROR_CODES,
  classifyMcpError,
  isMcpErrorCode,
  mcpErrorHintKeyFor,
  sanitizeMcpErrorText,
  sanitizeMcpFailure,
  sanitizeUrlForLog,
  type McpErrorCode,
} from "../services/mcpErrorClassifier";

function undiciError(cause: unknown): TypeError {
  const err = new TypeError("fetch failed");
  (err as { cause?: unknown }).cause = cause;
  return err;
}

function codeError(code: string, message = `connect ${code}`): Error & { code?: string } {
  const err = new Error(message) as Error & { code?: string };
  err.code = code;
  return err;
}

describe("mcpErrorClassifier — closed 13-code taxonomy (D-07)", () => {
  it("exports exactly the 13 required codes", () => {
    expect([...MCP_ERROR_CODES]).toEqual([
      "dns",
      "connect_refused",
      "timeout",
      "tls",
      "http_401",
      "http_403",
      "http_404",
      "http_429",
      "http_5xx",
      "protocol",
      "oauth_refresh_failed",
      "empty_tools",
      "unknown",
    ]);
  });

  const cases: Array<{ code: McpErrorCode; label: string; err: unknown; ctx?: { code?: McpErrorCode } }> = [
    { code: "dns", label: "undici ENOTFOUND cause", err: undiciError(codeError("ENOTFOUND")) },
    { code: "dns", label: "AggregateError EAI_AGAIN cause", err: undiciError(new AggregateError([codeError("EAI_AGAIN")], "connect failed")) },
    { code: "connect_refused", label: "undici ECONNREFUSED cause", err: undiciError(codeError("ECONNREFUSED")) },
    { code: "timeout", label: "undici ETIMEDOUT cause", err: undiciError(codeError("ETIMEDOUT")) },
    { code: "timeout", label: "UND_ERR_CONNECT_TIMEOUT cause", err: undiciError(codeError("UND_ERR_CONNECT_TIMEOUT")) },
    { code: "tls", label: "DEPTH_ZERO_SELF_SIGNED_CERT cause", err: undiciError(codeError("DEPTH_ZERO_SELF_SIGNED_CERT")) },
    { code: "tls", label: "CERT_HAS_EXPIRED cause", err: undiciError(codeError("CERT_HAS_EXPIRED")) },
    { code: "http_401", label: "SDK endpoint message HTTP 401", err: new Error("Error POSTing to endpoint (HTTP 401): unauthorized body") },
    { code: "http_403", label: "SdkHttpError-like forbidden", err: { code: "CLIENT_HTTP_FORBIDDEN", status: 403, message: "denied" } },
    { code: "http_404", label: "SDK endpoint message HTTP 404", err: new Error("Error POSTing to endpoint (HTTP 404): not found body") },
    { code: "http_429", label: "duck-typed status 429", err: { status: 429, message: "slow down" } },
    { code: "http_5xx", label: "duck-typed status 503", err: { status: 503, message: "unavailable" } },
    { code: "protocol", label: "SDK code CLIENT_HTTP_UNEXPECTED_CONTENT", err: { code: "CLIENT_HTTP_UNEXPECTED_CONTENT" } },
    { code: "protocol", label: "SDK code INVALID_RESULT", err: { code: "INVALID_RESULT" } },
    { code: "protocol", label: "SDK code NOT_CONNECTED", err: { code: "NOT_CONNECTED" } },
    { code: "protocol", label: "SDK code CONNECTION_CLOSED", err: { code: "CONNECTION_CLOSED" } },
    { code: "protocol", label: "SDK code SEND_FAILED", err: { code: "SEND_FAILED" } },
    { code: "protocol", label: "SDK code ERA_NEGOTIATION_FAILED", err: { code: "ERA_NEGOTIATION_FAILED" } },
    { code: "oauth_refresh_failed", label: "ctx.code oauth_refresh_failed", err: "provider rejected the grant", ctx: { code: "oauth_refresh_failed" } },
    { code: "empty_tools", label: "ctx.code empty_tools", err: null, ctx: { code: "empty_tools" } },
    { code: "unknown", label: "unclassifiable error", err: new Error("something weird happened") },
    { code: "unknown", label: "null input", err: null },
  ];

  it.each(cases)("classifies $label → $code", ({ code, err, ctx }) => {
    const result = classifyMcpError(err, ctx);
    expect(result.code).toBe(code);
  });

  it("pins the retryable matrix for every code", () => {
    const retryable = new Set<McpErrorCode>([
      "dns",
      "connect_refused",
      "timeout",
      "http_429",
      "http_5xx",
      "protocol",
    ]);
    for (const code of MCP_ERROR_CODES) {
      const result = classifyMcpError(null, { code });
      expect(result.retryable).toBe(retryable.has(code));
    }
  });

  it("hintKey is always settings.mcp.errorHint.<code>", () => {
    for (const code of MCP_ERROR_CODES) {
      expect(classifyMcpError(null, { code }).hintKey).toBe(`settings.mcp.errorHint.${code}`);
      expect(mcpErrorHintKeyFor(code)).toBe(`settings.mcp.errorHint.${code}`);
    }
  });

  it("maps categories for the closed set", () => {
    expect(classifyMcpError(null, { code: "dns" }).category).toBe("network");
    expect(classifyMcpError(null, { code: "tls" }).category).toBe("tls");
    expect(classifyMcpError(null, { code: "http_401" }).category).toBe("auth");
    expect(classifyMcpError(null, { code: "http_403" }).category).toBe("auth");
    expect(classifyMcpError(null, { code: "http_5xx" }).category).toBe("http");
    expect(classifyMcpError(null, { code: "protocol" }).category).toBe("protocol");
    expect(classifyMcpError(null, { code: "oauth_refresh_failed" }).category).toBe("oauth");
    expect(classifyMcpError(null, { code: "empty_tools" }).category).toBe("empty");
    expect(classifyMcpError(null, { code: "unknown" }).category).toBe("unknown");
  });

  it("isMcpErrorCode accepts only the closed set", () => {
    expect(isMcpErrorCode("http_401")).toBe(true);
    expect(isMcpErrorCode("http_418")).toBe(false);
    expect(isMcpErrorCode(null)).toBe(false);
    expect(isMcpErrorCode(401)).toBe(false);
  });
});

describe("mcpErrorClassifier — HTTP statuses and SDK messages", () => {
  it("401 and 403 stay distinct", () => {
    const e401 = new Error("Error POSTing to endpoint (HTTP 401): body");
    const e403 = new Error("Error POSTing to endpoint (HTTP 403): body");
    const c401 = classifyMcpError(e401);
    const c403 = classifyMcpError(e403);
    expect(c401.code).toBe("http_401");
    expect(c403.code).toBe("http_403");
    expect(c401.status).toBe(401);
    expect(c403.status).toBe(403);
  });

  it("preserves numeric status for 404/429/500/503 and maps 5xx to http_5xx", () => {
    expect(classifyMcpError({ status: 404 })).toMatchObject({ code: "http_404", status: 404 });
    expect(classifyMcpError({ status: 429 })).toMatchObject({ code: "http_429", status: 429 });
    expect(classifyMcpError({ status: 500 })).toMatchObject({ code: "http_5xx", status: 500 });
    expect(classifyMcpError({ status: 503 })).toMatchObject({ code: "http_5xx", status: 503 });
    expect(classifyMcpError(new Error("Error POSTing to endpoint (HTTP 502): upstream"))).toMatchObject({
      code: "http_5xx",
      status: 502,
    });
  });

  it("SdkHttpError-like { code: CLIENT_HTTP_FORBIDDEN, status: 403 } maps to http_403", () => {
    const result = classifyMcpError({ code: "CLIENT_HTTP_FORBIDDEN", status: 403, message: "forbidden" });
    expect(result.code).toBe("http_403");
    expect(result.status).toBe(403);
  });

  it("ctx.status wins over inference and other 4xx maps to protocol", () => {
    expect(classifyMcpError(new Error("whatever"), { status: 429 }).code).toBe("http_429");
    expect(classifyMcpError({ status: 400 }).code).toBe("protocol");
  });

  it("AbortError, REQUEST_TIMEOUT and timeout text map to timeout", () => {
    const abort = new Error("aborted");
    abort.name = "AbortError";
    expect(classifyMcpError(abort).code).toBe("timeout");
    expect(classifyMcpError({ code: "REQUEST_TIMEOUT" }).code).toBe("timeout");
    expect(classifyMcpError(new Error("Connection test timed out after 10 seconds")).code).toBe("timeout");
  });

  it("auth-related message text maps to http_401", () => {
    expect(classifyMcpError(new Error("no refresh token available — re-authorize the connection")).code).toBe(
      "http_401",
    );
  });

  it("OAuth preflight failures map to oauth_refresh_failed (WR-03)", () => {
    expect(classifyMcpError(new Error("OAuth connection is not authorized (status: none) — authorize it before connecting")).code).toBe(
      "oauth_refresh_failed",
    );
    expect(classifyMcpError(new Error("OAuth connection has no stored credentials — re-authorize required")).code).toBe(
      "oauth_refresh_failed",
    );
  });
});

describe("mcpErrorClassifier — sanitizer (T-290-02)", () => {
  const BODY_SENTINEL = "SECRET_BODY_9911";
  const AUTH_SENTINEL = "SECRET_AUTH_7733";
  const QUERY_SENTINEL = "SECRET_QUERY_5544";

  it("classifies the literal SDK message as http_401 without the upstream body in lastError", () => {
    const err = new Error(
      `Error POSTing to endpoint (HTTP 401): <html>${BODY_SENTINEL}</html> Authorization: Bearer ${AUTH_SENTINEL}`,
    );
    const { lastError, classification } = sanitizeMcpFailure(err);
    expect(classification.code).toBe("http_401");
    expect(classification.status).toBe(401);
    expect(lastError).toBe("HTTP 401 — authentication required");
    expect(lastError).not.toContain(BODY_SENTINEL);
    expect(lastError).not.toContain(AUTH_SENTINEL);
    expect(lastError.length).toBeLessThanOrEqual(200);
  });

  it("sanitizeMcpFailure never copies err.message for a 5xx body", () => {
    const err = new Error(`Error POSTing to endpoint (HTTP 503): <html>${BODY_SENTINEL}</html>`);
    const { lastError, classification } = sanitizeMcpFailure(err);
    expect(classification.code).toBe("http_5xx");
    expect(classification.status).toBe(503);
    expect(lastError).toBe("HTTP 503 — server error");
    expect(lastError).not.toContain(BODY_SENTINEL);
  });

  it("sanitizeUrlForLog keeps origin+pathname and strips userinfo/query/hash", () => {
    expect(sanitizeUrlForLog(`https://user:pass@mcp.example.com:8443/mcp/path?q=${QUERY_SENTINEL}#frag`)).toBe(
      "https://mcp.example.com:8443/mcp/path",
    );
    expect(sanitizeUrlForLog("https://mcp.example.com")).toBe("https://mcp.example.com/");
    expect(sanitizeUrlForLog("not-a-url")).toBeNull();
    expect(sanitizeUrlForLog("file:///etc/passwd")).toBeNull();
    expect(sanitizeUrlForLog(null)).toBeNull();
    expect(sanitizeUrlForLog(undefined)).toBeNull();
  });

  it("sanitizeMcpFailure derives hostPath from the sanitized connection URL", () => {
    const { classification } = sanitizeMcpFailure(new Error("HTTP 404"), {
      url: `https://user:pw@mcp.example.com/mcp?token=${QUERY_SENTINEL}`,
    });
    expect(classification.hostPath).toBe("https://mcp.example.com/mcp");
    expect(classification.hostPath).not.toContain(QUERY_SENTINEL);
    expect(classification.hostPath).not.toContain("user");
  });

  it("sanitizeMcpErrorText strips Authorization, Bearer, tokens, query strings, bodies and caps at 200 chars", () => {
    const raw =
      `Authorization: Bearer ${AUTH_SENTINEL} access_token=${AUTH_SENTINEL} ` +
      `refresh_token=${AUTH_SENTINEL} client_secret=${AUTH_SENTINEL} token=${AUTH_SENTINEL} ` +
      `https://mcp.example.com/mcp?token=${QUERY_SENTINEL} <html>${BODY_SENTINEL}</html>`;
    const out = sanitizeMcpErrorText(raw);
    expect(out).not.toContain("SECRET_");
    expect(out).not.toMatch(/Authorization|Bearer|access_token|refresh_token|client_secret/i);
    expect(out.length).toBeLessThanOrEqual(200);
  });

  it("sanitizeMcpErrorText drops the SDK ': <body>' tail and caps long text at 200 chars", () => {
    const sdk = sanitizeMcpErrorText(`Error POSTing to endpoint (HTTP 500): ${"x".repeat(400)}`);
    expect(sdk).toBe("Error POSTing to endpoint (HTTP 500)");
    const long = sanitizeMcpErrorText("a".repeat(500));
    expect(long.length).toBe(200);
    expect(sanitizeMcpErrorText("short message")).toBe("short message");
  });

  it("every code's fixed phrase is at most 200 chars", () => {
    for (const code of MCP_ERROR_CODES) {
      const { lastError } = sanitizeMcpFailure(null, { code });
      expect(lastError.length).toBeGreaterThan(0);
      expect(lastError.length).toBeLessThanOrEqual(200);
    }
  });
});
