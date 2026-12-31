// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-03/SEARCH-05, D-08) — pure web-search error classifier.
 *
 * Leaf purity: no imports, no I/O, no logger, no clock. Callers hand in the
 * raw axios response/error or thrown value; this module maps it to the closed
 * twelve-code taxonomy and emits ONLY fixed short phrases.
 *
 * SECURITY (T-292-04 / T-292-07): `detail` is ALWAYS one of the fixed phrases
 * below — never `err.message`, an upstream body, a header, a query or a key.
 * Runtime `searchSearXNG` and the admin test endpoint both consume this module;
 * there is no parallel mapping (D-08).
 */

export const WEB_SEARCH_ERROR_CODES = [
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

export type WebSearchErrorCode = (typeof WEB_SEARCH_ERROR_CODES)[number];

export interface WebSearchTestResult {
  ok: boolean;
  code: WebSearchErrorCode;
  status?: number;
  detail?: string;
}

/** Fixed, sanitized phrase per code — never derived from upstream text. */
export const WEB_SEARCH_DETAIL: Record<WebSearchErrorCode, string> = {
  ok: "Search OK",
  json_disabled: "JSON output is disabled in settings.yml search.formats",
  unauthorized: "SearXNG requires authentication",
  not_found: "SearXNG search path not found",
  rate_limited: "SearXNG rate limit exceeded",
  timeout: "Request to SearXNG timed out",
  dns: "SearXNG host name could not be resolved",
  connection_refused: "SearXNG connection refused or unreachable",
  tls: "SearXNG TLS certificate could not be verified",
  invalid_url: "Invalid SearXNG URL",
  http_error: "SearXNG returned an unexpected HTTP status",
  unexpected_response:
    "SearXNG response is missing the JSON results array",
};

export function isWebSearchErrorCode(
  value: unknown,
): value is WebSearchErrorCode {
  return (
    typeof value === "string" &&
    (WEB_SEARCH_ERROR_CODES as readonly string[]).includes(value)
  );
}

function failure(
  code: Exclude<WebSearchErrorCode, "ok">,
  status?: number,
): WebSearchTestResult {
  return status === undefined
    ? { ok: false, code, detail: WEB_SEARCH_DETAIL[code] }
    : { ok: false, code, status, detail: WEB_SEARCH_DETAIL[code] };
}

/**
 * Map an upstream HTTP status + parsed body into the closed taxonomy.
 * 200 with a `results` array is ok (an empty array is still ok); 200 without
 * an array is `unexpected_response`; 401/403/404/429 have dedicated codes;
 * every other status is `http_error` carrying the numeric status.
 */
export function classifyWebSearchResponse(
  status: number,
  body: unknown,
): WebSearchTestResult {
  if (status === 200) {
    const results =
      typeof body === "object" && body !== null
        ? (body as { results?: unknown }).results
        : undefined;
    if (Array.isArray(results)) {
      return { ok: true, code: "ok", status: 200 };
    }
    return failure("unexpected_response", 200);
  }
  if (status === 401) return failure("unauthorized", status);
  if (status === 403) return failure("json_disabled", status);
  if (status === 404) return failure("not_found", status);
  if (status === 429) return failure("rate_limited", status);
  return failure("http_error", status);
}

function collectErrorCodes(err: unknown): string[] {
  const codes: string[] = [];
  const seen = new Set<unknown>();
  let node: unknown = err;
  for (let depth = 0; depth < 4 && typeof node === "object" && node !== null; depth++) {
    if (seen.has(node)) break;
    seen.add(node);
    const record = node as { code?: unknown; cause?: unknown };
    if (typeof record.code === "string") codes.push(record.code);
    node = record.cause;
  }
  return codes;
}

const TIMEOUT_CODES = new Set(["ECONNABORTED", "ETIMEDOUT", "ERR_CANCELED"]);
const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN"]);
const CONNECTION_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
]);
const TLS_CODES = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function isTlsCode(code: string): boolean {
  return TLS_CODES.has(code) || code.startsWith("ERR_SSL_") || code.startsWith("ERR_TLS_");
}

/**
 * Map a thrown axios/network error into the closed taxonomy.
 * An axios-style `response.status` delegates to `classifyWebSearchResponse`;
 * otherwise the error/cause code maps to timeout/dns/connection_refused/tls;
 * an Error whose message is exactly "Invalid URL" maps to `invalid_url`;
 * everything else is `http_error` with no status.
 */
export function classifyWebSearchError(err: unknown): WebSearchTestResult {
  if (typeof err === "object" && err !== null && "response" in err) {
    const response = (err as { response?: { status?: unknown; data?: unknown } })
      .response;
    if (
      response &&
      typeof response.status === "number" &&
      Number.isFinite(response.status)
    ) {
      return classifyWebSearchResponse(response.status, response.data);
    }
  }

  const codes = collectErrorCodes(err);
  for (const code of codes) {
    if (TIMEOUT_CODES.has(code)) return failure("timeout");
    if (DNS_CODES.has(code)) return failure("dns");
    if (CONNECTION_CODES.has(code)) return failure("connection_refused");
    if (isTlsCode(code)) return failure("tls");
  }

  if (err instanceof Error && err.message === "Invalid URL") {
    return failure("invalid_url");
  }

  return failure("http_error");
}

/**
 * The ONE runtime phrase map: `searchSearXNG` converts the classifier's code
 * into the SkillResult error string. The three legacy phrases (json_disabled,
 * timeout, unexpected_response) are byte-identical to the pre-292 strings.
 */
export function webSearchRuntimeError(code: WebSearchErrorCode): string {
  switch (code) {
    case "ok":
      return "";
    case "json_disabled":
      return "SearXNG JSON format not enabled — check settings.yml search.formats";
    case "timeout":
      return "Web search timeout";
    case "unexpected_response":
      return "Web search failed: invalid response from SearXNG";
    case "unauthorized":
      return "Web search failed: SearXNG requires authentication";
    case "not_found":
      return "Web search failed: SearXNG search path not found";
    case "rate_limited":
      return "Web search failed: SearXNG rate limit exceeded";
    case "dns":
      return "Web search failed: could not resolve SearXNG host";
    case "connection_refused":
      return "Web search failed: SearXNG connection refused or unreachable";
    case "tls":
      return "Web search failed: SearXNG TLS error";
    case "invalid_url":
      return "Web search failed: invalid SearXNG URL";
    case "http_error":
      return "Web search failed: SearXNG returned an error";
  }
}
