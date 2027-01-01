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

/** Private/loopback peer detection on the TCP socket address. */
function isPrivateOrLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const addr = address.trim().toLowerCase();
  const v4 = addr.startsWith("::ffff:") ? addr.slice(7) : addr;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) {
    const [a, b] = v4.split(".").map(Number) as [number, number];
    if (a > 255 || b > 255) return false;
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
    );
  }
  if (addr === "::1") return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(addr)) return true; // ULA fc00::/7
  if (/^fe[89ab][0-9a-f]?:/.test(addr)) return true; // link-local fe80::/10
  return false;
}

// Audit fix: CF-Connecting-IP is only trustworthy when the request actually
// arrived through the LOCAL reverse-proxy hop (Cloudflare → Traefik → nginx →
// widget): the TCP peer is then a private/loopback address. A direct caller
// could otherwise forge the header (and dodge the per-visitor limits). The
// decision inspects the socket address — never `req.ip`, which `trust proxy`
// derives from the forgeable X-Forwarded-For.
export function resolveClientIp(req: {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
}): string | undefined {
  if (isPrivateOrLoopbackAddress(req.socket?.remoteAddress)) {
    const raw = req.headers["cf-connecting-ip"];
    const first = Array.isArray(raw) ? raw[0] ?? "" : raw ?? "";
    const cf = String(first).trim();
    if (cf && isPlausibleIp(cf)) return cf;
  }
  return req.ip || undefined;
}