// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 1 (web-studio risk spike) — CORE-01 draft upgrade dispatcher.
 *
 * The core owns the single HTTP server, so it also owns the single
 * `'upgrade'` listener. This module distributes an upgrade to the first
 * route that claims it; the caller attaches the returned dispatcher with
 * `server.on("upgrade", dispatcher)` (this module never attaches one).
 *
 * Why a custom dispatcher and not Express: an upgrade request never enters
 * the Express middleware stack. No auth, tenant or rate-limit middleware
 * runs, so the plugin handler is the only enforcement point. That is why the
 * dispatcher NEVER authenticates — it only routes. The handler validates the
 * preview HMAC token and `Origin` itself.
 *
 * Contract (see `UpgradeMatch` in `@simmetric-chat/shared`):
 *  - a string match is a boundary-aware pathname prefix, compared against the
 *    parsed pathname (never the raw `req.url`, which carries the query/token);
 *  - a function match is a predicate over the whole request, used for
 *    `Host`-based preview routing;
 *  - first match wins; a handler returning an explicit `false` declines and
 *    passes to the next route;
 *  - an unclaimed upgrade is closed with a deterministic 404 — otherwise the
 *    client hangs forever, because Node accepts every upgrade as soon as a
 *    listener exists.
 *
 * IMPORTANT: erasable TypeScript syntax only (no enum/namespace/parameter
 * properties) and `import type` for every type-only import. A phase-1 probe
 * loads this file directly with Node's native type-stripping, before
 * `packages/server/dist` exists.
 */

import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import type {
  MinimalLogger,
  UpgradeHandler,
  UpgradeMatch,
} from "@simmetric-chat/shared";

export interface UpgradeRoute {
  match: UpgradeMatch;
  handler: UpgradeHandler;
}

/**
 * A route list, or a resolver that reads the LIVE registry on every upgrade.
 *
 * A snapshot array is safe only for tests that own the array. The boot path
 * passes `() => collectUpgradeRoutes()` because a plugin's
 * `registerUpgradeHandler` disposer mutates the loader registries, not the
 * array a snapshot would have captured (WR-04).
 */
export type UpgradeRouteSource =
  | readonly UpgradeRoute[]
  | (() => readonly UpgradeRoute[]);

function resolveRoutes(source: UpgradeRouteSource): readonly UpgradeRoute[] {
  return typeof source === "function" ? source() : source;
}

const NOT_FOUND_RESPONSE =
  "HTTP/1.1 404 Not Found\r\n" +
  "Connection: close\r\n" +
  "Content-Length: 0\r\n" +
  "\r\n";

/**
 * Boundary-aware pathname prefix: `/webstudio/preview/` matches
 * `/webstudio/preview/` and `/webstudio/preview/abc/...`, but NOT
 * `/webstudio/previewx`.
 */
function matchesPrefix(pathname: string, prefix: string): boolean {
  const normalized = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  return pathname === normalized || pathname.startsWith(`${normalized}/`);
}

function pathnameOf(req: IncomingMessage): string {
  try {
    return new URL(req.url ?? "/", "http://dispatcher.invalid").pathname;
  } catch {
    return "/";
  }
}

