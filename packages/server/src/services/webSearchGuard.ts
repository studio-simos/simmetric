// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 292 (SEARCH-03/SEARCH-05, D-07/D-08) — one guarded fetch path shared
 * by the runtime `searchSearXNG` and the admin `web-search-test` endpoint.
 *
 * Both callers resolve the same configured `searxng_url`, so both must run the
 * same SSRF guard and DNS pinning: `assertSafeProbeUrl` validates the resolved
 * address (cloud-metadata, link-local and ULA targets stay blocked; loopback
 * and RFC1918 are allowed for the internal compose/SearXNG instance) and the
 * returned IP is pinned through `createPinnedLookup`, keeping Host/TLS SNI on
 * the original hostname (Pitfall 6). This is the single seam that prevents the
 * admin test and the runtime from disagreeing about a configured URL.
 */

import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import { assertSafeProbeUrl, createPinnedLookup } from "../utils/ssrfGuard";

export type SearxngGuardErrorCode = "invalid_url" | "dns";

export interface SearxngRequestAgents {
  httpAgent?: HttpAgent;
  httpsAgent?: HttpsAgent;
}

export type SearxngGuardResult =
  | { ok: true; agents: SearxngRequestAgents }
  | { ok: false; code: SearxngGuardErrorCode };

/**
 * Validate a normalized SearXNG URL with the SSRF guard and build the pinned
 * request agents for it. A guard rejection is a classified failure — never an
 * outbound request. `Could not resolve hostname` maps to `dns`; every other
 * guard rejection (cloud-metadata/link-local/ULA/blocked range) maps to
 * `invalid_url`, matching the admin test route's historical contract.
 */
export async function guardSearxngRequest(
  normalized: URL,
): Promise<SearxngGuardResult> {
  try {
    // The guard returns a URL whose hostname is the pinned IP; we only
    // consume that IP and connect to the ORIGINAL normalized URL through a
    // pinned lookup (keeps Host/SNI intact).
    const safeUrl = await assertSafeProbeUrl(normalized.toString(), {
      allowLoopback: true,
      allowPrivate: true,
    });
    const hostname = safeUrl.hostname;
    const pinnedIp =
      hostname.startsWith("[") && hostname.endsWith("]")
        ? hostname.slice(1, -1)
        : hostname;
    const lookup = createPinnedLookup(pinnedIp);
    const agents: SearxngRequestAgents =
      normalized.protocol === "https:"
        ? { httpsAgent: new HttpsAgent({ lookup }) }
        : { httpAgent: new HttpAgent({ lookup }) };
    return { ok: true, agents };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      code: message === "Could not resolve hostname" ? "dns" : "invalid_url",
    };
  }
}
