// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 (SEC-06 / S-251-12, D-07) — per-widget CORS.
 *
 * The widget service used to answer every origin (`cors()` with no options).
 * The predicate reflects an origin only when it appears verbatim in THAT
 * widget's allowlist; with no allowlist (or an empty one) no origin is
 * reflected — the widget document is same-origin and there is no supported
 * cross-origin caller. Preflight is answered here, before authentication, so
 * a browser's OPTIONS is never 401.
 *
 * Origins are never re-parsed here: the allowlist arrives already resolved from
 * the widget config payload.
 */
import type { NextFunction, Request, RequestHandler, Response } from "express";
import cors, { type CorsOptions } from "cors";

import {
  loadWidgetConfigCached,
  peekCachedConfig,
  peekMemoryConfig,
} from "./services/widgetConfigCache";
import { isWidgetId } from "./utils/widgetId";
import { logger } from "./utils/logger";

/**
 * The widget's OWN API paths, called by the sandboxed iframe (opaque origin →
 * `Origin: null`). They are authorized by the session token (issued only after
 * the server validated the embedder origin) and the per-IP limiters, not by
 * the browser Origin — so the response must stay readable to the opaque frame.
 */
function isWidgetOwnApi(path: string): boolean {
  return (
    path === "/api/sessions" ||
    path.startsWith("/api/sessions/") ||
    path.startsWith("/api/chat/") ||
    path.startsWith("/api/lead/")
  );
}

/**
 * @public — tested seam.
 * Widget id from the route families that carry it in the PATH. The query
 * fallback was removed (review finding): it let a request choose the widget
 * whose allowlist governed CORS while the route acted on another. An id is
 * only ever what the route will use, and it must be a UUID (no `..`, `/`).
 */
export function resolveWidgetIdFromRequest(req: Request): string | null {
  const match = req.path.match(/^\/api\/(?:chat|lead|config)\/([^/?#]+)/);
  if (!match?.[1]) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return isWidgetId(decoded) ? decoded : null;
}

/** Exact membership; blank entries never match. */
export function isOriginAllowed(
  origin: string | undefined | null,
  allowedOrigins: string[] | null | undefined,
): boolean {
  if (!origin) return false;
  const list = (allowedOrigins ?? [])
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return list.includes(origin.trim());
}

/**
 * Phase 260 (WIDGET-01) — the request headers a permitted caller may send.
 * The last entry is the embedder-origin echo the client attaches to session
 * creation and to the chat stream (useWidgetChat.ts); without it the browser
 * refuses those POSTs at the preflight, before this service ever sees them.
 * Module-level and never mutated, so concurrent preflights observe one list.
 */
const WIDGET_API_ALLOWED_HEADERS: string[] = [
  "Content-Type",
  "Authorization",
  "X-Session-Token",
  "X-Widget-Origin",
];

/** @public — options for the `cors` middleware. `false` means "emit no CORS headers". */
export function buildWidgetCors(
  allowedOrigins: string[] | null | undefined,
): CorsOptions {
  return {
    origin: (origin, callback) => {
      // No Origin header → same-origin navigation: nothing to reflect.
      if (!origin) {
        callback(null, false);
        return;
      }
      callback(null, isOriginAllowed(origin, allowedOrigins));
    },
    credentials: false,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: WIDGET_API_ALLOWED_HEADERS,
    maxAge: 600,
  };
}

/** Resolve a widget's allowlist from the cache layers, then the server API. */
export async function resolveWidgetAllowedOrigins(
  widgetId: string,
): Promise<string[] | null> {
  try {
    const cached =
      (await peekCachedConfig(widgetId)) ?? peekMemoryConfig(widgetId);
    if (cached?.allowedOrigins) return cached.allowedOrigins;
    const config = (await loadWidgetConfigCached(widgetId)) as
      | { allowedOrigins?: string[] | null }
      | null;
    return config?.allowedOrigins ?? null;
  } catch (err: unknown) {
    // A config that cannot be resolved reflects no origin (fail closed). The
    // route behind this middleware answers its own 404/503.
    logger.warn("[widget/cors] Could not resolve the widget allowlist", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function resolveAllowedOrigins(
  req: Request,
): Promise<string[] | null> {
  // The runtime payload carries allowedOrigins (the loader reads it); the
  // shared schema type is narrower than the wire, so read it structurally.
  const widgetConfig = req.widgetConfig as
    | { allowedOrigins?: string[] | null }
    | undefined;
  if (widgetConfig?.allowedOrigins) {
    return widgetConfig.allowedOrigins;
  }
  const widgetId = resolveWidgetIdFromRequest(req);
  if (!widgetId) return null;
  return resolveWidgetAllowedOrigins(widgetId);
}

/**
 * Express middleware: resolve the per-widget allowlist, then run the `cors`
 * handler built for it. Handles OPTIONS itself (the `cors` default), so the
 * preflight never reaches an authenticating router.
 */
export function widgetCors(): RequestHandler {
  const noCors = cors(buildWidgetCors(null));
  // The opaque-origin API family reflects whatever the frame sends (including
  // the literal `null`): the session token, not the Origin, is the gate.
  const ownApi = cors({
    origin: true,
    credentials: false,
    methods: ["GET", "POST", "OPTIONS"],
    allowedHeaders: WIDGET_API_ALLOWED_HEADERS,
    maxAge: 600,
  });
  return (req: Request, res: Response, next: NextFunction) => {
    if (isWidgetOwnApi(req.path)) {
      ownApi(req, res, next);
      return;
    }
    resolveAllowedOrigins(req)
      .then((allowed) => {
        const handler = allowed ? cors(buildWidgetCors(allowed)) : noCors;
        handler(req, res, next);
      })
      .catch(next);
  };
}
