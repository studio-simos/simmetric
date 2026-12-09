// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

// Hop-by-hop headers are meaningful to a single transport leg and must not be
// forwarded (RFC 9110 §7.6.1).
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

type ProxyBodyStream = import("node:stream/web").ReadableStream<Uint8Array>;

/**
 * Forward one same-origin request to the desktop's loopback API server.
 *
 * The target comes only from the shell-set `API_PROXY_ORIGIN`; nothing in the
 * request can select it. Method, path and headers are preserved, `Host` is
 * rewritten to the target and the request/response bodies are streamed with
 * `node:http`/`node:https` so SSE chat, MCP and Web Studio flushes are never
 * buffered. Redirects are never followed. The target is plain `http://127.0.0.1`
 * in the desktop, so TLS verification is never relaxed here.
 */
export async function proxyTo(origin: string, request: Request): Promise<Response> {
  const target = new URL(origin);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error(`API_PROXY_ORIGIN must be http(s), got ${target.protocol}`);
  }
  const isHttps = target.protocol === "https:";

  const incoming = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key)) headers[key] = value;
  });
  headers["host"] = target.host;
  headers["x-forwarded-proto"] = "http";

  // A client-supplied X-Forwarded-For is never trusted: replace it with the
  // peer address when the runtime exposes one (nginx does the same upstream).
  delete headers["x-forwarded-for"];
  const peer = (request as unknown as { socket?: { remoteAddress?: string } }).socket
    ?.remoteAddress;
  if (peer) headers["x-forwarded-for"] = peer;

  const send: typeof httpRequest = isHttps
    ? (httpsRequest as unknown as typeof httpRequest)
    : httpRequest;

  return new Promise<Response>((resolve) => {
    let settled = false;

    const proxyReq = send(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (isHttps ? 443 : 80),
        method: request.method,
        path: `${incoming.pathname}${incoming.search}`,
        headers,
      },
      (proxyRes) => {
        settled = true;
        const responseHeaders = new Headers();
        for (let index = 0; index < proxyRes.rawHeaders.length; index += 2) {
          const name = proxyRes.rawHeaders[index];
          const value = proxyRes.rawHeaders[index + 1];
          if (name === undefined || value === undefined) continue;
          if (HOP_BY_HOP.has(name.toLowerCase())) continue;
          responseHeaders.append(name, value);
        }
        const init: ResponseInit = {
          status: proxyRes.statusCode ?? 502,
          headers: responseHeaders,
        };
        if (proxyRes.statusMessage) init.statusText = proxyRes.statusMessage;
        // 204/205/304 carry no body; the Response constructor throws for a
        // non-null body on those statuses, and this callback has no try/catch
        // (an uncaught throw would kill the Nitro process). DELETE
        // /api/images/:id and the widget preflight both return 204.
        const status = init.status;
        const nullBody = status === 204 || status === 205 || status === 304;
        if (nullBody) proxyRes.resume();
        resolve(
          new Response(
            nullBody ? null : (Readable.toWeb(proxyRes) as unknown as BodyInit),
            init,
          ),
        );
      },
    );

    proxyReq.on("error", (error: Error) => {
      if (settled) {
        // Headers already reached the client; the response body stream errors
        // out on the same socket, which ends the exchange.
        return;
      }
      settled = true;
      console.error(`api proxy upstream error: ${error.message}`);
      resolve(
        new Response(JSON.stringify({ error: "Backend unavailable" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    if (request.body) {
      Readable.fromWeb(request.body as unknown as ProxyBodyStream).pipe(proxyReq);
    } else {
      proxyReq.end();
    }
  });
}
