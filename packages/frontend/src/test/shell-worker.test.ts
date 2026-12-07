// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, describe, expect, it, vi } from "vitest";

import { buildShellWorkerSource } from "../../vite/shell-worker";

/**
 * The worker is generated at build time, so the test builds the REAL source and
 * evaluates it against a fake `self` — the shipped bytes are the subject, the
 * same pattern `push-sw.test.ts` uses for the static push worker.
 */
const PRECACHE = [
  "assets/entry.js",
  "assets/entry.css",
  "manifest.webmanifest",
  "offline.html",
  "pwa-192x192.png",
  "pwa-512x512.png",
];

const SOURCE = buildShellWorkerSource({ precache: PRECACHE });

type Listener = (event: unknown) => void;

interface FakeRequest {
  url: string;
  method: string;
  mode: string;
}

interface FakeFetchEvent {
  request: FakeRequest;
  respondWith: ReturnType<typeof vi.fn>;
}

function fetchEvent(url: string, method = "GET", mode = "cors"): FakeFetchEvent {
  return { request: { url, method, mode }, respondWith: vi.fn() };
}

function boot(scope = "https://app.example/") {
  const listeners = new Map<string, Listener>();
  const cacheAdd = vi.fn(async () => undefined);
  const cachePut = vi.fn(async () => undefined);
  const cacheMatch = vi.fn(async (_href: string): Promise<Response | undefined> => undefined);
  const cache = { add: cacheAdd, put: cachePut, match: cacheMatch };
  const cachesStub = {
    open: vi.fn(async () => cache),
    keys: vi.fn(async () => [] as string[]),
    delete: vi.fn(async () => true),
    match: cacheMatch,
  };
  const fetchMock = vi.fn(async () => new Response("network", { status: 200 }));

  vi.stubGlobal("caches", cachesStub);
  vi.stubGlobal("fetch", fetchMock);

  const fakeSelf = {
    location: { origin: "https://app.example" },
    registration: { scope },
    addEventListener: (type: string, handler: Listener) => {
      listeners.set(type, handler);
    },
    skipWaiting: vi.fn(),
    clients: { claim: vi.fn(async () => undefined) },
  };

  new Function("self", SOURCE)(fakeSelf);

  return { listeners, fakeSelf, fetchMock, cacheAdd, cachePut, cacheMatch, cachesStub };
}

