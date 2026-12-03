#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * check-plugin-runtime.mjs — post-build gate for the plugin runtime (Phase 241
 * PLG-02).
 *
 * Appended to the frontend `build` script AFTER `vite build`, so it inspects
 * the artifact the real config just produced. It deliberately does NOT
 * rebuild: a runtime-only rebuild would not prove that the facades and the app
 * share one React chunk.
 *
 * The in-build gate (`vite/plugin-runtime.ts` → `assertSingleReact`) uses
 * module ids, which `generateBundle` exposes. This script has no module ids
 * (the bundle ships no sourcemap) and therefore shares one written filename
 * contract with it and with plan 10's community-bundle gate:
 *
 *   Rolldown names a chunk after its entry module, so React's CJS entry is
 *   emitted as `assets/react-<hash>.js`, and the JSX runtime as a separate
 *   `assets/jsx-runtime-<hash>.js`.
 *
 * Assertions, in order:
 *   1. the four artifacts exist at their stable same-origin paths;
 *   2. each parses as ESM (`node --check` on a temporary `.mjs` copy, so the
 *      check does not depend on the output directory's package type);
 *   3. each facade carries its documented surface in the emitted text;
 *   4. the one-copy invariant: exactly one React core asset matches the
 *      `^react-<hash>.js$` contract (excluding `react-dom*`/`react-jsx*`),
 *      `plugin-runtime/react.js` imports it directly, and the import closure
 *      of all four facades reaches that same file.
 *
 * Usage: node packages/frontend/scripts/check-plugin-runtime.mjs
 * Exit 0 = the plugin runtime contract holds · Exit 1 = it does not.
 */

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const PUBLIC_DIR = path.join(PACKAGE_ROOT, ".output", "public");
const RUNTIME_DIR = path.join(PUBLIC_DIR, "plugin-runtime");
const ASSETS_DIR = path.join(PUBLIC_DIR, "assets");

const ARTIFACTS = [
  "react.js",
  "jsx-runtime.js",
  "react-dom.js",
  "react-dom-client.js",
];

/** Names each facade must expose in the emitted text (minified aliases keep
 *  the exported binding names). */
const EXPECTED_SURFACE = {
  "react.js": ["useState", "RUNTIME_VERSION"],
  "jsx-runtime.js": ["Fragment", "jsx", "jsxs"],
  "react-dom.js": ["createPortal"],
  "react-dom-client.js": ["createRoot"],
};

/**
 * The React core filename contract. `react-dom-*` and `react-jsx*` also match
 * the hash shape, so they are excluded explicitly.
 */
const REACT_CORE_ASSET = /^react-[A-Za-z0-9_-]{6,}\.js$/;

const FROM_IMPORT = /\bfrom\s*["']([^"']+)["']/g;
const BARE_IMPORT = /\bimport\s*["']([^"']+)["']/g;

function fail(message) {
  console.error(`check-plugin-runtime: ${message}`);
  process.exit(1);
}

function isFile(absolutePath) {
  return existsSync(absolutePath) && statSync(absolutePath).isFile();
}

/** Every specifier of a static `import` in the emitted text (minified ESM). */
function importsOf(absolutePath) {
  const source = readFileSync(absolutePath, "utf-8");
  const specifiers = [];
  for (const pattern of [FROM_IMPORT, BARE_IMPORT]) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(source)) !== null) specifiers.push(match[1]);
  }
  return specifiers;
}

/**
 * The set of files under `.output/public` reachable from `entryRelative`
 * through relative static imports. Bare specifiers are external and irrelevant
 * here: every facade shares the hashed chunks of the same client build.
 */
function importClosure(entryRelative) {
  const closure = new Set();
  const pending = [entryRelative];
  while (pending.length > 0) {
    const relative = pending.pop();
    if (closure.has(relative)) continue;
    closure.add(relative);

    const absolute = path.join(PUBLIC_DIR, relative);
    if (!isFile(absolute)) continue;

    for (const specifier of importsOf(absolute)) {
      if (!specifier.startsWith(".")) continue;
      const target = path.resolve(path.dirname(absolute), specifier);
      const targetRelative = path.relative(PUBLIC_DIR, target);
      if (
        targetRelative.startsWith("..") ||
        path.isAbsolute(targetRelative)
      ) {
        continue;
      }
      pending.push(targetRelative);
    }
  }
  return closure;
}

