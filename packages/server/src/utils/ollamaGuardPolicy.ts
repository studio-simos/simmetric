// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Shared SSRF policy for the two places that probe a wizard-supplied Ollama
 * endpoint: POST /api/system/probe-llm and the post-commit Provider seed in
 * POST /api/system/initialize. Both are reachable while setup mode is active
 * and both trigger an outbound request, so they must answer the same
 * question: which loopback/private targets may this URL reach?
 *
 * Rules:
 *  - loopback (127/8, ::1) opens only for the operator-configured
 *    OLLAMA_BASE_URL host or the documented localhost:11434 default — an
 *    arbitrary `127.0.0.1:<port>` from the wizard stays closed (no port scan
 *    of the server's own loopback);
 *  - RFC1918 opens only for the configured host and only with
 *    LLM_PROBE_ALLOW_PRIVATE=true;
 *  - link-local, IPv6 ULA and cloud-metadata targets stay blocked by
 *    assertSafeProbeUrl regardless of these options.
 *
 * Keep this the single source: a divergence between the probe and the seed
 * is exactly the kind of gap the scoped relaxation was meant to avoid.
 */

/** Host (hostname:port) of an absolute URL, or null when it does not parse. */
function hostOf(raw: string): string | null {
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}

/** Loopback targets the setup wizard may legitimately use for Ollama. */
const DEFAULT_LOCAL_OLLAMA_HOSTS = new Set([
  "localhost:11434",
  "127.0.0.1:11434",
  "[::1]:11434",
]);

export type OllamaGuardOptions = {
  allowLoopback: boolean;
  allowPrivate: boolean;
};

export function ollamaGuardOptions(
  endpoint: { type: string; baseUrl: string },
  envOllamaBaseUrl: string,
  allowPrivateFlag: boolean,
): OllamaGuardOptions {
  const requestedHost = hostOf(endpoint.baseUrl);
  const configuredHost = hostOf(envOllamaBaseUrl);
  const isOllama = endpoint.type === "ollama";
  const isConfiguredOllama =
    isOllama && requestedHost !== null && requestedHost === configuredHost;
  const isDefaultLocalOllama =
    isOllama && requestedHost !== null && DEFAULT_LOCAL_OLLAMA_HOSTS.has(requestedHost);
  return {
    allowLoopback: isConfiguredOllama || isDefaultLocalOllama,
    allowPrivate: isConfiguredOllama && allowPrivateFlag === true,
  };
}
