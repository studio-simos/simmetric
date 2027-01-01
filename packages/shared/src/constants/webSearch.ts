// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-03/SEARCH-05, D-08) — the closed web-search error
 * taxonomy shared by the server classifier and the frontend test-result
 * normalizer. One list so a code added or renamed on the server cannot drift
 * silently from the client's fail-closed mirror.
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
