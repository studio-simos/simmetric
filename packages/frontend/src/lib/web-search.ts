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
