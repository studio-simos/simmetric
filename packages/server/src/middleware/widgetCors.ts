// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { type Request, type Response, type NextFunction } from "express";
import { getAllowedWidgetOrigins } from "../services/widgetOriginAllowlistService";
import { normalizeOrigin } from "../services/widgetOriginMatch";

const ALLOWED_METHODS = "GET, POST, PATCH, OPTIONS";
// X-Session-Token is the header the widget runtime actually sends
// (packages/widget/src/middleware/session.ts:23); X-Widget-Session is the
// historical name kept for existing callers. X-Widget-Origin carries the
// browser-derived embedder origin the widget service asserts per widget.
const ALLOWED_HEADERS =
  "Content-Type, Authorization, X-Api-Key, X-Widget-Session, X-Session-Token, X-Widget-Origin";
const MAX_AGE = "86400"; // 24 hours preflight cache

/**
 * Dynamic CORS middleware for widget embed routes.
 *
 * Reads the Origin header, looks up which widgets allow that origin,
 * and responds with the specific origin (never a wildcard).
 *
 * For preflight (OPTIONS) requests: responds immediately with 204.
 * For actual requests: sets per-origin CORS headers and calls next().
 */
export async function widgetCors(req: Request, res: Response, next: NextFunction): Promise<void> {
  const origin = req.headers.origin;

  // No origin header = not a browser request (curl, server-to-server) — skip CORS
  if (!origin) {
    next();
    return;
  }

  try {
    // Check if any active widget allows this origin. The union of every
    // allowedOrigins blob is cached (60s TTL + invalidation on widget writes)
    // so this is not a full-table read per request. allowedOrigins is a
    // JSON-encoded string array, e.g. '["http://localhost:3000"]'.
    const allowedOrigins = await getAllowedWidgetOrigins();
    // Normalize the candidate with the SAME rule as the stored entries, so a
    // stored trailing-slash (or default-port) entry matches its canonical
    // Origin. An unparseable Origin normalizes to null and stays fail-closed.
    const normalized = normalizeOrigin(origin);
    const isOriginAllowed = normalized !== null && allowedOrigins.has(normalized);

    if (!isOriginAllowed) {
      if (req.method === "OPTIONS") {
        res.status(403).json({ error: "Origin not allowed" });
        return;
      }
      // Non-preflight from disallowed origin: proceed without CORS headers.
      // Browser will block the response, which is the safe default.
      next();
      return;
    }

    // Origin is allowed — set per-origin CORS headers
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", ALLOWED_METHODS);
    res.setHeader("Access-Control-Allow-Headers", ALLOWED_HEADERS);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Max-Age", MAX_AGE);

    // Respond to preflight immediately
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }

    next();
  } catch {
    // On DB error, fall through without CORS headers — browser will block
    // which is the safe default (fail-closed).
    next();
  }
}