// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node

import { createHash } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type RequestListener } from "node:http";

import { afterEach, describe, expect, it, vi } from "vitest";

import { proxyTo } from "../lib/api-proxy.server";

type Fixture = { url: string; close: () => Promise<void> };

const fixtures: Fixture[] = [];

async function startServer(handler: RequestListener): Promise<Fixture> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fixture has no port");
  const fixture: Fixture = {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  fixtures.push(fixture);
  return fixture;
}

async function unusedPort(): Promise<number> {
  const fixture = await startServer((_req, res) => res.end());
  const port = Number(new URL(fixture.url).port);
  await fixture.close();
  fixtures.splice(fixtures.indexOf(fixture), 1);
  return port;
}

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) await fixture.close();
  delete process.env["API_PROXY_ORIGIN"];
  delete process.env["SIM_INSTANCE_NONCE"];
  vi.doUnmock("../lib/api-proxy.server");
  vi.doUnmock("@tanstack/react-start/server-entry");
  vi.resetModules();
});

describe("proxyTo", () => {
  it("flushes the first SSE chunk while the upstream is still open", async () => {
    let upstreamEnded = false;
    const fixture = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("data: one\n\n");
      setTimeout(() => {
        upstreamEnded = true;
        res.end("data: two\n\n");
      }, 200);
    });

    const response = await proxyTo(
      fixture.url,
      new Request(`${fixture.url}/api/chat`, { headers: { accept: "text/event-stream" } }),
    );
    expect(response.status).toBe(200);

    const body = response.body;
    if (!body) throw new Error("proxied response has no body");
    const reader = body.getReader();
    const first = await reader.read();
    expect(upstreamEnded).toBe(false);
    expect(new TextDecoder().decode(first.value)).toContain("data: one");

    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toContain("data: two");
    await reader.cancel();
  });

  it("proxies a 204 with no body without throwing", async () => {
    // DELETE /api/images/:id and the widget preflight return 204; a non-null
    // body makes the Response constructor throw and would kill Nitro.
    const fixture = await startServer((_req, res) => {
      res.writeHead(204);
      res.end();
    });

    const response = await proxyTo(
      fixture.url,
      new Request(`${fixture.url}/api/images/img-1`, { method: "DELETE" }),
    );
    expect(response.status).toBe(204);
    expect(response.body).toBeNull();
  });

  it("round-trips a 2 MB request body byte-identically", async () => {
    const payload = Buffer.alloc(2 * 1024 * 1024);
    for (let index = 0; index < payload.length; index += 1) payload[index] = index % 251;
    const expected = createHash("sha256").update(payload).digest("hex");

    const fixture = await startServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const received = Buffer.concat(chunks);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            length: received.length,
            sha: createHash("sha256").update(received).digest("hex"),
          }),
        );
      });
    });

    const response = await proxyTo(
      fixture.url,
      new Request(`${fixture.url}/api/upload`, {
        method: "POST",
        body: payload,
        headers: { "content-type": "application/octet-stream" },
      }),
    );
    const result = (await response.json()) as { length: number; sha: string };
    expect(result.length).toBe(payload.length);
    expect(result.sha).toBe(expected);
  });

  it("sets X-Forwarded-Proto: http and rewrites Host to the target", async () => {
    let seen: IncomingHttpHeaders = {};
    const fixture = await startServer((req, res) => {
      seen = req.headers;
      res.end("ok");
    });

    const response = await proxyTo(
      fixture.url,
      new Request(`${fixture.url}/api/avatars/me`, { headers: { host: "app.local" } }),
    );
    await response.text();

    expect(seen["x-forwarded-proto"]).toBe("http");
    expect(seen.host).toBe(new URL(fixture.url).host);
  });

  it("answers 502 with the JSON body when the upstream refuses", async () => {
    const port = await unusedPort();
    const origin = `http://127.0.0.1:${port}`;
    const response = await proxyTo(origin, new Request(`${origin}/api/system/is-initialized`));

    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Backend unavailable" });
  });
});

describe("Nitro fetch entry", () => {
  it("does not proxy when API_PROXY_ORIGIN is unset, and /healthz still answers", async () => {
    vi.resetModules();
    vi.doMock("../lib/api-proxy.server", () => ({ proxyTo: vi.fn() }));
    vi.doMock("@tanstack/react-start/server-entry", () => ({
      default: { fetch: () => new Response("ssr") },
    }));
    delete process.env["API_PROXY_ORIGIN"];

    const entry = (await import("../server")).default;
    const proxyModule = await import("../lib/api-proxy.server");

    const healthz = await entry.fetch(new Request("http://app.local/healthz"), {}, {});
    expect(healthz.status).toBe(200);
    expect(await healthz.json()).toEqual({ status: "ok" });

    const api = await entry.fetch(new Request("http://app.local/api/system"), {}, {});
    expect(api.status).toBe(200);
    expect(proxyModule.proxyTo).not.toHaveBeenCalled();
  });

  it("echoes SIM_INSTANCE_NONCE on GET and answers HEAD", async () => {
    vi.resetModules();
    vi.doMock("../lib/api-proxy.server", () => ({ proxyTo: vi.fn() }));
    vi.doMock("@tanstack/react-start/server-entry", () => ({
      default: { fetch: () => new Response("ssr") },
    }));
    process.env["SIM_INSTANCE_NONCE"] = "nonce-265";

    const entry = (await import("../server")).default;

    const get = await entry.fetch(new Request("http://app.local/healthz"), {}, {});
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual({ status: "ok", instanceNonce: "nonce-265" });

    const head = await entry.fetch(
      new Request("http://app.local/healthz", { method: "HEAD" }),
      {},
      {},
    );
    expect(head.status).toBe(200);

    delete process.env["SIM_INSTANCE_NONCE"];
    const plain = await entry.fetch(new Request("http://app.local/healthz"), {}, {});
    expect(await plain.json()).toEqual({ status: "ok" });
  });
});
