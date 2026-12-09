// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Phase 252 (SEC-06): disable zod's JIT eval probe before any schema exists —
// must precede every module that constructs a schema.
import "./lib/zod-jitless";

// Phase 252 (D-06): register the request-scoped nonce source before anything
// else. Server-only module — the client bundle never imports it.
import "./lib/csp-nonce.server";

// Phase 256 (LANG-04, D-01): register the request-scoped effective-language
// source. Server-only module — the client bundle never imports it.
import "./lib/ssr-language.server";

import { randomBytes } from "node:crypto";

import { proxyTo } from "./lib/api-proxy.server";
import { buildAppCsp, resolveApiOrigin } from "./lib/csp";
import { nonceStore } from "./lib/csp-nonce.server";
import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { resolveSsrApiOrigin } from "./lib/ssr-api-origin.server";
import { languageStore } from "./lib/ssr-language.server";
import { readUiLanguageCookie } from "./lib/ui-language-cookie";
import { resolveEffectiveUiLanguage, resolveUiLanguage } from "./lib/ui-language";
import { getPolicyForSsr } from "./lib/ui-language-policy.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

// Liveness body — constant, no error detail, no version (Phase 242 / D-13,
// SSR-07). A fresh Response per request: a shared instance would carry a
// consumed body stream on the second call.
const HEALTHZ_BODY = '{"status":"ok"}';

function healthzResponse(method: string, instanceNonce?: string): Response {
  const body = instanceNonce
    ? JSON.stringify({ status: "ok", instanceNonce })
    : HEALTHZ_BODY;
  return new Response(method === "HEAD" ? null : body, {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

/**
 * Phase 256 (LANG-04) — only HTML document requests pay for the policy fetch;
 * assets, health checks and server-function calls do not. The Accept header is
 * the browser's declaration that this is a document navigation.
 */
function isDocumentRequest(request: Request, pathname: string): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") return false;
  if (pathname.startsWith("/assets/")) return false;
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/html");
}

/**
 * Phase 256 (LANG-04, D-01/D-05/D-06) — policy fetch + cookie override through
 * the ONE shared resolution chain. The origin is an internal env value, never
 * the document origin (in dev/preview that would recurse into this server); a
 * missing value falls back to the dev API listener. Any failure degrades
 * fail-open, so this never rejects the request.
 */
async function resolveRequestUiLanguage(request: Request, pathname: string): Promise<string> {
  if (!isDocumentRequest(request, pathname)) {
    return resolveUiLanguage(undefined);
  }

  const origin = resolveSsrApiOrigin();
  const policy = await getPolicyForSsr(origin);
  return resolveEffectiveUiLanguage(readUiLanguageCookie(request.headers.get("cookie")), policy);
}

/** @public — framework entry export consumed by TanStack Start/Nitro at boot */
export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    // Liveness intercept — answered BEFORE getServerEntry(), so a probe never
    // pays the router boot or an SSR render. Only GET/HEAD; everything else
    // falls through to the SSR entry unchanged.
    const { pathname } = new URL(request.url);
    if (pathname === "/healthz" && (request.method === "GET" || request.method === "HEAD")) {
      return healthzResponse(request.method, process.env["SIM_INSTANCE_NONCE"] || undefined);
    }

    // Desktop only: there is no nginx in front of Nitro (Pitfall 1), so the
    // same-origin API surface is forwarded here. With the variable unset this
    // branch is unreachable and the SSR path is byte-identical to today.
    const proxyOrigin = process.env["API_PROXY_ORIGIN"];
    if (proxyOrigin && /^\/(api|avatars|branding|webstudio)(\/|$)/.test(pathname)) {
      return proxyTo(proxyOrigin, request);
    }

    // Phase 252 (D-06): one random nonce per request, bound to the rendering
    // scope. Start reads it through the seam in router.tsx and stamps it on
    // the inline scripts; the same value is the only nonce in the header.
    const nonce = randomBytes(16).toString("base64");
    // G-265-1: the Nitro child carries SIM_DESKTOP=1 only in the desktop shell,
    // where the document must reach the Tauri IPC transport. The web build's
    // connect-src stays byte-identical because the flag is absent there.
    const csp = buildAppCsp(
      nonce,
      resolveApiOrigin(import.meta.env["VITE_API_BASE"]),
      process.env["SIM_DESKTOP"] === "1",
    );

    // Phase 256 (LANG-04, D-01/D-05): resolve the effective language BEFORE the
    // render and carry it in an AsyncLocalStorage, so `getRouter()` can read it
    // synchronously and put it in the router context. This never throws and
    // never turns a language failure into a 500/503.
    const effectiveLanguage = await resolveRequestUiLanguage(request, pathname);

    return languageStore.run(effectiveLanguage, () =>
      nonceStore.run(nonce, async () => {
        try {
          const handler = await getServerEntry();
          const response = await handler.fetch(request, env, ctx);
          return withCsp(await normalizeCatastrophicSsrResponse(response), csp);
        } catch (error) {
          console.error(error);
          return withCsp(
            new Response(renderErrorPage(), {
              status: 500,
              headers: { "content-type": "text/html; charset=utf-8" },
            }),
            csp,
          );
        }
      }),
    );
  },
};

/**
 * Copy the response with the CSP header attached. `response.body` is passed
 * through (the normalized error path already replaced its body, so nothing is
 * read twice).
 */
function withCsp(response: Response, csp: string): Response {
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", csp);
  // Phase 252 review hardening: a nonce-bearing document must never be stored
  // and replayed under a different request's policy (a cached document plus a
  // fresh nonce blocks hydration; a shared cache must not mix the two).
  if ((headers.get("content-type") ?? "").includes("text/html")) {
    headers.set("Cache-Control", "no-store");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
