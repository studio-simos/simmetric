// Build and dev-server configuration for this app: TanStack Start for SSR,
// Tailwind v4 for styling, Nitro for the production bundle. It is written out
// here in full — no wrapper package decides how the project builds.
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import babel from "@rolldown/plugin-babel";
import react from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { fileURLToPath } from "node:url";
import { defineConfig, type PluginOption, type UserConfig } from "vite";

import { buildDevProxy, type DevProxyEntry } from "./src/lib/dev-proxy";
import { manifestWebmanifest } from "./vite/manifest-webmanifest";
import { pluginRuntime } from "./vite/plugin-runtime";
import { shellWorkerPlugin } from "./vite/shell-worker";

// The simmetric-chat API server. Override when the backend runs elsewhere.
const apiTarget = process.env["VITE_BACKEND_TARGET"] ?? "http://localhost:3000";

// The widget service that serves the Embed preview. Override when it runs elsewhere.
const widgetTarget = process.env["VITE_WIDGET_TARGET"] ?? "http://localhost:3211";

// The one version authority the bundle may read. In SSR there is no
// `index.html` to inject into, so the version is a build-time constant that
// the client entry assigns to `window.__APP_VERSION__` (see src/lib/app-version.ts).
const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

// The `@simmetric-chat/shared` SOURCE directory. The client consumes the shared
// contract as source (SHARED-01, D-03) so `node:fs`/`loadRootEnv` in the CJS
// barrel never reach the browser graph. Trailing slash kept: the subpath alias
// appends the remainder of the specifier directly.
const sharedSrc = fileURLToPath(new URL("../shared/src/", import.meta.url)).replace(/\/?$/, "/");

// The wasm-bindgen glue emitted by `pnpm wasm:build` (packages/wasm-core/pkg).
// The .wasm binary itself is NOT bundled: src/lib/wasm-loader.ts fetches it
// same-origin from public/wasm (copied there by scripts/copy-wasm.mjs).
const wasmCorePkg = fileURLToPath(new URL("../wasm-core/pkg/", import.meta.url)).replace(/\/?$/, "/");

/** The first proxy entry whose key matches, in insertion order (as Vite does). */
function matchProxyEntry(
  entries: Record<string, DevProxyEntry>,
  url: string,
): DevProxyEntry | undefined {
  for (const [key, entry] of Object.entries(entries)) {
    const matched = key.startsWith("^") ? new RegExp(key).test(url) : url.startsWith(key);
    if (matched) return entry;
  }
  return undefined;
}

/** Forward one request to a proxy target with node:http/https only. */
function forwardToTarget(req: IncomingMessage, res: ServerResponse, entry: DevProxyEntry): void {
  const target = new URL(entry.target);
  const isHttps = target.protocol === "https:";
  const headers = { ...req.headers };
  if (entry.changeOrigin) headers.host = target.host;

  const send = isHttps ? httpsRequest : httpRequest;
  const proxyReq = send(
    {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (isHttps ? 443 : 80),
      method: req.method,
      path: req.url,
      headers,
      ...(isHttps && entry.secure === false ? { rejectUnauthorized: false } : {}),
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
      proxyRes.pipe(res);
    },
  );

  proxyReq.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Backend unavailable" }));
    } else {
      res.end();
    }
  });

  req.pipe(proxyReq);
}

/**
 * API/widget proxy for `vite preview`. It MUST be registered before `nitro()`:
 * Vite runs every `configurePreviewServer` hook in plugin order, and Nitro's
 * preview middleware answers every request without calling `next()`. A proxy
 * declared in `preview.proxy` runs after the hooks and therefore loses.
 *
 * Unmatched requests fall through to Nitro (the SSR document and /assets).
 * No `http-proxy` dependency: it is not resolvable under pnpm strictness, and
 * node:http/https is enough for this map.
 */
function previewApiProxy(entries: Record<string, DevProxyEntry>): PluginOption {
  return {
    name: "simmetric-preview-proxy",
    apply: (_config, env) => env.isPreview === true,
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        const entry = matchProxyEntry(entries, req.url ?? "");
        if (!entry) {
          next();
          return;
        }
        forwardToTarget(req, res, entry);
      });
    },
  };
}

