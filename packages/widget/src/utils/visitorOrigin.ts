// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * What origin the widget service is allowed to FORWARD to the internal widget
 * API (X-Widget-Origin). The server checks it per widget against
 * `allowedOrigins`; a "present but wrong" value denies every embed, so this
 * module must never forward:
 *  - its own origin — the sandboxed iframe's API calls carry a `Referer` naming
 *    the widget service's iframe URL, which says nothing about the embedder;
 *  - the browser's opaque-origin serialization `"null"` — the app requests
 *    from the sandboxed iframe have `Origin: null` (no `allow-same-origin`).
 *
 * The only browser-set, trustworthy embedder signal is the `Referer` on the
 * loader/iframe document GETs. A client-echoed `X-Widget-Origin` is only a
 * fallback behind that value (the request hop from the iframe cannot be
 * authenticated — see docs/WIDGET.md).
 */

import type { Request } from "express";

/**
 * Keep in lockstep with packages/server/src/services/widgetOriginMatch.ts:
 * `new URL(value.trim()).origin` for http:/https: only, `"null"` rejected.
 */
export function normalizeOrigin(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (trimmed === "null") return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  return url.origin;
}

/** This service's own public origin (`trust proxy` is enabled, so the scheme
 *  reflects the public one). Null when the request cannot name it. */
function selfOrigin(req: Request): string | null {
  // `req.get` may be absent on a partial request mock — treat that as "cannot
  // name the self origin" rather than throwing inside a session middleware.
  const host = typeof req.get === "function" ? req.get("host") : undefined;
  return normalizeOrigin(`${req.protocol}://${host ?? ""}`);
}

/**
 * Derive the embedder origin from a browser-set header on THIS request:
 * prefer the `Referer`, then a non-null `Origin`. Returns null when the value
 * is absent, unparseable, opaque (`"null"`), or is this service's own origin —
 * all of which mean "cannot decide", never "denied".
 */
export function deriveVisitorOrigin(req: Request): string | null {
  const self = selfOrigin(req);
  const referer = normalizeOrigin(req.headers.referer);
  if (referer !== null && referer !== self) return referer;
  const origin = normalizeOrigin(req.headers.origin);
  if (origin !== null && origin !== self) return origin;
  return null;
}

/**
 * The origin to forward on an outbound internal call: the browser-set value
 * when this request carries one, otherwise the client-echoed
 * `X-Widget-Origin` (the iframe hop's only signal). The echoed value is
 * client-supplied and therefore strictly a fallback behind the browser-set
 * value; it is rejected when it cannot be normalized or names this service.
 */
export function forwardedVisitorOrigin(req: Request): string | null {
  const derived = deriveVisitorOrigin(req);
  if (derived !== null) return derived;
  const echoed = normalizeOrigin(req.headers["x-widget-origin"]);
  if (echoed !== null && echoed !== selfOrigin(req)) return echoed;
  return null;
}