function main() {
  // 1. Artifact existence.
  for (const artifact of ARTIFACTS) {
    const absolute = path.join(RUNTIME_DIR, artifact);
    if (!isFile(absolute)) {
      fail(
        `missing artifact ${path.relative(process.cwd(), absolute)} — run ` +
          "`vite build` before this check (it is appended to the build script)",
      );
    }
  }

  // 2. ESM parse under Node, on a `.mjs` copy so the parse does not depend on
  //    the output directory's package type.
  const tempDir = mkdtempSync(path.join(tmpdir(), "plugin-runtime-"));
  try {
    for (const artifact of ARTIFACTS) {
      const copy = path.join(tempDir, artifact.replace(/\.js$/, ".mjs"));
      copyFileSync(path.join(RUNTIME_DIR, artifact), copy);
      const parsed = spawnSync(process.execPath, ["--check", copy], {
        encoding: "utf-8",
      });
      if (parsed.status !== 0) {
        const detail = (parsed.stderr || parsed.stdout || "").trim();
        fail(`${artifact} does not parse as ESM: ${detail}`);
      }
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  // 3. Documented surface, asserted on the emitted text.
  for (const artifact of ARTIFACTS) {
    const source = readFileSync(path.join(RUNTIME_DIR, artifact), "utf-8");
    for (const name of EXPECTED_SURFACE[artifact]) {
      if (!new RegExp(`\\b${name}\\b`).test(source)) {
        fail(`${artifact} is missing the expected export "${name}"`);
      }
    }
  }
  const reactSource = readFileSync(path.join(RUNTIME_DIR, "react.js"), "utf-8");
  if (!/react@19\.\d+\.\d+/.test(reactSource)) {
    fail(
      "react.js RUNTIME_VERSION must carry a react@19.x.y pin " +
        `(looked for /react@19\\.\\d+\\.\\d+/)`,
    );
  }

  // 4. One-copy invariant, by the shared filename contract.
  if (!existsSync(ASSETS_DIR) || !statSync(ASSETS_DIR).isDirectory()) {
    fail(".output/public/assets is missing — the one-copy assertion needs a real build");
  }
  const reactCoreAssets = readdirSync(ASSETS_DIR).filter(
    (file) =>
      REACT_CORE_ASSET.test(file) &&
      !file.startsWith("react-dom") &&
      !file.startsWith("react-jsx"),
  );
  if (reactCoreAssets.length !== 1) {
    fail(
      "expected exactly one React core asset matching " +
        `^react-[A-Za-z0-9_-]{6,}\\.js$, found ${reactCoreAssets.length}` +
        (reactCoreAssets.length > 0
          ? `: ${reactCoreAssets.join(", ")}`
          : " — a second copy means a second reconciler (Invalid hook call)"),
    );
  }
  const reactCoreAsset = reactCoreAssets[0];

  const reactDirectImports = importsOf(path.join(RUNTIME_DIR, "react.js")).map(
    (specifier) => path.basename(specifier),
  );
  if (!reactDirectImports.includes(reactCoreAsset)) {
    fail(
      `plugin-runtime/react.js does not import the React core asset ` +
        `${reactCoreAsset} (imports: ${reactDirectImports.join(", ") || "none"})`,
    );
  }

  const reactCoreRelative = path.join("assets", reactCoreAsset);
  for (const artifact of ARTIFACTS) {
    const closure = importClosure(path.join("plugin-runtime", artifact));
    if (!closure.has(reactCoreRelative)) {
      fail(
        `${artifact} does not reach the single React core asset ` +
          `${reactCoreRelative} through its import closure`,
      );
    }
  }
}

main();
