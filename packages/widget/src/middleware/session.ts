// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { Request, Response, NextFunction } from "express";
import { validateSession, getWidgetConfig } from "../services/widgetApi";
import { cacheConfig } from "../services/widgetConfigCache";
import { forwardedVisitorOrigin } from "../utils/visitorOrigin";
import { logger } from "../utils/logger";
import type { WidgetConfigResponse } from "@simmetric-chat/shared";

// Extend Express Request type for widget session data
declare global {
  namespace Express {
    interface Request {
      widgetSession?: any;
      widgetConfig?: WidgetConfigResponse;
    }
  }
}

export async function sessionMiddleware(req: Request, res: Response, next: NextFunction) {
  const sessionToken = req.headers["x-session-token"] as string | undefined;

  if (!sessionToken) {
    res.status(401).json({ error: "Missing session token" });
    return;
  }

  try {
    // Quick 261117-fqz: the visitor origin rides every upstream call so the
    // server can re-evaluate the widget's allowlist at session validation and
    // config fetch time (the same value the routes forward).
    const visitorOrigin = forwardedVisitorOrigin(req);
    const session = await validateSession(sessionToken, visitorOrigin);
    const config = await getWidgetConfig(session.widgetId, visitorOrigin);

    // 20261014-wrl: this middleware already fetched the config live for every
    // validated request — repopulate the shared cache layers with the payload
    // (strictly best-effort inside cacheConfig; never fails the middleware).
    // Keeps widget:config:{id} warm after a PUT-driven cache-bust even when no
    // /api/config/:widgetId page load follows, so the rate limiters resolve
    // the fresh DB limits (al-volo) instead of the global defaults.
    await cacheConfig(session.widgetId, config);

    req.widgetSession = session;
    req.widgetConfig = config;
    next();
  } catch (err: any) {
    // Audit fix: map the upstream statuses instead of turning every non-401
    // into a 500 — 403 = origin not allowed, 402 = widget disabled by license
    // (503, mirroring routes/session.ts), 404 = widget/session gone (same
    // non-enumerating 401 as an invalid session).
    const status = err?.response?.status;
    if (status === 401 || status === 404) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }
    if (status === 403) {
      res.status(403).json({ error: "Origin not allowed" });
      return;
    }
    if (status === 402) {
      res.status(503).json({ error: "Widget disabled" });
      return;
    }
    logger.error("[widget/session] Validation error", { error: err.message });
    res.status(500).json({ error: "Internal server error" });
  }
}