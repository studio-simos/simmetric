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

/** The host is a dotted-quad IPv4 literal. Leading zeros are refused (some
 *  resolvers read `010.0.0.1` as octal), so an ambiguous spelling fails toward
 *  ONLINE rather than being classified local by prefix. */
function isIpv4Literal(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

function isLoopbackHost(host: string): boolean {
  if (LOCAL_LOOPS.has(host)) return true;
  // A literal only: `127.0.0.1.evil.com` is a DNS name and must NOT match. The
  // numeric shorthand forms (`127.1`, `2130706433`, `0177.0.0.1`) reach here
  // already canonicalized to `127.0.0.1` by the URL parser in destinationHost.
  if (isIpv4Literal(host) && host.startsWith("127.")) return true;
  if (host.startsWith("[::1]")) return true;
  // 0.0.0.0 / :: unspecified binds are machine-local by definition.
  if (host === "0.0.0.0" || host === "[::]" || host === "::") return true;
  return false;
}

function isPrivateV4(host: string): boolean {
  // RFC1918 + link-local — a dotted-quad literal only; a DNS name starting with
  // the same octets (`10.example.com`) is NOT private.
  if (!isIpv4Literal(host)) return false;
  if (host.startsWith("10.") || host.startsWith("192.168.") || host.startsWith("169.254.")) {
    return true;
  }
  const m = /^172\.(1[6-9]|2\d|3[01])\./.exec(host);
  return !!m;
}

/** Extract the host part of an http(s) URL string. The WHATWG parser
 *  canonicalizes numeric IPv4 spellings (`127.1`, `2130706433`,
 *  `0177.0.0.1` → `127.0.0.1`), which is exactly the ambiguity a prefix match
 *  gets wrong; the regex fallback covers a string the parser rejects. */
function destinationHost(url: string): string {
  const trimmed = url.trim();
  // A scheme-less provider base URL (`api.example.com:11434`, the spelling
  // ollama-js tolerates) must classify the same as its http form — otherwise
  // the parser throws, the host comes back empty, and a public FQDN is read as
  // local. Normalize the missing scheme before parsing.
  // Scheme detection must not rely on `://` (`http:host`, `http:/host`) nor on a
  // bare colon (`host:port` reads as a scheme — dots are legal in scheme names).
  // Only http(s) is parsed as written; any other transport keeps its own
  // scheme, and a scheme-less host:port is prefixed.
  const hasHttpScheme = /^https?:/i.test(trimmed);
  const hasOtherScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  const candidate =
    hasHttpScheme || hasOtherScheme ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.hostname) return parsed.hostname.toLowerCase();
  } catch {
    // fall through to the regex
  }
  const m = /^https?:\/\/([^/?#]+)/i.exec(candidate);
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
  // Single-label names are the repo's compose convention (`http://ollama:11434`
  // is the shipped default). A bare label cannot be resolved by the public DNS
  // unless the deployment's own search domain appends a suffix, which is an
  // operator-controlled choice — RESIDUAL ASSUMPTION: a deployment whose
  // resolver expands `ollama` to a public FQDN would have its ledger read as
  // local. `.local` / `.home.arpa` are the only suffixes with an RFC guarantee.
  if (!host.includes(".")) return true;
  if (host.endsWith(".local") || host.endsWith(".home.arpa")) {
    return true;
  }
  return false;
}

/**
 * True iff the model name is an Ollama cloud-relayed model.
 *
 * Ollama cloud models carry a `cloud` tag suffix: the bare `:cloud` tag
 * (`glm-5.3:cloud`, `deepseek-v4:pro:cloud`) or a `<variant>-cloud` tag
 * (`gpt-oss:120b-cloud`, `deepseek-v4.1-flash:1017-cloud`). The local daemon
 * relays these payloads to ollama.com, so every cloud-vs-local classification
 * (model discovery `isLocal`, privacy ledger, DLP egress, env fallback) must
 * use THIS predicate — a bare `endsWith(":cloud")` test misclassified the
 * `-cloud` tags as local/air-gapped.
 *
 * Only the final `:`-separated segment (the Ollama tag) is inspected, so a
 * local model whose name merely contains "cloud" (`my-cloud:latest`) stays
 * local. A tagless name ending in `-cloud` matches too (fail-safe toward
 * ONLINE for privacy classification).
 */
export function isCloudModelName(model: string | null | undefined): boolean {
  if (typeof model !== "string") return false;
  const name = model.trim().toLowerCase();
  if (!name) return false;
  const colon = name.lastIndexOf(":");
  const tag = colon >= 0 ? name.slice(colon + 1) : name;
  return tag === "cloud" || tag.endsWith("-cloud");
}

/**
 * The LEDGER's online decision (PRIVLOG-01): cloud-relayed (`:cloud` /
 * `-cloud` tag) marks ONLINE even when the transport daemon is local, else
 * URL classification.
 */
function isOnlineDestination(url: string, isCloudModel = false): boolean {
  if (isCloudModel) return true;
  return !isLocalDestination(url);
}