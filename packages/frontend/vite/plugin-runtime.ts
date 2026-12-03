// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Plugin runtime build integration — Phase 241 PLG-02.
//
// The plugin contract is four stable, same-ORIGIN ESM URLs that every plugin
// chunk imports instead of bundling React itself:
//
//   /plugin-runtime/react.js
//   /plugin-runtime/jsx-runtime.js
//   /plugin-runtime/react-dom.js
//   /plugin-runtime/react-dom-client.js
//
// They must be chunks of THIS build, not a second Vite build: only then does
// the browser's module registry hand plugin and app the SAME hashed React
// chunk (one reconciler; a second copy raises `Invalid hook call`).
//
// THE MECHANISM IS LOAD-BEARING. Declaring the facades through
// `environments.client.build.rolldownOptions.input` fails the build:
//
//   [plugin tanstack-start:start-manifest-capture-client-build]
//   Error: multiple entries detected
//
// `@tanstack/react-start@1.168.60` allows exactly one chunk with
// `isEntry: true`. `this.emitFile({ type: "chunk" })` also produces
// `isEntry: true`, so this plugin demotes the four facade chunks back to
// `isEntry: false` in a `normal` plugin's `generateBundle` — which runs BEFORE
// Start's `enforce: "post"` manifest capture. Verified empirically on
// 2026-11-06 (RESEARCH Pattern 1). A Start upgrade may move that post hook;
// if the build starts failing with `multiple entries detected`, re-check the
// demotion order rather than switching to `rolldownOptions.input`.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginOption } from "vite";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * The structural shape this plugin needs from `generateBundle`'s bundle. Vite
 * 8 types the bundle with Rolldown's `OutputBundle`, which is not re-exported
 * by `vite` (and `rolldown` is not a declared dependency under pnpm
 * strictness), so the fields actually read here are spelled out.
 */
type BundleOutput =
  | { type: "chunk"; imports: string[]; modules: Record<string, unknown> }
  | { type: "asset" };
type Bundle = Record<string, BundleOutput>;

/**
 * The React CJS core. Its module id is the structural proof of "one React
 * instance": a second reconciler would be a second chunk carrying this module.
 */
const REACT_CORE_MODULE =
  /(?:^|\/)node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?react\/cjs\/react\.(?:production|development)\.js$/;

/**
 * The JSX runtime core. In React 19 this is a STANDALONE CJS core: it does not
 * require `react` (verified on react@19.3.1). The `jsx-runtime` facade
 * therefore sources `Fragment` from `react` as well, which keeps that facade
 * in the React core's import closure; this check adds the complementary
 * invariant that there is exactly one shared JSX runtime chunk, or plugin and
 * app would compile elements with two different runtimes.
 */
const JSX_RUNTIME_CORE_MODULE =
  /(?:^|\/)node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?react\/cjs\/react-jsx-runtime\.(?:production|development)\.js$/;

/** The four facade sources and the exact file names they must be emitted at. */
const FACADES = [
  { id: "src/plugin-runtime/react.ts", fileName: "plugin-runtime/react.js" },
  { id: "src/plugin-runtime/jsx-runtime.ts", fileName: "plugin-runtime/jsx-runtime.js" },
  { id: "src/plugin-runtime/react-dom.ts", fileName: "plugin-runtime/react-dom.js" },
  {
    id: "src/plugin-runtime/react-dom-client.ts",
    fileName: "plugin-runtime/react-dom-client.js",
  },
] as const;

/** File names of the chunks whose module list matches `pattern`. */
function chunksContaining(bundle: Bundle, pattern: RegExp): string[] {
  return Object.entries(bundle)
    .filter(
      ([, output]) =>
        output.type === "chunk" &&
        Object.keys(output.modules).some((id) => pattern.test(id)),
    )
    .map(([fileName]) => fileName);
}

/** The set of chunk file names reachable from `fileName` through static imports. */
function collectImportClosure(bundle: Bundle, fileName: string): Set<string> {
  const closure = new Set<string>();
  const pending = [fileName];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    if (closure.has(current)) continue;
    closure.add(current);
    const output = bundle[current];
    if (output?.type !== "chunk") continue;
    for (const imported of output.imports) {
      if (!closure.has(imported)) pending.push(imported);
    }
  }
  return closure;
}