function matchesRoute(match: UpgradeMatch, req: IncomingMessage, logger: MinimalLogger): boolean {
  if (typeof match === "string") {
    return matchesPrefix(pathnameOf(req), match);
  }
  try {
    return match(req) === true;
  } catch (err) {
    logger.warn("[webstudio] upgrade match predicate threw; skipping route", {
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export function createUpgradeDispatcher(
  source: UpgradeRouteSource,
  logger: MinimalLogger,
): (req: IncomingMessage, socket: Duplex, head: Buffer) => void {
  return (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    // The dispatcher must never throw out of the listener: an uncaught throw
    // inside an 'upgrade' handler would crash the core process.
    try {
      // WR-04: resolve per request, so a route disposed after `attach` (or
      // registered after it) is honoured instead of being frozen into the
      // snapshot the resolver returned at attach time.
      for (const route of resolveRoutes(source)) {
        if (!matchesRoute(route.match, req, logger)) {
          continue;
        }
        let claimed: boolean | void = true;
        try {
          claimed = route.handler(req, socket, head);
        } catch (err) {
          logger.warn("[webstudio] upgrade handler threw; skipping route", {
            error: err instanceof Error ? err.message : String(err),
          });
          continue;
        }
        if (claimed === false) {
          continue;
        }
        return;
      }

      // No route claimed this upgrade. Close it deterministically instead of
      // leaving the client hanging (Node would otherwise accept it silently).
      // Destroy only after the response has flushed, so the client sees 404.
      socket.write(NOT_FOUND_RESPONSE, () => socket.destroy());
    } catch (err) {
      logger.warn("[webstudio] upgrade dispatcher failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      try {
        socket.destroy();
      } catch {
        // Socket already gone — nothing left to close.
      }
    }
  };
}

/**
 * Detacher for the listener most recently installed by
 * `attachUpgradeDispatcher` (null when nothing is attached).
 *
 * Module-level on purpose: the boot sequencer attaches once, right after the
 * plugin loads, and `shutdownSequence` must be able to detach without holding
 * an `http.Server` reference.
 */
let currentDetach: (() => void) | null = null;

/**
 * Attach the core-owned `'upgrade'` listener for `source`.
 *
 * `source` is either a fixed route array (tests that own it) or a resolver
 * read on every upgrade. The BOOT path passes
 * `() => collectUpgradeRoutes()`, so the dispatcher and the owning loader
 * registries can never diverge: a disposer returned by
 * `registerUpgradeHandler` is visible to the dispatcher on the next upgrade
 * instead of only to a later `collectUpgradeRoutes()` call (WR-04).
 *
 * Two invariants this function exists to enforce:
 *
 *  1. **No routes ⇒ no listener.** Node accepts EVERY upgrade request as soon
 *     as a listener exists, and there is no fallback to Express. A community
 *     build (no plugin, no routes) must therefore keep its exact current
 *     behaviour, which means never registering the listener at all. The
 *     emptiness decision is made from the resolver's value at ATTACH time —
 *     the boot sequencer attaches only after every loader has registered.
 *  2. **Re-attaching never stacks.** A previous detacher is invoked before the
 *     new listener is installed, so a double boot cannot leave two
 *     dispatchers racing for the same upgrade.
 *
 * Returns the detacher AND records it in `currentDetach`, so
 * `detachUpgradeDispatcher()` can undo the attach during teardown. Callers on
 * the boot path ignore the return value; tests use it directly.
 */
export function attachUpgradeDispatcher(
  server: Server,
  source: UpgradeRouteSource,
  logger: MinimalLogger,
): () => void {
  if (resolveRoutes(source).length === 0) {
    // No listener at all — byte-identical behaviour to a build without the
    // seam. See invariant 1 above.
    return () => {};
  }

  // Invariant 2: drop any listener a previous attach left behind.
  detachUpgradeDispatcher();

  const dispatcher = createUpgradeDispatcher(source, logger);
  const detach = (): void => {
    server.off("upgrade", dispatcher);
  };

  server.on("upgrade", dispatcher);
  currentDetach = detach;
  return detach;
}

/**
 * Remove the listener installed by `attachUpgradeDispatcher`.
 *
 * Idempotent by construction: the detacher is cleared BEFORE it runs, so a
 * second call finds nothing to do, and calling it with no attachment at all is
 * a no-op. Teardown must never throw — `shutdownSequence` runs it on the way
 * to `process.exit(0)`.
 */
export function detachUpgradeDispatcher(): void {
  const detach = currentDetach;
  currentDetach = null;
  if (detach === null) {
    return;
  }
  detach();
}
