// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 290 (DIAG-02, D-07) — pure MCP error classifier + sanitizer.
 *
 * Leaf purity: no imports, no I/O, no clock, no logger. Callers hand in the raw
 * thrown value; this module maps it to the closed 13-code taxonomy and emits
 * ONLY fixed short phrases (<= 200 chars).
 *
 * SECURITY (T-290-02): the MCP SDK's StreamableHTTP transport throws a plain
 * `Error("Error POSTing to endpoint (HTTP 401): <upstream body>")` — the
 * message embeds the response body. This module never copies `err.message`,
 * headers, tokens, query strings or userinfo into `lastError`; it only parses
 * numeric status / cause codes out of them.
 */

export const MCP_ERROR_CODES = [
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
] as const;

export type McpErrorCode = (typeof MCP_ERROR_CODES)[number];

export type McpErrorCategory =
  | "network"
  | "tls"
  | "auth"
  | "http"
  | "protocol"
  | "oauth"
  | "empty"
  | "unknown";

export interface McpErrorClassification {
  code: McpErrorCode;
  category: McpErrorCategory;
  retryable: boolean;
  hintKey: string;
  status: number | null;
  hostPath: string | null;
}

export interface McpErrorContext {
  phase?: string;
  status?: number;
  hostPath?: string | null;
  code?: McpErrorCode;
}

export interface McpFailureConnection {
  url?: string | null;
  hostPath?: string | null;
  phase?: string;
  status?: number;
  code?: McpErrorCode;
}

const CATEGORY_BY_CODE: Record<McpErrorCode, McpErrorCategory> = {
  dns: "network",
  connect_refused: "network",
  timeout: "network",
  tls: "tls",
  http_401: "auth",
  http_403: "auth",
  http_404: "http",
  http_429: "http",
  http_5xx: "http",
  protocol: "protocol",
  oauth_refresh_failed: "oauth",
  empty_tools: "empty",
  unknown: "unknown",
};

const RETRYABLE_BY_CODE: Record<McpErrorCode, boolean> = {
  dns: true,
  connect_refused: true,
  timeout: true,
  tls: false,
  http_401: false,
  http_403: false,
  http_404: false,
  http_429: true,
  http_5xx: true,
  protocol: true,
  oauth_refresh_failed: false,
  empty_tools: false,
  unknown: false,
};

const LAST_ERROR_PHRASE: Record<McpErrorCode, string> = {
  dns: "DNS resolution failed",
  connect_refused: "Connection refused",
  timeout: "Connection timed out",
  tls: "TLS/certificate error",
  http_401: "HTTP 401 — authentication required",
  http_403: "HTTP 403 — access forbidden",
  http_404: "HTTP 404 — endpoint not found",
  http_429: "HTTP 429 — rate limited",
  http_5xx: "HTTP 5xx — server error",
  protocol: "MCP protocol error",
  oauth_refresh_failed: "OAuth token refresh failed",
  empty_tools: "No tools discovered",
  unknown: "Unknown connection error",
};

const MAX_SANITIZED_LENGTH = 200;

export function isMcpErrorCode(value: unknown): value is McpErrorCode {
  return typeof value === "string" && (MCP_ERROR_CODES as readonly string[]).includes(value);
}

export function mcpErrorHintKeyFor(code: McpErrorCode): string {
  return `settings.mcp.errorHint.${code}`;
}

/**
 * URL safe for logs/lastError: origin + pathname only. Strips userinfo, query
 * string and hash. Returns null for missing, invalid or non-http(s) URLs.
 */
