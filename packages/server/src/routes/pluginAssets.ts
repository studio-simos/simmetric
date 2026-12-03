// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261026-27y (TB-05) — core-served plugin assets.
 *
 * A plugin ships its built ESM chunks through `ctx.mountPluginAssets(prefix,
 * dir)`. This installer turns each registered mount into one same-origin,
 * authenticated route. A community build registers nothing, so this function
 * returns without touching the app (no route, no middleware, no behavior
 * change).
 *
 * Authentication carries two credentials (T-27y-02):
 *  - the signed, HttpOnly, path-scoped `plugin_assets` cookie minted together
 *    with the authenticated manifest response — a native `import()` cannot
 *    send an Authorization header, and a token in a query string is forbidden;
 *  - the existing Bearer `authMiddleware` as a fallback for non-browser
 *    callers.
 *
 * Path safety (T-27y-01): the request path is decoded once (malformed
 * encoding → 400), `..` segments and NUL bytes are rejected (404), and the
 * resolved path must stay inside the registered directory. Dotfiles are
 * denied. Only private, same-origin caching headers are emitted.
 */

import type { Express, NextFunction, Request, Response } from "express";
import path from "node:path";
import { logger } from "../utils/logger";
import { authMiddleware } from "../middleware/auth";
import { collectAssetMounts } from "../services/pluginLoaderCore";

/** Cookie name minted by the manifest decorator (path-scoped by that mint). */
const ASSET_COOKIE = "plugin_assets";

/** Private same-origin caching — never a public/CDN cache header. */
const PRIVATE_CACHE_HEADERS = {
  "Cache-Control": "private, max-age=300",
  "X-Content-Type-Options": "nosniff",
} as const;

/**
 * Accept EITHER a valid signed asset cookie OR a Bearer caller. Neither
 * credential → 401 with the canonical `{ error }` envelope.
 */
async function pluginAssetAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const signed = req.signedCookies?.[ASSET_COOKIE];
  if (signed) {
    try {
      // The payload carries `{ u, e }`. `u` (the minting user id) is
      // INFORMATIONAL and is NOT an authorization input: plugin assets are
      // instance-global code with no tenant- or user-owned data, and this
      // route has no user context to compare against. Authorization is the
      // signed cookie's integrity + expiry (`e`), or a Bearer principal via
      // authMiddleware. Do not "enforce" `u` later thinking it is a control.
      const payload = JSON.parse(signed) as { e?: unknown };
      if (typeof payload.e === "number" && payload.e > Date.now()) {
        next();
        return;
      }
      logger.warn("[plugin-assets] expired asset credential", { path: req.path });
    } catch {
      // A forged/unsigned cookie never reaches `signedCookies` (cookie-parser
      // drops it); a malformed signed value falls through to the Bearer arm.
      logger.warn("[plugin-assets] malformed asset credential", { path: req.path });
    }
  }

  // Bearer fallback — the shared protected-path auth middleware (401 when
  // neither an Authorization header nor a valid user exists).
  await authMiddleware(req, res, next);
}

/** Reject a decoded path that escapes the registered directory. */
function isUnsafePath(decodedPath: string): boolean {
  if (decodedPath.includes("\0")) return true;
  const segments = decodedPath.split(/[\\/]+/);
  return segments.includes("..");
}

/**
 * One prefix-scoped handler. `req.path` is already the remainder below the
 * mount prefix (Express trims `req.url` for mounted middleware).
 */
function makeAssetHandler(prefix: string, dir: string) {
  return (req: Request, res: Response): void => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.status(405).json({ error: "Method not allowed" });
      return;
    }

    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(req.path);
    } catch {
      res.status(400).json({ error: "Invalid path encoding" });
      return;
    }

    if (isUnsafePath(decodedPath)) {
      logger.warn("[plugin-assets] rejected traversal attempt", { prefix, path: req.path });
      res.status(404).json({ error: "Not found" });
      return;
    }

    const root = path.resolve(dir);
    const relativePath = decodedPath.replace(/^\/+/, "");
    const resolved = path.resolve(root, relativePath);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      logger.warn("[plugin-assets] rejected out-of-root path", { prefix, path: req.path });
      res.status(404).json({ error: "Not found" });
      return;
    }

    // `root` keeps send's own path checks scoped to the plugin directory:
    // with an ABSOLUTE path, `dotfiles: "deny"` would also reject a dot
    // segment in the deployment path (e.g. `/home/ops/.local/...`), which is
    // not the plugin's file name. `relativePath` was containment-checked
    // above; send re-checks it under `root`.
    res.sendFile(
      relativePath,
      { root, dotfiles: "deny", headers: PRIVATE_CACHE_HEADERS },
      (err?: Error) => {
        if (!err) return;
        if (res.headersSent) {
          res.end();
          return;
        }
        res.status(404).json({ error: "Not found" });
      },
    );
  };
}

/**
 * Install one route per registered asset mount. With no mounts this is a
 * no-op — the community app gains no route and no middleware.
 */
export function installPluginAssetRoutes(app: Express): void {
  const mounts = collectAssetMounts();
  if (mounts.size === 0) return;

  for (const [prefix, dir] of mounts) {
    app.use(prefix, pluginAssetAuth, makeAssetHandler(prefix, dir));
  }
}