/**
 * Fail the build unless the client graph carries exactly one React instance
 * and every facade resolves to the shared graph (PLG-02 / T-241-01).
 *
 * FILENAME CONTRACT (shared with `scripts/check-plugin-runtime.mjs` and plan
 * 10's community-bundle gate): Rolldown names a chunk after its entry module,
 * so React's CJS entry is emitted at `.output/public/assets/react-<hash>.js`.
 * This in-build assertion can use module ids because `generateBundle` exposes
 * `modules`; the post-build gate has no module ids and therefore identifies
 * that same file by the `^react-[A-Za-z0-9_-]{6,}\.js$` basename contract.
 */
function assertSingleReact(bundle: Bundle): void {
  // Anti-vacuity: an empty scan must never read as "one React copy".
  if (Object.keys(bundle).length === 0) {
    throw new Error(
      "plugin-runtime: the client bundle is empty — refusing to prove " +
        "\"exactly one React copy\" from an empty scan",
    );
  }

  const reactChunks = chunksContaining(bundle, REACT_CORE_MODULE);
  if (reactChunks.length !== 1) {
    throw new Error(
      `plugin-runtime: expected exactly one React core chunk ` +
        `(react/cjs/react.production.js), found ${reactChunks.length}` +
        (reactChunks.length > 0 ? `: ${reactChunks.join(", ")}` : "") +
        " — a second copy means a second reconciler (Invalid hook call)",
    );
  }
  const reactChunk = reactChunks[0] as string;

  const jsxRuntimeChunks = chunksContaining(bundle, JSX_RUNTIME_CORE_MODULE);
  if (jsxRuntimeChunks.length !== 1) {
    throw new Error(
      `plugin-runtime: expected exactly one React JSX runtime core chunk, ` +
        `found ${jsxRuntimeChunks.length}` +
        (jsxRuntimeChunks.length > 0 ? `: ${jsxRuntimeChunks.join(", ")}` : ""),
    );
  }

  for (const facade of FACADES) {
    const output = bundle[facade.fileName];
    if (output?.type !== "chunk") {
      throw new Error(
        `plugin-runtime: facade ${facade.fileName} was not emitted as a chunk`,
      );
    }
    const closure = collectImportClosure(bundle, facade.fileName);

    if (!closure.has(reactChunk)) {
      throw new Error(
        `plugin-runtime: ${facade.fileName} does not import the single React ` +
          `core chunk (${reactChunk}) directly or transitively`,
      );
    }
  }
}

export function pluginRuntime(): PluginOption {
  return {
    name: "simmetric-plugin-runtime",

    // Emit the four facades as chunks of the client graph. `emitFile` is the
    // only entry mechanism TanStack Start accepts; the demotion in
    // `generateBundle` is what makes them non-entries.
    buildStart() {
      if (this.environment.name !== "client") return;
      for (const facade of FACADES) {
        this.emitFile({
          type: "chunk",
          id: resolve(PACKAGE_ROOT, facade.id),
          fileName: facade.fileName,
          preserveSignature: "exports-only",
        });
      }
    },

    generateBundle(_options, bundle) {
      if (this.environment.name !== "client") return;

      // `isEntry` is read-only on the public OutputChunk type; the write is
      // the whole point and is safe here — this hook runs before Start reads
      // the flag.
      const facadeFiles = new Set<string>(
        FACADES.map((facade) => facade.fileName),
      );
      for (const [fileName, output] of Object.entries(bundle)) {
        if (output.type === "chunk" && facadeFiles.has(fileName)) {
          (output as { isEntry: boolean }).isEntry = false;
        }
      }

      assertSingleReact(bundle);
    },

    // Dev parity: a plugin chunk hardcodes `/plugin-runtime/react.js` in both
    // dev and production; that path does not exist on disk in dev. Registering
    // the middleware directly (rather than returning a post hook) places it
    // BEFORE Vite's transform middleware, so the rewritten `/src/...` URL is
    // transformed against the same optimized React dependency as the app —
    // one React instance in dev too. No-op for `vite build`.
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const originalUrl = req.url;
        if (!originalUrl) {
          next();
          return;
        }
        const queryIndex = originalUrl.indexOf("?");
        const pathname =
          queryIndex === -1 ? originalUrl : originalUrl.slice(0, queryIndex);
        const suffix = queryIndex === -1 ? "" : originalUrl.slice(queryIndex);
        const match = /^\/plugin-runtime\/([a-z][a-z-]*)\.js$/.exec(pathname);
        if (match) {
          req.url = `/src/plugin-runtime/${match[1]}.ts${suffix}`;
        }
        next();
      });
    },
  };
}
