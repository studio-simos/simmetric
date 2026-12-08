// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-06, D-08) — air-gap egress guard for image engines.
 *
 * `NETWORK_EGRESS_BLOCKED` is the operator-facing air-gap switch (typed in
 * config/env.ts since Plan 263-01). The guard is the single decision point
 * and reads the env injectable so tests can pin both arms without mutating
 * the process environment (CI's air-gap job runs the whole suite with the
 * switch on).
 *
 * The decision keys on the RESOLVED destination, never on the engine label:
 * a provider labelled `a1111` pointed at a public host is still egress. The
 * base URL is resolved once through the repository's SSRF guard (which also
 * refuses cloud-metadata/link-local/ULA targets unconditionally); the pinned
 * IP then classifies as local (loopback/RFC1918) or public. Every adapter must
 * call this before any HTTP connect.
 */

import { isIP } from "node:net";
import { assertSafeProbeUrl } from "../../utils/ssrfGuard";
import { ImageEngineError } from "./types";

/**
 * The repo's truthy-string semantics (config/env.ts `envBoolean`): absent =
 * false; `false`, `0`, `no`, `off`, and the empty string = false; anything
 * else = true.
 */
export function isImageEgressBlocked(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.NETWORK_EGRESS_BLOCKED;
  if (raw === undefined) return false;
  return !["false", "0", "no", "off", ""].includes(
    String(raw).trim().toLowerCase(),
  );
}

/** Strip the IPv6 brackets WHATWG URL keeps in `.hostname`. */
function bareHost(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/**
 * Classify a RESOLVED (pinned IP-literal) destination as machine/private
 * (true) or public (false). The SSRF guard has already refused cloud
 * metadata, link-local, ULA and 0.0.0.0/8, so the remaining families are
 * loopback, RFC1918 and true public addresses.
 */
export function isLocalImageDestination(host: string): boolean {
  const bare = bareHost(host);
  const family = isIP(bare);
  if (family === 4) {
    const [a, b] = bare.split(".").map((part) => Number.parseInt(part, 10));
    if (a === undefined || b === undefined) return false;
    if (a === 127 || a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true; // link-local (guard refuses metadata)
    if (a === 0) return true;
    return false;
  }
  if (family === 6) {
    const lower = bare.toLowerCase();
    return (
      lower === "::1" ||
      lower === "0:0:0:0:0:0:0:1" ||
      lower === "::" ||
      lower === "0:0:0:0:0:0:0:0"
    );
  }
  // The SSRF guard always pins to an IP literal; anything else is fail-closed
  // toward "public" rather than silently local.
  return false;
}

/**
 * Validate an image engine's base URL and apply the air-gap decision to its
 * RESOLVED destination. Returns the pinned URL (the caller connects to the
 * validated IP, never re-resolving the hostname).
 *
 * Throws `image.egress_blocked` when the switch is on and the destination is
 * public. The SSRF guard's own errors (invalid URL, cloud-metadata/link-local/
 * ULA) propagate and are mapped by the adapter.
 */
export async function assertImageEgressAllowed(
  baseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<URL> {
  // Resolve/validate FIRST: metadata/link-local/ULA are refused
  // unconditionally, and the returned URL is pinned to the resolved IP so the
  // classification below cannot be fooled by a label or a DNS rebind.
  const validated = await assertSafeProbeUrl(baseUrl, {
    allowLoopback: true,
    allowPrivate: true,
  });
  if (isImageEgressBlocked(env) && !isLocalImageDestination(validated.hostname)) {
    throw new ImageEngineError(
      "image.egress_blocked",
      "Image generation egress is blocked by the air-gap policy",
      { retryable: false },
    );
  }
  return validated;
}
