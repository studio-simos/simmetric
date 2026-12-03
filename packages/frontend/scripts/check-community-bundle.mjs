#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * check-community-bundle.mjs — post-build absence gate for the community
 * bundle (Phase 241 PLG-06).
 *
 * Deleting the sources is necessary but not sufficient evidence that the
 * community build cannot ship a moved surface: the BUILT output is the
 * artifact that matters. Appended to the frontend `build` script AFTER `vite
 * build` (and after `check-plugin-runtime.mjs`), it inspects the artifact the
 * real config just produced — it never rebuilds.
 *
 * Assertions, in order:
 *   1. anti-vacuity: `.output/public/assets` exists and holds at least one
 *      `.js` file, so an unbuilt tree cannot pass by scanning nothing;
 *   2. no file under `.output/public` is named after a moved surface
 *      (`sso-settings-panel`, `connectors-panel`, `event-log-page`,
 *      `branding-panel`, `saas-pricing-panel`), with or without a `.js`
 *      extension and with or without a Rolldown hash suffix;
 *   3. no `.js` file under `.output/public/assets` carries the plugin asset
 *      prefix `/api/plugin-assets/` — the community app never imports a
 *      plugin chunk;
 *   4. `.output/public/plugin-runtime/` carries exactly the four facades and
 *      each facade's import closure reaches the single shared React chunk,
 *      identified by the same filename contract `check-plugin-runtime.mjs`
 *      uses (`^react-[A-Za-z0-9_-]{6,}\.js$`, excluding `react-dom*` /
 *      `react-jsx*`). The React-core asset is identified by filename, never
 *      by grepping each facade for a literal `assets/react-` string, because
 *      `jsx-runtime.js` reaches React through its own emitted chunk.
 *
 * Every failure prints a named message and exits non-zero; success prints one
 * line with the scanned file count.
 *
 * Usage: node packages/frontend/scripts/check-community-bundle.mjs
 * Exit 0 = the community output contains no moved surface · Exit 1 = it does.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const PUBLIC_DIR = path.join(PACKAGE_ROOT, ".output", "public");
const ASSETS_DIR = path.join(PUBLIC_DIR, "assets");
const RUNTIME_DIR = path.join(PUBLIC_DIR, "plugin-runtime");

/** Chunk names that only the plugin build may emit. */
const MOVED_SURFACES = [
  "sso-settings-panel",
  "connectors-panel",
  "event-log-page",
  "branding-panel",
  "saas-pricing-panel",
];

/** The four same-origin ESM facades emitted by plan 01. */
const FACADES = [
  "react.js",
  "jsx-runtime.js",
  "react-dom.js",
  "react-dom-client.js",
];

/** Shared with `check-plugin-runtime.mjs` (plan 01). */
const REACT_CORE_ASSET = /^react-[A-Za-z0-9_-]{6,}\.js$/;

/** Client-side prefix every plugin asset URL starts with. */
const PLUGIN_ASSET_PREFIX = "/api/plugin-assets/";

const FROM_IMPORT = /\bfrom\s*["']([^"']+)["']/g;
const BARE_IMPORT = /\bimport\s*["']([^"']+)["']/g;

function fail(message) {
  console.error(`check-community-bundle: ${message}`);
  process.exit(1);
}

function isFile(absolutePath) {
  return existsSync(absolutePath) && statSync(absolutePath).isFile();
}

/** Every file under `dir` (recursive), as absolute paths. */
function walkFiles(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

/** The moved-surface name a basename collides with, or `null`. */
function movedSurfaceHit(basename) {
  const stem = basename.endsWith(".js") ? basename.slice(0, -3) : basename;
  const hit = MOVED_SURFACES.find(
    (name) => stem === name || stem.startsWith(`${name}-`),
  );
  return hit ?? null;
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
 * through relative static imports. Bare specifiers are external and
 * irrelevant here: every facade shares the hashed chunks of the same client
 * build.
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
  // 1. Anti-vacuity: an unbuilt tree must not pass by scanning nothing.
  if (!existsSync(ASSETS_DIR) || !statSync(ASSETS_DIR).isDirectory()) {
    fail(
      ".output/public/assets is missing — run `vite build` before this check " +
        "(it is appended to the build script)",
    );
  }
  // Recursive on purpose: a chunk emitted into an `assets/` subdirectory must
  // still count (anti-vacuity) and be scanned for the plugin asset prefix.
  const assetJsFiles = walkFiles(ASSETS_DIR).filter((file) => file.endsWith(".js"));
  if (assetJsFiles.length === 0) {
    fail(
      ".output/public/assets holds no .js file — an empty scan cannot prove " +
        "the moved surfaces are absent (unbuilt tree?)",
    );
  }

  // 2. No moved-surface chunk in the community output.
  const publicFiles = walkFiles(PUBLIC_DIR);
  const movedHits = publicFiles.filter(
    (file) => movedSurfaceHit(path.basename(file)) !== null,
  );
  if (movedHits.length > 0) {
    fail(
      "moved surface present in the community bundle: " +
        movedHits
          .map((file) => path.relative(PUBLIC_DIR, file))
          .join(", "),
    );
  }

  // 3. No community asset imports the plugin asset route.
  const importHits = assetJsFiles.filter((file) =>
    readFileSync(file, "utf-8").includes(PLUGIN_ASSET_PREFIX),
  );
  if (importHits.length > 0) {
    fail(
      `community asset references ${PLUGIN_ASSET_PREFIX}: ` +
        importHits.map((file) => path.relative(PUBLIC_DIR, file)).join(", "),
    );
  }

  // 4. Exactly four facades; each closure reaches the single React chunk.
  if (!existsSync(RUNTIME_DIR) || !statSync(RUNTIME_DIR).isDirectory()) {
    fail(".output/public/plugin-runtime is missing — the four facades were not emitted");
  }
  const runtimeEntries = readdirSync(RUNTIME_DIR).sort();
  const expectedEntries = [...FACADES].sort();
  if (
    runtimeEntries.length !== expectedEntries.length ||
    runtimeEntries.some((entry, index) => entry !== expectedEntries[index])
  ) {
    fail(
      ".output/public/plugin-runtime must hold exactly the four facades " +
        `(${expectedEntries.join(", ")}), found ` +
        `(${runtimeEntries.join(", ") || "none"})`,
    );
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
  const reactCoreRelative = path.join("assets", reactCoreAssets[0]);

  for (const facade of FACADES) {
    const closure = importClosure(path.join("plugin-runtime", facade));
    if (!closure.has(reactCoreRelative)) {
      fail(
        `${facade} does not reach the single React core asset ` +
          `${reactCoreRelative} through its import closure`,
      );
    }
  }

  console.log(
    `check-community-bundle: OK — ${publicFiles.length} files scanned, ` +
      "no moved surface, " +
      `${FACADES.length} facades reach ${reactCoreRelative}`,
  );
}

main();
