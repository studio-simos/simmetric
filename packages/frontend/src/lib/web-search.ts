// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export const SEARCH_PROVIDERS = ["searxng", "tavily"] as const;

/**
 * Internal SearXNG container on the compose network (D-10/D-11). The panel
 * preset fills the draft with this base URL and previews the request the
 * server derives from it: the base itself is never the request URL.
 */
export const INTERNAL_SEARXNG_BASE_URL = "http://searxng:8080";
export const INTERNAL_SEARXNG_TEMPLATE = "http://searxng:8080/search?q=%s&format=json";

export type SearchProvider = (typeof SEARCH_PROVIDERS)[number];

export function isSearchProvider(value: unknown): value is SearchProvider {
  return typeof value === "string" && (SEARCH_PROVIDERS as readonly string[]).includes(value);
}

export type ResolvedSearchProvider =
  { kind: "known"; provider: SearchProvider } | { kind: "unknown"; value: string };

/**
 * The server reads the stored value as `value || "searxng"`, and then dispatches
 * only on `searxng` and `tavily` — anything else makes the search fail with
 * "Unknown web search provider". So an unknown value is neither an error to
 * hide nor a reason to fall back silently: the panel shows it for what it is.
 */
export function resolveSearchProvider(stored: string): ResolvedSearchProvider {
  // `value || "searxng"` on the server: only the empty string falls back.
  // `"   "` is truthy there, so trimming it here would present a value the
  // server rejects as if it were the default.
  if (stored === "") return { kind: "known", provider: "searxng" };
  return isSearchProvider(stored)
    ? { kind: "known", provider: stored }
    : { kind: "unknown", value: stored };
}

/**
 * Closed mirror of the server's `WEB_SEARCH_ERROR_CODES` (D-08). The client
 * keeps its own copy instead of importing server code; a code out of this set
 * fails closed to `null` and renders the localized unknown fallback.
 */
export const WEB_SEARCH_TEST_CODES = [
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
] as const;

export type WebSearchTestCode = (typeof WEB_SEARCH_TEST_CODES)[number];

export function isWebSearchTestCode(value: unknown): value is WebSearchTestCode {
  return (
    typeof value === "string" && (WEB_SEARCH_TEST_CODES as readonly string[]).includes(value)
  );
}

export interface WebSearchTestResult {
  ok: boolean;
  code: WebSearchTestCode | null;
  status: number | null;
}

/**
 * Three unambiguous outcomes: `null` (no test ran yet), a validated result
 * from the closed code set, or a fixed failure key. No server text travels
 * through this union.
 */
export type WebSearchTestOutcome =
  | { kind: "result"; result: WebSearchTestResult; ms: number }
  | { kind: "failure"; key: "settings.webSearch.testFailed" | "settings.adminOnly" };

/**
 * Strict fail-closed normalizer for `POST /system/settings/web-search-test`.
 * `detail` is accepted in the payload and discarded: it is never stored or
 * rendered. Unknown codes become `null`; `status` survives only as a finite
 * positive integer.
 */
export function normalizeWebSearchTestResult(raw: unknown): WebSearchTestResult | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const ok = record["ok"];
  const code = record["code"];
  if (typeof ok !== "boolean" || typeof code !== "string") return null;
  const rawStatus = record["status"];
  const status =
    typeof rawStatus === "number" &&
    Number.isFinite(rawStatus) &&
    Number.isInteger(rawStatus) &&
    rawStatus > 0
      ? rawStatus
      : null;
  return {
    ok,
    code: isWebSearchTestCode(code) ? code : null,
    status,
  };
}

/**
 * Map a validated result to its localized key. Only closed codes reach a
 * `testError.<code>` key; `http_error` needs a numeric status or it falls
 * back to the generic unknown copy.
 */
export function webSearchTestMessageKey(
  result: WebSearchTestResult,
  ms: number,
): { key: string; params?: Record<string, number> } {
  if (result.ok === true && result.code === "ok") {
    return result.status === null
      ? { key: "settings.webSearch.testOkNoStatus", params: { ms } }
      : { key: "settings.webSearch.testOk", params: { status: result.status, ms } };
  }
  if (result.code !== null && result.code !== "ok") {
    if (result.code === "http_error") {
      if (result.status === null) return { key: "settings.webSearch.testError.unknown" };
      return {
        key: "settings.webSearch.testError.http_error",
        params: { status: result.status },
      };
    }
    return { key: `settings.webSearch.testError.${result.code}` };
  }
  return { key: "settings.webSearch.testError.unknown" };
}
