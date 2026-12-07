// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Shell service-worker emission — Phase 262 PWA-01/PWA-02.
//
// This plugin writes `sw.js` into the CLIENT build output (and therefore into
// `.output/public`, served by Nitro at the app base). It is a local Vite plugin
// on the same `emitFile` mechanism the `/plugin-runtime` facades and the
// generated manifest already use: no `vite-plugin-pwa`, no workbox, no new
// dependency.
//
// The precache is the ENTRY CHUNK's static import closure plus its imported
// CSS, the generated manifest, the two icons and the generated offline page.
// Never the four facades (`/plugin-runtime/*.js`) and never a lazily loaded
// chunk: the shell is what a navigation needs before the network can answer,
// nothing more.
//
// `pluginRuntime()` runs first (see vite.config.ts) and demotes the facades to
// `isEntry: false` in its own `generateBundle`; this plugin runs after it, so
// the closure walk sees exactly one entry chunk.
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { PluginOption } from "vite";

import { buildOfflinePage, OFFLINE_PAGE_FILE } from "./offline-page";

/** The emitted worker file name under the client output root. */
export const SHELL_WORKER_FILE = "sw.js";

/** Cache Storage prefix; the version hash is appended at build time. */
export const CACHE_PREFIX = "simmetric-shell-";

/**
 * Request paths the worker never intercepts (base-stripped). These are the
 * authenticated/streaming surfaces: API and SSE, the separate push worker, the
 * widget embedding service, the wasm binary, uploads/documents/DLP previews and
 * generated or user-scoped images. Every one of them must reach the network
 * untouched (T-262-03).
 */
const DENY_PREFIXES = [
  "/api/",
  "/push-sw",
  "/widget/",
  "/wasm/",
  "/uploads/",
  "/documents/",
  "/dlp/",
  "/generated/",
  "/avatars/",
  "/branding/",
] as const;

/**
 * The structural shape this plugin needs from `generateBundle`'s bundle. Vite 8
 * types the bundle with Rolldown's `OutputBundle`, which is not re-exported by
 * `vite` (and `rolldown` is not a declared dependency under pnpm strictness), so
 * the fields actually read here are spelled out — same approach as
 * `vite/plugin-runtime.ts`.
 */
type BundleOutput =
  | {
      type: "chunk";
      imports: string[];
      modules: Record<string, unknown>;
      isEntry?: boolean;
      viteMetadata?: { importedCss?: Set<string> };
    }
  | { type: "asset" };
type Bundle = Record<string, BundleOutput>;

/** Only emitted asset names are precacheable — a chunk is always under `assets/`. */
function relativeAssets(names: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const name of names) {
    if (name.startsWith("assets/")) out.add(name);
  }
  return out;
}

/**
 * CSS emitted as standalone assets. This build references its stylesheets
 * through `?url` links (the root route injects them into `head()`), so no chunk
 * declares them in `viteMetadata.importedCss`; the closure therefore carries no
 * CSS. The precache still needs the shell stylesheets, and every emitted CSS
 * asset is one (styling only, no privacy-bearing content).
 */
function collectCssAssets(bundle: Bundle): Set<string> {
  const out = new Set<string>();
  for (const [fileName, output] of Object.entries(bundle)) {
    if (output.type === "asset" && /^assets\/[^/]+\.css$/.test(fileName)) {
      out.add(fileName);
    }
  }
  return out;
}

/**
 * The entry chunk's transitive static import closure plus the CSS each closure
 * chunk declares through `viteMetadata.importedCss`. Throws when the bundle
 * does not carry exactly one entry chunk: that means the facades were not
 * demoted (or a Start upgrade moved the demotion), and the precache would be
 * wrong.
 */
export function collectEntryClosure(bundle: Bundle): {
  js: Set<string>;
  css: Set<string>;
} {
  const entryFiles = Object.entries(bundle)
    .filter(([, output]) => output.type === "chunk" && output.isEntry === true)
    .map(([fileName]) => fileName);

  if (entryFiles.length !== 1) {
    throw new Error(
      `shell-worker: expected exactly one entry chunk, found ${entryFiles.length}` +
        (entryFiles.length > 0 ? `: ${entryFiles.join(", ")}` : ""),
    );
  }

  const js = new Set<string>();
  const css = new Set<string>();
  const pending: string[] = [entryFiles[0] as string];

  while (pending.length > 0) {
    const current = pending.pop() as string;
    if (js.has(current)) continue;
    const output = bundle[current];
    if (output?.type !== "chunk") continue;
    js.add(current);
    for (const imported of output.imports) {
      if (!js.has(imported)) pending.push(imported);
    }
    const importedCss = output.viteMetadata?.importedCss;
    if (importedCss !== undefined) {
      for (const name of importedCss) css.add(name);
    }
  }

  return { js: relativeAssets(js), css: relativeAssets(css) };
}

