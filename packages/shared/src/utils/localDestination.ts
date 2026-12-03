// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 221 (PRIVLOG-01): destination classification for the privacy ledger.
 *
 * PURE string logic — no DNS, no network, no async. "Local" = the request
 * destination is inside the machine / private compose network (loopback,
 * RFC1918, link-local 169.254/16, docker-style single-label service
 * hostnames, `.local` mDNS) or is NOT an http(s) URL (unix/host paths).
 * Everything public (api.openai.com, a remote Ollama on a public host) is
 * ONLINE.
 *
 * IMPORTANT semantics: an Ollama `:cloud` model rides the LOCAL daemon but
 * the daemon RELAYS the payload to ollama.com — callers MUST pass
 * `isCloudModel=true` so isOnlineDestination returns ONLINE regardless of
 * the URL (the URL classifier alone would lie to the user; the `:cloud`
 * suffix is the app-visible marker of that relay).
 *
 * This helper is LEDGER-ONLY: the workspace `localLLMOnly` enforcement
 * (orchestrator) keeps its own pre-existing provider-type semantics —
 * byte-frozen, never routed through this module.
 */

const LOCAL_LOOPS = new Set(["localhost", "[::1]", "::1", "localhost.local"]);

function isLoopbackHost(host: string): boolean {
  if (LOCAL_LOOPS.has(host)) return true;
  if (host.startsWith("127.")) return true;
  if (host.startsWith("[::1]")) return true;
  // 0.0.0.0 / :: unspecified binds are machine-local by definition.
  if (host === "0.0.0.0" || host === "[::]" || host === "::") return true;
  return false;
}

function isPrivateV4(host: string): boolean {
  // RFC1918 + link-local — dot-numbered v4 hosts only; the caller has already
  // stripped brackets/ports.
  if (host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.")) {
    return true;
  }
  const m = /^172\.(1[6-9]|2\d|3[01])\./.exec(host);
  return !!m;
}

/** Extract the host part of an http(s) URL string (no URL parser — pure; a
 * non-URL or non-http(s) string returns "" → treated as local by callers that
 * decide, because stdio/host transports never leave the machine). */
function destinationHost(url: string): string {
  const m = /^https?:\/\/([^/?#]+)/i.exec(url.trim());
  if (!m) return "";
  const rest = m[1] ?? "";
  const at = rest.lastIndexOf("@");
  return (at >= 0 ? rest.slice(at + 1) : rest).split(":")[0]!.toLowerCase();
}

/**
 * True iff the destination URL stays on the machine / private network.
 * A empty-unparseable host (non-http(s) transport) is LOCAL — host transports
 * (stdio/unix) cannot leave the machine by construction (fail-safe toward
 * "local": an unclassified destination must NEVER inflate the online log).
 */
export function isLocalDestination(url: string): boolean {
  const host = destinationHost(url);
  if (!host) return true; // non-http(s) transport — never leaves the machine
  if (isLoopbackHost(host)) return true;
  if (isPrivateV4(host)) return true;
  // Docker/compose service names + .local mDNS + *.home-style suffix: a
  // dot-less host cannot be resolved on the public internet.
  if (!host.includes(".")) return true;
  if (host.endsWith(".local")) return true;
  return false;
}

/**
 * The LEDGER's online decision (PRIVLOG-01): cloud-relayed (`:cloud`) marks
 * ONLINE even when the transport daemon is local, else URL classification.
 */
function isOnlineDestination(url: string, isCloudModel = false): boolean {
  if (isCloudModel) return true;
  return !isLocalDestination(url);
}