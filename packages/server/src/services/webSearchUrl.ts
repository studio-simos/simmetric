// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-03/SEARCH-04, D-11) — shared SearXNG URL normalizer.
 *
 * Leaf purity: no I/O, no logger, no clock. Runtime `searchSearXNG` and the
 * admin `POST /api/system/settings/web-search-test` endpoint both build their
 * request from this helper, so the documented template
 * `http://searxng:8080/search?q=%s&format=json` is the real rendering of the
 * request. Query params (`q`, `format=json`, `pageno=1`) are built by the
 * callers — this helper NEVER adds them.
 */

/** 10s request bound shared by the runtime SearXNG search and the admin test. */
export const SEARXNG_TIMEOUT_MS = 10_000;

/**
 * Normalize a configured SearXNG base URL for the search request.
 *
 * Rules (D-11):
 *  - trim the input and parse with `new URL`;
 *  - reject parse failures, non-http(s) schemes and credential-bearing URLs
 *    (username/password) — returns null (callers map to `invalid_url`);
 *  - strip any query string and hash fragment (D-11 ordering: callers then
 *    attach the server-built `q`, `format=json`, `pageno=1`);
 *  - normalize the pathname: collapse repeated slashes, strip trailing
 *    slashes; an empty path becomes `/search`; a path already ending in
 *    `/search` is kept unchanged (idempotent — never `/search/search`);
 *    any other sub-path gets `/search` appended (`/searx` → `/searx/search`,
 *    `/searchx` → `/searchx/search`).
 */
export function normalizeSearxngUrl(raw: string): URL | null {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  parsed.search = "";
  parsed.hash = "";
  const collapsed = parsed.pathname.replace(/\/{2,}/g, "/");
  const stripped = collapsed.replace(/\/+$/, "");
  if (stripped === "") {
    parsed.pathname = "/search";
  } else if (stripped.endsWith("/search")) {
    parsed.pathname = stripped;
  } else {
    parsed.pathname = `${stripped}/search`;
  }
  return parsed;
}