/**
 * The worker source, as a plain-JS string. Every precache entry is RELATIVE and
 * resolved at runtime against `self.registration.scope`, which is what makes
 * `/` and `/next/` one code path with no `base` parameter.
 *
 * Routing contract (T-262-03/T-262-04):
 * - non-GET, cross-origin and denylisted requests are not intercepted;
 * - navigations are network-first and the network response is never cached;
 *   on failure the static `offline.html` answers (or a plain 503 when it is not
 *   precached);
 * - only precached shell assets are served cache-first.
 */
export function buildShellWorkerSource({ precache }: { precache: string[] }): string {
  const version = createHash("sha256")
    .update(precache.join("\n"))
    .digest("hex")
    .slice(0, 12);

  return `// Simmetric Chat shell worker — generated by vite/shell-worker.ts. Do not edit.
const PRECACHE = ${JSON.stringify(precache)};
const PRECACHE_SET = new Set(PRECACHE);
const CACHE_NAME = ${JSON.stringify(`${CACHE_PREFIX}${version}`)};
const DENY_PREFIXES = ${JSON.stringify(DENY_PREFIXES)};

function scopePathname() {
  return new URL(self.registration.scope).pathname;
}

function appPath(url) {
  const scope = scopePathname();
  if (url.pathname.indexOf(scope) === 0) {
    return "/" + url.pathname.slice(scope.length);
  }
  return url.pathname;
}

async function networkFirst(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const cached = await caches.match(
      new URL("offline.html", self.registration.scope).href,
    );
    if (cached) return cached;
    return new Response("Offline", {
      status: 503,
      headers: { "content-type": "text/plain" },
    });
  }
}

async function cacheFirst(href) {
  const cached = await caches.match(href);
  if (cached) return cached;
  return fetch(href);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const path = appPath(url);
  for (const prefix of DENY_PREFIXES) {
    if (path.indexOf(prefix) === 0) return;
  }
  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }
  const relative = path.slice(1);
  if (PRECACHE_SET.has(relative)) {
    event.respondWith(cacheFirst(url.href));
  }
});

self.addEventListener("install", (event) => {
  // Deliberately no automatic activation: a new worker waits until the page
  // posts SKIP_WAITING, so an update never takes over mid-session.
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const scope = self.registration.scope;
      await Promise.allSettled(
        PRECACHE.map((entry) => cache.add(new URL(entry, scope).href)),
      );
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== CACHE_NAME) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});
`;
}

/**
 * Emits `sw.js` and `offline.html` into the client output. Both are build-time
 * facts: the precache list only exists once the bundle is finalized, and the
 * offline page must link the app root correctly for the configured base.
 *
 * `base` is used ONLY for the offline page's retry link — the worker derives
 * every path from `self.registration.scope` at runtime, so `/` and `/next/`
 * share one worker source.
 *
 * The `closeBundle` fallback writes the same bytes directly when an emitted
 * asset did not land (RESEARCH A1); it never overwrites a file that is already
 * there, so it is idempotent.
 */
export function shellWorkerPlugin(base: string): PluginOption {
  const emitted = new Map<string, string>();

  const writeFallback = (outDir: string): void => {
    for (const [fileName, source] of emitted) {
      const target = join(outDir, fileName);
      if (existsSync(target)) continue;
      writeFileSync(target, source, "utf8");
    }
  };

  return {
    name: "simmetric-shell-worker",

    generateBundle(_options, bundle) {
      if (this.environment.name !== "client") return;

      const closure = collectEntryClosure(bundle as Bundle);
      const css = closure.css.size > 0 ? closure.css : collectCssAssets(bundle as Bundle);
      const offlinePage = buildOfflinePage(base);
      const precache = [
        ...closure.js,
        ...css,
        "manifest.webmanifest",
        "pwa-192x192.png",
        "pwa-512x512.png",
        OFFLINE_PAGE_FILE,
      ];
      const workerSource = buildShellWorkerSource({ precache });

      emitted.set(OFFLINE_PAGE_FILE, offlinePage);
      emitted.set(SHELL_WORKER_FILE, workerSource);

      this.emitFile({ type: "asset", fileName: OFFLINE_PAGE_FILE, source: offlinePage });
      this.emitFile({ type: "asset", fileName: SHELL_WORKER_FILE, source: workerSource });
    },

    closeBundle() {
      if (this.environment.name !== "client") return;
      if (emitted.size === 0) return;
      writeFallback(this.environment.config.build.outDir);
    },
  };
}
