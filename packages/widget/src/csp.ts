// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-12, D-07/D-11) — Content-Security-Policy for the
 * widget loader document.
 *
 * The document is framed by an external site inside a sandboxed iframe (an
 * OPAQUE origin), so the `self` keyword would match nothing: every directive
 * uses the request's explicit public origin instead. The contact form's
 * `srcdoc` frame inherits this policy, which is why inline scripts/styles and
 * `https:` for images/connections are allowed (D-11's declared price).
 *
 * `frame-ancestors` follows the widget's per-widget allowlist; a missing,
 * empty or all-blank allowlist emits `*` (the embed stays unrestricted, which
 * is the pre-existing deployment contract).
 */
/**
 * The only CSP-safe source shape: exactly the plain origins
 * `widgetRequestOrigin` can emit. `new URL().origin` alone is NOT enough —
 * it accepts host characters that are illegal in a CSP source list (`;`, `*`),
 * so a stored allowlist entry could otherwise split or widen a directive
 * (review finding: validator/consumer parser differential).
 */
const PLAIN_ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;
const PLAIN_IPV6_ORIGIN = /^https?:\/\/\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;

/** @public — tested seam. True only for a serialized plain http(s) origin. */
export function isPlainOrigin(value: string): boolean {
  return PLAIN_ORIGIN.test(value) || PLAIN_IPV6_ORIGIN.test(value);
}

export function buildWidgetCsp(
  origin: string,
  allowedOrigins: string[] | null | undefined,
): string {
  const raw = allowedOrigins ?? null;
  // Every emitted source must be a plain origin: an entry that is not one is
  // dropped (fail closed, never serialized). A configured list whose entries
  // are ALL dropped falls through to `'none'` below — the same deny arm as a
  // malformed blob.
  const allowed = Array.from(
    new Set(
      (raw ?? [])
        .map((value) => value.trim())
        .filter((value) => value.length > 0 && isPlainOrigin(value)),
    ),
  );
  // Review hardening (Phase 252): `null`/absent = unconfigured → unrestricted
  // embed (`*`, byte-parity with the legacy behaviour). An EMPTY array is the
  // malformed-blob sentinel the server emits → fail CLOSED, never widen.
  const frameAncestors =
    raw === null
      ? "*"
      : allowed.length === 0
        ? "'none'"
        : Array.from(new Set([origin, ...allowed])).join(" ");

  return [
    `default-src ${origin}`,
    // The contact form renders in a srcdoc frame that inherits this policy.
    `script-src ${origin} 'unsafe-inline'`,
    `style-src ${origin} 'unsafe-inline'`,
    // Tenant-configured logos/avatars can live anywhere over TLS.
    `img-src ${origin} data: https:`,
    `font-src ${origin} data:`,
    `connect-src ${origin} https:`,
    `frame-src ${origin} https:`,
    `base-uri ${origin}`,
    "object-src 'none'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

/**
 * The widget's own public origin, from the request (trust proxy = 1 resolves
 * the forwarded protocol/host). Returns null for anything that is not a plain
 * http(s) origin: the Host header is attacker-controllable, and interpolating
 * it unchecked would inject directives into the CSP. A null result makes the
 * caller fail closed (`default-src 'none'`).
 */
export function widgetRequestOrigin(
  protocol: string,
  host: string | undefined,
): string | null {
  if (protocol !== "http" && protocol !== "https") return null;
  if (!host) return null;
  const candidate = `${protocol}://${host}`;
  return isPlainOrigin(candidate) ? candidate : null;
}
