// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-05, D-12/D-13) — sanitized web-search failure log.
 *
 * One log point shared by the runtime `searchSearXNG` and the admin
 * `POST /api/system/settings/web-search-test` endpoint. SECURITY (T-292-08):
 * metadata carries ONLY `host` + `path` (from the normalized URL — never a
 * query string, hash or userinfo), `code`, optional numeric `status`,
 * `durationMs`, `source`, and an optional sanitized 200-char `bodyPreview`.
 * The search query, API keys, headers, full body and stack are never logged.
 * No log is emitted on success (D-13).
 */

import { logger } from "../utils/logger";
import type { WebSearchTestResult } from "./webSearchErrorClassifier";

const MAX_BODY_PREVIEW_CHARS = 200;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const WHITESPACE_RUNS = /\s+/g;

// Sensitive header lines: redacted per line BEFORE whitespace collapsing so a
// multi-token value (`Authorization: Digest username="alice", response="..."`,
// `cookie: session=...; other=1`) cannot leak past the first space or quote.
const HEADER_SECRET_LINE =
  /^[ \t]*(authorization|proxy-authorization|cookie|set-cookie)[ \t]*:[ \t]*.*$/gim;
// Quoted JSON string values: capture the whole quoted value including spaces
// (and escaped quotes) so a passphrase cannot leak.
const QUOTED_SECRET_PAIR =
  /"([A-Za-z0-9_.-]*(?:key|token|secret|password|cookie|session|authorization))"\s*:\s*"(?:\\.|[^"\\])*"/gi;
const AUTHORIZATION_VALUE =
  /\bauthorization["']?\s*[:=]\s*["']?(?:[A-Za-z]+\s+)?[^\s,;&"']+/gi;
const BEARER_TOKEN = /\bbearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_PAIR =
  /\b([A-Za-z0-9_.-]*(?:key|token|secret|password|cookie|session|authorization))["']?\s*[:=]\s*["']?[^\s,;&"']+/gi;

/**
 * Sanitize an upstream response body for the log preview:
 *  - coerce a string directly, otherwise JSON.stringify (String fallback);
 *  - redact sensitive header lines (Authorization, Proxy-Authorization,
 *    Cookie, Set-Cookie) per line BEFORE whitespace collapsing — a header
 *    value can carry spaces, commas and quotes;
 *  - collapse whitespace runs to a single space and strip control characters
 *    (U+0000–U+001F, U+007F), then trim;
 *  - redact quoted JSON secret values (which may contain spaces), Bearer
 *    tokens, Authorization values and key/token/secret/password/cookie/
 *    session/authorization pairs (case-insensitive) — keeping the name,
 *    replacing the value with `[redacted]`;
 *  - slice to `maxChars` (default 200).
 *
 * Unlike `sanitizeMcpErrorText`, JSON/HTML bodies are preserved (no cut at
 * `{` or `<`) — Pitfall 11.
 */
export function sanitizeBodyPreview(
  body: unknown,
  maxChars: number = MAX_BODY_PREVIEW_CHARS,
): string {
  let text: string;
  if (typeof body === "string") {
    text = body;
  } else if (body === null || body === undefined) {
    text = "";
  } else {
    try {
      const serialized = JSON.stringify(body);
      text = typeof serialized === "string" ? serialized : String(body);
    } catch {
      text = String(body);
    }
  }

  // Header lines first, while newlines still delimit them.
  text = text.replace(HEADER_SECRET_LINE, "$1: [redacted]");

  text = text.replace(WHITESPACE_RUNS, " ").replace(CONTROL_CHARS, "").trim();

  // Quoted JSON values capture the whole string, spaces included, before the
  // unquoted token forms run.
  text = text.replace(
    QUOTED_SECRET_PAIR,
    (_match: string, name: string) => `"${name.toLowerCase()}=[redacted]"`,
  );
  // Authorization value (may carry a scheme + token). Optional quotes cover
  // JSON bodies (`"Authorization": "Bearer ..."`).
  text = text.replace(AUTHORIZATION_VALUE, "authorization=[redacted]");
  // Bare Bearer tokens.
  text = text.replace(BEARER_TOKEN, "Bearer [redacted]");
  // key= / token= / secret= / password= / cookie= / session= pairs, in both
  // query/form encoding and JSON (`"apikey": "..."`).
  text = text.replace(
    SECRET_PAIR,
    (_match: string, name: string) => `${name.toLowerCase()}=[redacted]`,
  );

  return text.slice(0, maxChars);
}

export interface WebSearchFailureLogInput {
  /** Normalized URL; omitted/null when the base URL failed normalization. */
  url?: URL | null;
  result: WebSearchTestResult;
  durationMs: number;
  /** Raw response body (only when one exists) — sanitized into bodyPreview. */
  body?: unknown;
  source: "runtime" | "test";
}

/**
 * The single failure-log point. A no-op on success; warn for 4xx/timeout/
 * network/invalid_url; error for 5xx/unexpected_response. Logs one metadata
 * object — host+path, code, optional status, durationMs, source and optional
 * sanitized bodyPreview.
 */
export function logWebSearchFailure(input: WebSearchFailureLogInput): void {
  const { url, result, durationMs, body, source } = input;
  if (result.ok) return;

  const metadata: Record<string, unknown> = {
    host: url ? url.host : null,
    path: url ? url.pathname : null,
    code: result.code,
    durationMs,
    source,
  };
  if (typeof result.status === "number") {
    metadata.status = result.status;
  }
  const bodyPreview = sanitizeBodyPreview(body);
  if (bodyPreview !== "") {
    metadata.bodyPreview = bodyPreview;
  }

  const useError =
    result.code === "unexpected_response" || (result.status ?? 0) >= 500;
  if (useError) {
    logger.error("[web_search] search failed", metadata);
  } else {
    logger.warn("[web_search] search failed", metadata);
  }
}