export default defineConfig(async ({ command, mode, isPreview }): Promise<UserConfig> => {
  const plugins: PluginOption[] = [];

  // The TanStack devtools panel is a development aid, injected only while the
  // dev server runs: it has no business in a production bundle.
  if (mode === "development") {
    const { devtools } = await import("@tanstack/devtools-vite");
    plugins.push(
      devtools({
        logging: false,
        eventBusConfig: { enabled: false },
        enhancedLogs: { enabled: false },
        consolePiping: { enabled: false },
        removeDevtoolsOnBuild: false,
        injectSource: { enabled: true },
      }),
    );
  }

  plugins.push(
    tailwindcss(),
    tanstackStart({
      // Redirect TanStack Start's bundled server entry to src/server.ts (our
      // SSR error wrapper). nitro/vite builds from this.
      server: { entry: "server" },
      // A client module that reaches for `server/**` or `server-only` fails the
      // build instead of shipping server code to the browser.
      importProtection: {
        behavior: "error",
        client: { files: ["**/server/**"], specifiers: ["server-only"] },
      },
    }),
    react(),
    // The React Compiler memoizes components automatically. It runs as a Babel
    // plugin (the supported path for @vitejs/plugin-react 6); a component that
    // breaks the Rules of React is skipped, not broken — the react-hooks lint
    // rules name it.
    babel({ plugins: [["babel-plugin-react-compiler", { target: "19" }]] }),
  );

  // The four /plugin-runtime/*.js facades (PLG-02). Must be registered before
  // nitro() so the client environment it reads and demotes is the one Start
  // emits; the plugin name orders it after the Start/react plugins and before
  // Start's `enforce: "post"` manifest capture (see vite/plugin-runtime.ts).
  plugins.push(pluginRuntime());

  // The generated PWA manifest (D-12). Same base expression as `base:` below,
  // so the emitted manifest and the emitted asset URLs cannot disagree. Must be
  // before nitro() like the other client-output emitters.
  plugins.push(manifestWebmanifest(process.env["VITE_BASE_PATH"] ?? "/"));

  // The generated shell service worker and offline page (PWA-01/PWA-02). Must
  // run AFTER pluginRuntime(): the four facades are demoted to `isEntry: false`
  // in its `generateBundle`, and only then does the entry-closure walk see one
  // entry chunk. The base is the same expression as `base:` and the manifest
  // plugin; the worker itself reads the scope at runtime and only the offline
  // page's retry link needs it. The client environment is the only one served.
  plugins.push(shellWorkerPlugin(process.env["VITE_BASE_PATH"] ?? "/"));

  // Registered BEFORE nitro(): preview hook order is plugin order, so this is
  // what makes /api and /widget/ reach Express and the widget service at all.
  plugins.push(previewApiProxy(buildDevProxy(apiTarget, widgetTarget)));

  // Production is a Node server behind nginx, not a Cloudflare Worker. Preview
  // needs the same server: `vite preview` serves the production SSR output.
  // `command !== "dev"` is not a ConfigEnv value — it would enable Nitro in
  // `vite dev`, where it must stay off.
  if (command === "build" || isPreview) plugins.push(nitro({ preset: "node-server" }));

  return {
    plugins,
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
      // AGPL §13 source offer — operators running a MODIFIED build must set
      // VITE_SOURCE_CODE_URL to their Corresponding Source (docs/DEPLOYMENT.md).
      __SOURCE_CODE_URL__: JSON.stringify(
        process.env["VITE_SOURCE_CODE_URL"] || "https://github.com/studio-simos/simmetric",
      ),
      // Operational SearXNG page (docs/SEARXNG.md) — forks can point their
      // build at their own copy with VITE_SEARXNG_DOCS_URL.
      __SEARXNG_DOCS_URL__: JSON.stringify(
        process.env["VITE_SEARXNG_DOCS_URL"] ||
          "https://github.com/studio-simos/simmetric/blob/main/docs/SEARXNG.md",
      ),
    },
    css: { transformer: "lightningcss" },
    resolve: {
      // The `@/*` alias comes from tsconfig.json; Vite reads it itself.
      tsconfigPaths: true,
      // ORDER IS LOAD-BEARING (D-08): a string `find` matches the exact
      // specifier AND any `find + "/"` prefix (@rollup/plugin-alias semantics),
      // so the exact barrel entry must come AFTER the subpath regex or
      // `@simmetric-chat/shared/schemas/system.schema` would resolve to
      // `.../index.ts/schemas/system.schema`. Type-only imports use the barrel;
      // runtime values use the source module that owns them.
      alias: [
        { find: /^@simmetric-chat\/shared\/(.+)$/, replacement: `${sharedSrc}$1` },
        { find: "@simmetric-chat/shared", replacement: `${sharedSrc}index.ts` },
        { find: "@wasm-core", replacement: `${wasmCorePkg}simmetric_wasm_core.js` },
      ],
      dedupe: [
        "react",
        "react-dom",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
        "@tanstack/react-query",
        "@tanstack/query-core",
        // Two router copies split the router context and break hydration.
        "@tanstack/react-router",
        "@tanstack/router-core",
        "@tanstack/history",
        // Dedupe anchor: the aliased shared source imports zod, resolvable from
        // THIS project root only because the frontend declares it (D-03).
        "zod",
      ],
    },
    // Any non-aliased resolution of the workspace package (e.g. a future
    // subpath the regex above does not catch) is bundled, not externalized —
    // the built server must never see a CJS barrel import (D-03).
    ssr: {
      noExternal: ["@simmetric-chat/shared"],
    },
    optimizeDeps: {
      include: [
        "react",
        "react-dom",
        "react-dom/client",
        "react/jsx-runtime",
        "react/jsx-dev-runtime",
      ],
      ignoreOutdatedRequests: true,
    },
    // Production builds served under the reverse proxy at /next; dev stays at /.
    base: process.env["VITE_BASE_PATH"] ?? "/",
    server: {
      host: "::",
      // 5173 + strictPort is the repo contract (Playwright baseURL,
      // ALLOWED_ORIGINS, the listener preflight). Falling back to another port
      // would silently start a second, undiscoverable server.
      port: 5173,
      strictPort: true,
      // preview.proxy inherits server.proxy by default, so this covers both.
      proxy: buildDevProxy(apiTarget, widgetTarget),
    },
    preview: {
      // Mandatory: Nitro's preview plugin forces port 3000 when preview.port
      // is absent — the same port Express uses.
      port: 5173,
      strictPort: true,
    },
  };
});