export function sanitizeUrlForLog(url: string | null | undefined): string | null {
  if (typeof url !== "string" || url.trim().length === 0) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

/**
 * Sanitize an arbitrary free-text error fragment: drop query strings, upstream
 * body payloads (HTML/JSON or the SDK's `(HTTP n): <body>` tail), and
 * credential-bearing literals, then cap at 200 characters.
 */
export function sanitizeMcpErrorText(raw: unknown): string {
  let text = typeof raw === "string" ? raw : raw == null ? "" : String(raw);

  // Drop query strings entirely (never echo ?token=..., ?q=...).
  text = text.replace(/\?[^\s"'<>)\]]*/g, "");
  // The MCP SDK appends ": <upstream body>" after the status — drop the tail.
  text = text.replace(/(\(HTTP\s+\d{3}\)\s*):[\s\S]*$/i, "$1");
  // Drop HTML/JSON body payloads.
  const firstTag = text.indexOf("<");
  if (firstTag >= 0) text = text.slice(0, firstTag);
  const firstBrace = text.indexOf("{");
  if (firstBrace >= 0) text = text.slice(0, firstBrace);

  // Redact credential-bearing fragments (keyword + value). Authorization is
  // matched through the rest of the line so a space-bearing header value
  // ("Bearer <token>") cannot leave its token behind.
  text = text.replace(/\bAuthorization\s*[:=][^\r\n,;]*/gi, "[redacted]");
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "[redacted]");
  text = text.replace(
    /\b(?:access_token|refresh_token|client_secret|id_token|token)\s*[:=]\s*[^\s&,;]+/gi,
    "[redacted]",
  );

  text = text.replace(/\s+/g, " ").trim();
  return text.slice(0, MAX_SANITIZED_LENGTH);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  if (isRecord(err) && typeof err.message === "string") return err.message;
  return "";
}

function readStringCode(err: unknown): string {
  if (!isRecord(err)) return "";
  return typeof err.code === "string" ? err.code : "";
}

function readName(err: unknown): string {
  if (err instanceof Error) return err.name;
  if (isRecord(err) && typeof err.name === "string") return err.name;
  return "";
}

function readDirectStatus(err: unknown, ctx?: McpErrorContext): number | null {
  if (typeof ctx?.status === "number" && Number.isFinite(ctx.status)) return ctx.status;
  if (isRecord(err)) {
    // SdkHttpError-like `.status` getter / duck-typed `.status`.
    if (typeof err.status === "number" && Number.isFinite(err.status)) return err.status;
    // SseError-like numeric `.code`.
    if (typeof err.code === "number" && Number.isFinite(err.code)) return err.code;
  }
  return null;
}

function readEffectiveStatus(err: unknown, ctx?: McpErrorContext): number | null {
  const direct = readDirectStatus(err, ctx);
  if (direct !== null) return direct;
  const match = /\bHTTP\s+(\d{3})\b/i.exec(readMessage(err));
  return match ? Number(match[1]) : null;
}

function codeForHttpStatus(status: number): McpErrorCode | null {
  if (status === 401) return "http_401";
  if (status === 403) return "http_403";
  if (status === 404) return "http_404";
  if (status === 429) return "http_429";
  if (status >= 500 && status <= 599) return "http_5xx";
  if (status >= 400 && status <= 499) return "protocol";
  return null;
}

function collectCauseCodes(err: unknown): string[] {
  const codes: string[] = [];
  const seen = new Set<unknown>();
  const visit = (node: unknown): void => {
    if (!isRecord(node) || seen.has(node)) return;
    seen.add(node);
    if (typeof node.code === "string") codes.push(node.code);
    if (node instanceof AggregateError && Array.isArray(node.errors)) {
      for (const entry of node.errors) visit(entry);
    }
    if (node.cause !== undefined) visit(node.cause);
  };
  visit(err);
  return codes;
}

function codeForCauseCode(code: string): McpErrorCode | null {
  const upper = code.toUpperCase();
  if (upper === "ECONNREFUSED") return "connect_refused";
  if (upper === "ENOTFOUND" || upper === "EAI_AGAIN") return "dns";
  if (upper === "ETIMEDOUT" || upper === "UND_ERR_CONNECT_TIMEOUT") return "timeout";
  if (
    upper.startsWith("CERT_") ||
    upper.startsWith("ERR_TLS_") ||
    upper.startsWith("ERR_SSL_") ||
    upper === "DEPTH_ZERO_SELF_SIGNED_CERT" ||
    upper === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ||
    upper === "SELF_SIGNED_CERT_IN_CHAIN"
  ) {
    return "tls";
  }
  if (
    upper === "ECONNRESET" ||
    upper === "EPROTO" ||
    upper === "UND_ERR_SOCKET" ||
    upper === "EHOSTUNREACH" ||
    upper === "ENETUNREACH" ||
    upper === "ENETDOWN"
  ) {
    return "protocol";
  }
  return null;
}

function codeForSdkCode(code: string): McpErrorCode | null {
  switch (code) {
    case "CLIENT_HTTP_AUTHENTICATION":
      return "http_401";
    case "CLIENT_HTTP_FORBIDDEN":
      return "http_403";
    case "CLIENT_HTTP_UNEXPECTED_CONTENT":
    case "CLIENT_HTTP_FAILED_TO_OPEN_STREAM":
    case "CLIENT_HTTP_FAILED_TO_TERMINATE_SESSION":
    case "CLIENT_HTTP_NOT_IMPLEMENTED":
    case "INVALID_RESULT":
    case "UNSUPPORTED_RESULT_TYPE":
    case "INPUT_REQUIRED_ROUNDS_EXCEEDED":
    case "LIST_PAGINATION_EXCEEDED":
    case "METHOD_NOT_SUPPORTED_BY_PROTOCOL_VERSION":
    case "NOT_CONNECTED":
    case "NOT_INITIALIZED":
    case "ALREADY_CONNECTED":
    case "CAPABILITY_NOT_SUPPORTED":
    case "CONNECTION_CLOSED":
    case "SEND_FAILED":
    case "ERA_NEGOTIATION_FAILED":
      return "protocol";
    default:
      return null;
  }
}

function detectCode(err: unknown, status: number | null): McpErrorCode {
  // 1. Explicit/duck-typed/message-derived numeric status.
  if (status !== null) {
    const mapped = codeForHttpStatus(status);
    if (mapped) return mapped;
  }

  // 2. Undici/TCP cause chain (walks .cause and AggregateError.errors).
  for (const causeCode of collectCauseCodes(err)) {
    const mapped = codeForCauseCode(causeCode);
    if (mapped) return mapped;
  }

  const message = readMessage(err);
  const stringCode = readStringCode(err);

  // 3. Timeout text / AbortError / SDK REQUEST_TIMEOUT.
  if (
    stringCode === "REQUEST_TIMEOUT" ||
    readName(err) === "AbortError" ||
    /timed?\s*out|timeout/i.test(message)
  ) {
    return "timeout";
  }

  // 4. Message-only network codes (string-only inputs such as ping results).
  if (/\bECONNREFUSED\b|connection refused/i.test(message)) return "connect_refused";
  if (/\b(?:ENOTFOUND|EAI_AGAIN)\b|getaddrinfo/i.test(message)) return "dns";
  if (/certificate|self[- ]signed|\bTLS\b|\bSSL\b/i.test(message)) return "tls";

  // 5. SDK code family.
  const sdkCode = codeForSdkCode(stringCode);
  if (sdkCode) return sdkCode;

  // 5b. OAuth preflight failures (before any HTTP request): not authorized /
  // no stored credentials — map to the reauthorize hint, not a misleading 401.
  if (
    /OAuth connection is not authorized|OAuth connection has no stored credentials|re-?authori[sz]e required/i.test(
      message,
    )
  ) {
    return "oauth_refresh_failed";
  }

  // 6. Auth-related message text.
  if (/not\s+authori[sz]ed|unauthori[sz]ed|re-?authori[sz]e/i.test(message)) return "http_401";

  return "unknown";
}

export function classifyMcpError(
  err: unknown,
  ctx: McpErrorContext = {},
): McpErrorClassification {
  const status = readEffectiveStatus(err, ctx);
  const code: McpErrorCode =
    ctx.code && isMcpErrorCode(ctx.code) ? ctx.code : detectCode(err, status);
  return {
    code,
    category: CATEGORY_BY_CODE[code],
    retryable: RETRYABLE_BY_CODE[code],
    hintKey: mcpErrorHintKeyFor(code),
    status,
    hostPath: ctx.hostPath ?? null,
  };
}

function lastErrorPhraseFor(classification: McpErrorClassification): string {
  if (classification.code === "http_5xx" && classification.status !== null) {
    return `HTTP ${classification.status} — server error`.slice(0, MAX_SANITIZED_LENGTH);
  }
  return LAST_ERROR_PHRASE[classification.code];
}

/**
 * Classify a failure and derive the persisted/displayable `lastError` phrase.
 * hostPath comes from the sanitized connection URL (origin + pathname only).
 */
export function sanitizeMcpFailure(
  err: unknown,
  connection?: McpFailureConnection,
): { lastError: string; classification: McpErrorClassification } {
  const hostPath = sanitizeUrlForLog(connection?.url) ?? connection?.hostPath ?? null;
  const classification = classifyMcpError(err, {
    phase: connection?.phase,
    status: connection?.status,
    hostPath,
    code: connection?.code,
  });
  return { lastError: lastErrorPhraseFor(classification), classification };
}
