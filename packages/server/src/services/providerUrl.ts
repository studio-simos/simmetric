// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { EndpointType } from "@simmetric-chat/shared";

/**
 * Phase 258 (PROV-05, D-04) — the single outbound URL builder.
 *
 * The rule is deliberately one sentence: if the (trimmed) base URL already
 * ends in a version segment, append only the endpoint; otherwise append the
 * protocol's default version and then the endpoint. Non-version prefixes
 * (`/api/paas`, `/inference/openai`, …) are never dropped, so a vendor like
 * Z.AI (`/api/paas/v4`) and OpenCode (`/inference/openai/v1`) keep their path.
 *
 * Only the LAST version segment counts: `/v1/api/v2` ends in `v2`, so the
 * endpoint is appended once. No URL-object resolution is used here — an
 * absolute path would replace the base path entirely and lose every prefix.
 */
const DEFAULT_VERSION: Record<EndpointType, string> = {
  openai: "v1",
  anthropic: "v1",
  gemini: "v1beta",
};

const TRAILING_VERSION = /\/v\d+(?:beta|alpha)?$/i;

/**
 * Compose an absolute provider URL from a stored base URL, the effective
 * protocol, and the endpoint path (e.g. `/models`, `/chat/completions`).
 */
export function buildProviderUrl(
  baseUrl: string,
  endpointType: EndpointType,
  endpointPath: string,
): string {
  const base = baseUrl
    .trim()
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  const path = endpointPath.startsWith("/") ? endpointPath : `/${endpointPath}`;
  if (TRAILING_VERSION.test(base)) return `${base}${path}`;
  return `${base}/${DEFAULT_VERSION[endpointType]}${path}`;
}
