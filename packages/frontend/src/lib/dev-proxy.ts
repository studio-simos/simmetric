// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { IncomingMessage, ServerResponse } from "node:http";
import type { ProxyOptions } from "vite";

type ConfigureHook = NonNullable<ProxyOptions["configure"]>;
type ConfigureProxy = Parameters<ConfigureHook>[0];

interface ProxyError extends Error {
  code?: string;
}

export interface DevProxyEntry extends ProxyOptions {
  target: string;
  changeOrigin: true;
  /**
   * Skip TLS verification. Only ever set for a **local** https target whose
   * certificate is self-signed (the docker compose stack terminates TLS with
   * `docker/certs/selfsigned.crt`); node rejects that leaf with
   * UNABLE_TO_VERIFY_LEAF_SIGNATURE, so the proxy would 502 every widget call.
   */
  secure?: boolean;
  /**
   * http-proxy/Vite hook. Installed on every entry so a backend that is still
   * booting cannot 502 the first page load (the startup race the old tree
   * retried).
   */
  configure?: ConfigureHook;
}

const MAX_RETRIES = 8;
const RETRY_DELAY_MS = 500;
const RETRYABLE_METHODS = new Set(["GET", "HEAD"]);

function respondUnavailable(res: ServerResponse): void {
  if (res.headersSent) {
    // The response already started; there is no clean 502 left to send.
    res.destroy();
    return;
  }
  res.writeHead(502, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: "Backend unavailable" }));
}

/**
 * Restore the retry behaviour the old tree had: a connection refused by a
 * backend that is still starting is retried (at most 8 times, 500 ms apart)
 * for idempotent requests; anything else, and the exhausted case, answers 502
 * with the same JSON body the preview proxy uses.
 *
 * The listener is re-attached on `process.nextTick` after removing Vite's
 * default `error` listener: that listener dumps an aggregate stack on the
 * startup race we are deliberately absorbing.
 */
function retryingConfigure(proxy: ConfigureProxy, options: ProxyOptions): void {
  const attempts = new WeakMap<IncomingMessage, number>();

  const onError = (
    rawError: Error,
    req: IncomingMessage,
    res: ServerResponse | import("node:net").Socket,
  ): void => {
    // A websocket socket has no HTTP response to write.
    if (!("headersSent" in res)) {
      res.destroy();
      return;
    }
    const error = rawError as ProxyError;
    const method = (req.method ?? "").toUpperCase();
    const retryable = error.code === "ECONNREFUSED" && RETRYABLE_METHODS.has(method);
    const attempt = (attempts.get(req) ?? 0) + 1;

    if (retryable && attempt <= MAX_RETRIES) {
      attempts.set(req, attempt);
      setTimeout(() => {
        proxy.web(req, res, options);
      }, RETRY_DELAY_MS);
      return;
    }
    respondUnavailable(res);
  };

  proxy.on("error", onError);
  process.nextTick(() => {
    proxy.removeAllListeners("error");
    proxy.on("error", onError);
  });
}

/**
 * Only a loopback target can legitimately carry the docker stack's
 * self-signed certificate. Any other https widget target is remote and keeps
 * full TLS verification (a hostname check here would otherwise accept a MITM
 * certificate for the whole dev/preview proxy).
 */
function isLoopbackTarget(target: string): boolean {
  try {
    return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(target).hostname);
  } catch {
    // Not a URL Vite can proxy to; keep verification on and let Vite reject it.
    return false;
  }
}

/**
 * The widget's own rules. A compose stack serves the widget behind nginx on
 * https with a self-signed certificate, so verification has to be off for that
 * loopback target; a plain-http or remote https widget service keeps the
 * default.
 */
function widgetEntry(widgetTarget: string): DevProxyEntry {
  const entry: DevProxyEntry = {
    target: widgetTarget,
    changeOrigin: true,
    configure: retryingConfigure,
  };
  return widgetTarget.startsWith("https://") && isLoopbackTarget(widgetTarget)
    ? { ...entry, secure: false }
    : entry;
}

/**
 * The dev/preview proxy map. Order matters: Vite matches the keys in insertion
 * order, so the widget's more specific rules must precede the generic `/api`.
 * The regexes keep `/widgets` (the SPA's admin surface) on the app origin.
 */
export function buildDevProxy(
  apiTarget: string,
  widgetTarget: string,
): Record<string, DevProxyEntry> {
  const apiEntry = (): DevProxyEntry => ({
    target: apiTarget,
    changeOrigin: true,
    configure: retryingConfigure,
  });
  return {
    "^/widget/": widgetEntry(widgetTarget),
    "^/api/(sessions|config|chat|lead)(/|$)": widgetEntry(widgetTarget),
    "/api": apiEntry(),
    "/avatars": apiEntry(),
    "/branding": apiEntry(),
    // The Web Studio IDE is an Express mount on the API server, not a route of
    // this SPA: without the rule the dev server answers its assets with
    // index.html and the IDE never boots.
    "/webstudio": apiEntry(),
  };
}
