// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * The single origin-normalization rule for the widget `allowedOrigins`
 * control. Both the CORS union cache (widgetOriginAllowlistService) and the
 * per-widget enforcement point (routes/internalWidget.ts) parse through
 * `parseAllowedOrigins` — one parser, no drift.
 *
 * `allowedOrigins` is a JSON-encoded string array on the Widget row. The
 * parser returns a discriminated result instead of the old `string[] | null`,
 * because "unconfigured" and "malformed" must NOT collapse into one another:
 *
 *  - `unconfigured` — null / absent / blank / `[]` → the widget is unrestricted
 *    and keeps behaving exactly as before. An empty array is the legacy
 *    spelling of "no restriction" (the admin form writes `null` for an empty
 *    textarea); treating it as a deny would silently break live embeds.
 *  - `configured` — a non-empty array with at least one usable entry →
 *    the normalized, deduplicated origins. Malformed entries are skipped
 *    (never thrown).
 *  - `malformed` — unparseable JSON, a non-array value, or a non-empty array
 *    whose entries are ALL unusable (the admin tried to configure origins and
 *    none survived). A corrupt blob must never widen access on the session
 *    path.
 *
 * Normalization: `new URL(value.trim()).origin` for http:/https: only. `origin`
 * supplies the lowercased scheme + host, the default-port stripping and the
 * absence of a trailing slash. Anything else (including the browser's opaque
 * origin serialization `"null"`) normalizes to null.
 *
 * `decideOrigin` applies the policy split: the iframe document render path
 * stays permissive on an undecidable origin (it grants no session and serves
 * no tenant data), while every session-creating and tenant-data route denies
 * it for a restricted widget.
 *
 * Pure — no Express, Prisma, logger or other I/O.
 */

const PLAIN_ORIGIN = /^https?:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?$/;
const PLAIN_IPV6_ORIGIN = /^https?:\/\/\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;

export function normalizeOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  // The browser serializes a sandboxed/opaque origin as the literal "null".
  // It carries no identity and must never match a stored entry.
  if (trimmed === "null") return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // `URL.origin` still accepts host characters that are illegal in a CSP source
  // list (`;`, `*`), and this value is serialized verbatim into the widget's
  // `frame-ancestors`. Reject anything that is not a serialized plain origin:
  // one rule shared by the parser and the CSP consumer (review finding — parser
  // differential). Paths/credentials are already dropped by `origin`, and a
  // wildcard host never matches a browser origin exactly.
  const origin = url.origin;
  return PLAIN_ORIGIN.test(origin) || PLAIN_IPV6_ORIGIN.test(origin)
    ? origin
    : null;
}

export type ParsedAllowlist =
  | { kind: "unconfigured" }
  | { kind: "configured"; origins: readonly string[] }
  | { kind: "malformed" };

/**
 * Parse an `allowedOrigins` blob into a discriminated result. The three arms
 * are load-bearing: "unconfigured" admits everything, "malformed" denies on
 * the session path, and only "configured" carries a list to match against.
 */
export function parseAllowedOrigins(blob: unknown): ParsedAllowlist {
  // Non-string / null / undefined / blank → the column was never set.
  if (typeof blob !== "string") return { kind: "unconfigured" };
  const trimmed = blob.trim();
  if (trimmed === "") return { kind: "unconfigured" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { kind: "malformed" };
  }
  if (!Array.isArray(parsed)) return { kind: "malformed" };
  // The legacy "[]" spelling means exactly what `null` means (the admin form
  // writes null for an empty textarea); it must not start denying live embeds.
  if (parsed.length === 0) return { kind: "unconfigured" };

  const out: string[] = [];
  for (const entry of parsed) {
    const origin = normalizeOrigin(entry);
    if (origin !== null && !out.includes(origin)) out.push(origin);
  }
  // A non-empty array where nothing survived: the admin tried to configure
  // origins and every entry was unusable. That is a corrupt configuration,
  // not "unrestricted" — the session path must deny until it is fixed.
  if (out.length === 0) return { kind: "malformed" };

  return { kind: "configured", origins: out };
}

export type OriginPolicy = "render" | "session";

export interface OriginDecision {
  allowed: boolean;
  reason: "unrestricted" | "match" | "mismatch" | "undecidable" | "malformed-allowlist";
}

/**
 * Decide whether the candidate origin may be served under the route's policy.
 *
 * Rules, in order:
 *  - unconfigured            → allow (nothing was ever configured);
 *  - malformed allowlist     → allow on "render" only. Rendering is not an
 *                              access grant: it creates no session and serves
 *                              no tenant data. On "session" it denies, so a
 *                              corrupt blob can never widen access;
 *  - configured + candidate that normalizes to null (absent, opaque `"null"`,
 *    unparseable) → allow on "render" only. The document still loads for a
 *    legitimate embedder whose referrer is suppressed; a restricted widget
 *    denies the session because it must not mint one from an unattributable
 *    request;
 *  - configured + exact normalized match → allow;
 *  - otherwise → deny.
 */
export function decideOrigin(
  blob: unknown,
  candidate: unknown,
  policy: OriginPolicy,
): OriginDecision {
  const parsed = parseAllowedOrigins(blob);

  if (parsed.kind === "unconfigured") {
    return { allowed: true, reason: "unrestricted" };
  }
  if (parsed.kind === "malformed") {
    return { allowed: policy === "render", reason: "malformed-allowlist" };
  }

  const origin = normalizeOrigin(candidate);
  if (origin === null) {
    return { allowed: policy === "render", reason: "undecidable" };
  }
  if (parsed.origins.includes(origin)) {
    return { allowed: true, reason: "match" };
  }
  return { allowed: false, reason: "mismatch" };
}
