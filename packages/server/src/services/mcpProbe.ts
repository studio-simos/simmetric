// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { isIP } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { assertSafeProbeUrl, createPinnedLookup } from "../utils/ssrfGuard";
import { getEnv } from "../config/env";

/**
 * The fetch a probe transport may use: the global `Response`/`RequestInit`
 * shapes (the SDK's `FetchLike`), so it drops straight into either MCP
 * transport's `fetch` option.
 */
export type McpProbeFetch = (
  url: string | URL,
  init?: RequestInit,
) => Promise<Response>;

export interface PinnedMcpProbeTarget {
  /** Pinned fetch — the only network path a probe transport may take. */
  fetch: McpProbeFetch;
  /** Abort every in-flight socket of the per-probe dispatcher. */
  close: () => Promise<void>;
}

/**
 * Validate an MCP probe target and return the fetch the probe must use.
 *
 * Both probe routes call this — the catalog probe
 * (`POST /api/mcp-marketplace/:entryId/test`) and the connection test
 * (`POST /api/mcp-connections/:connectionId/test`) — so the SSRF posture
 * cannot diverge again. The guard rejects non-http(s) protocols, loopback,
 * RFC1918 private ranges, link-local, IPv6 ULA and cloud-metadata targets,
 * and fails closed when the hostname does not resolve.
 *
 * The connection shares the ONE resolved address the guard validated: the
 * returned fetch keeps the original URL (Host, TLS SNI and certificate
 * verification stay on the real hostname) but routes through an undici Agent
 * whose `lookup` always answers with the pinned IP via `createPinnedLookup`.
 * A TTL-0 rebinding record gets no second chance to redirect the socket.
 *
 * The fetch forces `redirect: "error"` AFTER spreading the caller's init, so
 * neither the SDK's `same-origin` wrapper nor a caller can re-enable redirect
 * following: any 3xx fails closed before a second host is contacted.
 *
 * `close()` destroys the dispatcher, aborting in-flight sockets — which is
 * what the probes' 10-second timeout arm needs. A caller that never closes
 * leaks the pool, so every route closes in `finally`.
 *
 * Private-target posture (quick 261117-stu): by default loopback and RFC1918
 * are rejected. An operator who sets `MCP_PROBE_ALLOW_PRIVATE=true` opts the
 * TWO probe routes into those targets (self-hosted MCP servers on localhost or
 * the LAN). The flag is read HERE, inside the pinned-target helper, so it can
 * never widen install or live connections. Link-local, IPv6 ULA and
 * cloud-metadata targets stay blocked unconditionally.
 */
export async function createPinnedMcpProbeTarget(
  rawUrl: string,
): Promise<PinnedMcpProbeTarget> {
  const allowPrivate = getEnv().MCP_PROBE_ALLOW_PRIVATE === true;
  const pinned = await assertSafeProbeUrl(
    rawUrl,
    allowPrivate
      ? { allowLoopback: true, allowPrivate: true }
      : { allowLoopback: false },
  );

  // The guard pins the FIRST safe resolved address into the rebuilt URL's
  // hostname; IPv6 literals come back bracket-wrapped per RFC 3986.
  const pinnedHostname = pinned.hostname;
  const address =
    pinnedHostname.startsWith("[") && pinnedHostname.endsWith("]")
      ? pinnedHostname.slice(1, -1)
      : pinnedHostname;
  if (isIP(address) === 0) {
    // The guard always pins an IP; this arm is unreachable unless its
    // contract changes — reject rather than connect to an unvalidated name.
    throw new Error("Probe target was not pinned to an IP address");
  }

  const dispatcher = new Agent({
    connect: { lookup: createPinnedLookup(address) },
  });

  // undici's `fetch` speaks its own RequestInit/Response types while the SDK's
  // `FetchLike` speaks the global ones. The shapes are compatible at runtime;
  // the casts keep the global types at this single boundary.
  const pinnedFetch: McpProbeFetch = (input, init) =>
    undiciFetch(input, {
      ...init,
      // MUST come after the spread: a caller's init cannot re-enable following.
      redirect: "error",
      dispatcher,
    } as Parameters<typeof undiciFetch>[1]) as unknown as Promise<Response>;

  return {
    fetch: pinnedFetch,
    close: async () => {
      // `destroy()`, not `close()`: close waits for in-flight requests, while
      // destroy aborts them — the timeout path depends on that.
      await dispatcher.destroy();
    },
  };
}

/**
 * The value persisted as `lastHealthError` on a catalog entry. That column is
 * readable by ANY authenticated user through `GET /api/mcp-marketplace` and
 * its detail route, so it must never carry the raw transport error — which can
 * contain resolved internal IPs, ports or other topology. The detailed message
 * is logged server-side instead.
 */
export function redactProbeError(rawError: string | undefined): string {
  if (!rawError) return "Probe failed";
  if (/timed out|timeout/i.test(rawError)) return "Probe timed out";
  return "Probe failed: could not reach the server";
}
