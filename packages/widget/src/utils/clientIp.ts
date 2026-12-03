// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// 20261014-ipfix — client IP resolution for rate-limit keying behind proxies.
//
// The widget sits behind a multi-hop proxy chain (Cloudflare → Traefik →
// nginx → widget) that is DEEPER than the single hop Express trusts
// (`trust proxy`, 1). Resolving the visitor from `req.ip` therefore collapsed
// every visitor into one shared IP: observed in production, the per-visitor
// daily budget keyed on the ingress 10.0.3.2 — i.e. a site-wide budget.
//
// When the traffic passes Cloudflare, `CF-Connecting-IP` carries the REAL
// visitor IP: Cloudflare always sets it on proxied traffic and normalizes it,
// so a client cannot spoof it *through CF*. This helper prefers it and falls
// back to `req.ip` for non-CF deployments (byte-identical pre-existing
// behavior when the header is absent).
//
// Accepted caveat (documented): a caller that reaches the widget BYPASSING
// Cloudflare could forge the header — the same threat surface as relying on
// XFF behind trusted proxies; `req.ip` fallback arms keep the old semantics
// when the header is missing or implausible.

/** Loose plausibility gate (IPv4/IPv6 alphabet + 45-char cap): garbage or
 * injected multi-values fall back to `req.ip` instead of poisoning keys. */
function isPlausibleIp(value: string): boolean {
  return value.length > 0 && value.length <= 45 && /^[0-9a-fA-F:.]+$/.test(value);
}

export function resolveClientIp(req: {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}): string | undefined {
  const raw = req.headers["cf-connecting-ip"];
  const first = Array.isArray(raw) ? raw[0] ?? "" : raw ?? "";
  const cf = String(first).trim();
  if (cf && isPlausibleIp(cf)) return cf;
  return req.ip || undefined;
}