/** Absolute URL for a base-relative path under the given scope. */
function urlFor(scope: string, path: string): string {
  const prefix = new URL(scope).pathname.replace(/\/$/, "");
  return `https://app.example${prefix}${path}`;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ["https://app.example/"],
  ["https://app.example/next/"],
])("shell worker routing at %s", (scope) => {
  it("never intercepts the chat SSE POST", () => {
    const { listeners } = boot(scope);
    const event = fetchEvent(urlFor(scope, "/api/workspaces/w/chat/stream"), "POST");

    listeners.get("fetch")?.(event);

    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it("never intercepts a denylisted path", () => {
    const { listeners } = boot(scope);
    const denied = [
      "/api/workspaces/w/chat/stream",
      "/push-sw.js",
      "/push-sw/",
      "/widget/x.js",
      "/wasm/simmetric_wasm_core_bg.wasm",
      "/uploads/a.png",
      "/documents/a.pdf",
      "/dlp/x",
      "/generated/x.png",
      "/avatars/a.png",
      "/branding/logo.png",
    ];

    for (const path of denied) {
      const event = fetchEvent(urlFor(scope, path));
      listeners.get("fetch")?.(event);
      expect(event.respondWith, path).not.toHaveBeenCalled();
    }
  });

  it("never intercepts a cross-origin request", () => {
    const { listeners } = boot(scope);
    const event = fetchEvent("https://evil.example/assets/entry.js");

    listeners.get("fetch")?.(event);

    expect(event.respondWith).not.toHaveBeenCalled();
  });

  it("serves a navigation network-first without caching the response", async () => {
    const { listeners, cachePut } = boot(scope);
    const event = fetchEvent(urlFor(scope, "/chat/7"), "GET", "navigate");

    listeners.get("fetch")?.(event);

    expect(event.respondWith).toHaveBeenCalledTimes(1);
    const response = await (event.respondWith.mock.calls[0]?.[0] as Promise<Response>);
    expect(response.status).toBe(200);
    expect(cachePut).not.toHaveBeenCalled();
  });

  it("falls back to the cached offline page when navigation fails", async () => {
    const { listeners, fetchMock, cacheMatch } = boot(scope);
    const cached = new Response("offline-page", { status: 200 });
    cacheMatch.mockResolvedValueOnce(cached);
    fetchMock.mockRejectedValueOnce(new Error("offline"));

    const event = fetchEvent(urlFor(scope, "/chat/7"), "GET", "navigate");
    listeners.get("fetch")?.(event);

    const response = await (event.respondWith.mock.calls[0]?.[0] as Promise<Response>);
    expect(response).toBe(cached);
  });

  it("answers a plain 503 when no offline page is precached yet", async () => {
    const { listeners, fetchMock, cacheMatch } = boot(scope);
    cacheMatch.mockResolvedValueOnce(undefined);
    fetchMock.mockRejectedValueOnce(new Error("offline"));

    const event = fetchEvent(urlFor(scope, "/chat/7"), "GET", "navigate");
    listeners.get("fetch")?.(event);

    const response = await (event.respondWith.mock.calls[0]?.[0] as Promise<Response>);
    expect(response.status).toBe(503);
  });

  it("serves a precached shell asset from cache without the network", async () => {
    const { listeners, fetchMock, cacheMatch } = boot(scope);
    const cached = new Response("asset", { status: 200 });
    cacheMatch.mockResolvedValueOnce(cached);

    const event = fetchEvent(urlFor(scope, "/assets/entry.js"));
    listeners.get("fetch")?.(event);

    const response = await (event.respondWith.mock.calls[0]?.[0] as Promise<Response>);
    expect(response).toBe(cached);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("shell worker lifecycle", () => {
  it("registers exactly install, activate, fetch and message", () => {
    const { listeners } = boot();

    expect([...listeners.keys()].sort()).toEqual(["activate", "fetch", "install", "message"]);
  });

  it("install precaches every relative entry and never activates the worker", async () => {
    const { listeners, fakeSelf, cacheAdd } = boot();
    const waits: Promise<unknown>[] = [];

    listeners.get("install")?.({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await Promise.all(waits);

    expect(cacheAdd).toHaveBeenCalledTimes(PRECACHE.length);
    expect(fakeSelf.skipWaiting).not.toHaveBeenCalled();
  });

  it("activate deletes foreign caches and claims the clients", async () => {
    const { listeners, cachesStub, fakeSelf } = boot();
    cachesStub.keys.mockResolvedValueOnce(["simmetric-shell-old", "legacy-cache"]);
    const waits: Promise<unknown>[] = [];

    listeners.get("activate")?.({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await Promise.all(waits);

    expect(cachesStub.delete).toHaveBeenCalledTimes(2);
    expect(cachesStub.delete).toHaveBeenCalledWith("simmetric-shell-old");
    expect(cachesStub.delete).toHaveBeenCalledWith("legacy-cache");
    expect(fakeSelf.clients.claim).toHaveBeenCalledTimes(1);
  });

  it("only a SKIP_WAITING message calls skipWaiting", () => {
    const { listeners, fakeSelf } = boot();

    listeners.get("message")?.({ data: { type: "SKIP_WAITING" } });
    expect(fakeSelf.skipWaiting).toHaveBeenCalledTimes(1);

    listeners.get("message")?.({ data: { type: "OTHER" } });
    expect(fakeSelf.skipWaiting).toHaveBeenCalledTimes(1);

    listeners.get("message")?.({ data: undefined });
    expect(fakeSelf.skipWaiting).toHaveBeenCalledTimes(1);
  });
});

describe("generated worker source", () => {
  it("keeps every precache entry relative and free of plugin-runtime paths", () => {
    const match = /const PRECACHE = (\[[^\n]*\]);/.exec(SOURCE);
    expect(match).not.toBeNull();

    const entries = JSON.parse(match?.[1] ?? "[]") as string[];
    expect(entries).toEqual(PRECACHE);

    for (const entry of entries) {
      expect(entry.startsWith("/")).toBe(false);
      expect(entry.includes("http")).toBe(false);
      expect(entry.includes("/plugin-runtime/")).toBe(false);
    }
  });

  it("versions the cache name from the precache list", () => {
    expect(SOURCE).toContain('const CACHE_NAME = "simmetric-shell-');
  });

  it("carries no cache write, dynamic code or server import", () => {
    for (const forbidden of ["cache.put", "importScripts", "node:", "eval"]) {
      expect(SOURCE, forbidden).not.toContain(forbidden);
    }
  });
});
