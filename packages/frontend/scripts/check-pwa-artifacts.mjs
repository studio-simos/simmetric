#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * check-pwa-artifacts.mjs — post-build gate for the installable PWA shell
 * (Phase 262, PWA-01/PWA-02, T-262-13).
 *
 * The phase's claims are build-time facts: the shell worker is emitted by a
 * local Vite plugin, the offline page and the manifest are generated, and the
 * Phase 242 tombstone source must stay gone. A green `vite build` does not prove
 * any of that reached Nitro's client output, so this gate inspects the artifact
 * the real config just produced. Appended to the frontend `build` script AFTER
 * `vite build`, `check-plugin-runtime.mjs` and `check-community-bundle.mjs`, it
 * never rebuilds and never reads `vite.config.ts` (T-262-13: the artifact, not
 * the configuration, is the evidence).
 *
 * Assertions, in order:
 *   1. anti-vacuity: `.output/public` exists and holds at least one file, so an
 *      unbuilt or empty tree cannot pass by scanning nothing;
 *   2. `sw.js` exists, is non-empty, carries the fetch handler, the versioned
 *      cache prefix and the ten denylist prefixes, and contains no `cache.put`,
 *      `importScripts`, `node:` or remote URL;
 *   3. its `const PRECACHE = [...]` list parses, every entry is a relative
 *      string, every entry exists under `.output/public`, and no entry names
 *      `plugin-runtime/` (the facades are never part of the shell);
 *   4. `offline.html` exists, is non-empty, renders at least eight
 *      `data-offline-locale` blocks and loads no remote resource;
 *   5. `manifest.webmanifest` parses, has exactly two icons and a 512 icon whose
 *      `purpose` includes `maskable`;
 *   6. `packages/frontend/public/sw.js` no longer exists (the tombstone source
 *      must not collide with the emitted worker).
 *
 * Every failure prints one named line and exits 1; success prints exactly
 * `PWA_ARTIFACTS_OK`.
 *
 * Usage: node packages/frontend/scripts/check-pwa-artifacts.mjs
 * Exit 0 = the built PWA shell is complete and safe · Exit 1 = it is not.
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const PACKAGE_ROOT = join(import.meta.dirname, "..");
const PUBLIC_DIR = join(PACKAGE_ROOT, ".output", "public");
const WORKER_FILE = join(PUBLIC_DIR, "sw.js");
const OFFLINE_FILE = join(PUBLIC_DIR, "offline.html");
const MANIFEST_FILE = join(PUBLIC_DIR, "manifest.webmanifest");
const TOMBSTONE_SOURCE = join(PACKAGE_ROOT, "public", "sw.js");

/** Mirrors `DENY_PREFIXES` in `vite/shell-worker.ts`; the worker must carry all ten. */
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
];

/** The cache name prefix the shell worker appends its build hash to. */
const CACHE_PREFIX = "simmetric-shell-";

/** The generated worker's precache list, on its own single line. */
const PRECACHE_LINE = /const PRECACHE = (\[[^\n]*\]);/;

/** A remote resource URL: the worker and the offline page must load none. */
const REMOTE_URL = /https?:\/\//;

function fail(message) {
  console.error(`check-pwa-artifacts: ${message}`);
  process.exit(1);
}

function isNonEmptyFile(absolutePath) {
  return existsSync(absolutePath) && statSync(absolutePath).isFile() && statSync(absolutePath).size > 0;
}

/** Every file under `dir` (recursive), as absolute paths. */
function walkFiles(dir, files = []) {
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function main() {
  // 1. Anti-vacuity: an unbuilt or empty tree must not pass by scanning nothing.
  if (!existsSync(PUBLIC_DIR) || !statSync(PUBLIC_DIR).isDirectory()) {
    fail(
      ".output/public is missing — run `vite build` before this check " +
        "(it is appended to the build script)",
    );
  }
  const publicFiles = walkFiles(PUBLIC_DIR);
  if (publicFiles.length === 0) {
    fail(
      ".output/public holds no file — an empty tree cannot prove the PWA shell " +
        "was emitted (unbuilt tree?)",
    );
  }

  // 2. The shell worker exists and carries the expected contract.
  if (!isNonEmptyFile(WORKER_FILE)) {
    fail(".output/public/sw.js is missing or empty — the shell worker was not emitted");
  }
  const workerSource = readFileSync(WORKER_FILE, "utf8");
  if (!workerSource.includes('addEventListener("fetch"')) {
    fail(".output/public/sw.js carries no fetch handler");
  }
  if (!workerSource.includes(CACHE_PREFIX)) {
    fail(`.output/public/sw.js carries no ${CACHE_PREFIX} cache prefix`);
  }
  const missingPrefixes = DENY_PREFIXES.filter((prefix) => !workerSource.includes(prefix));
  if (missingPrefixes.length > 0) {
    fail(`.output/public/sw.js is missing denylist prefixes: ${missingPrefixes.join(", ")}`);
  }
  if (workerSource.includes("cache.put")) {
    fail(".output/public/sw.js calls cache.put — the worker must never write a response to Cache Storage");
  }
  if (workerSource.includes("importScripts")) {
    fail(".output/public/sw.js calls importScripts — the shell worker loads no external script");
  }
  if (workerSource.includes("node:")) {
    fail(".output/public/sw.js references a node: module — a browser worker cannot load one");
  }
  if (REMOTE_URL.test(workerSource)) {
    fail(".output/public/sw.js carries a remote URL — the worker must stay same-origin");
  }

  // 3. The precache list parses, is relative, exists and never names a facade.
  const precacheMatch = PRECACHE_LINE.exec(workerSource);
  if (!precacheMatch) {
    fail(".output/public/sw.js carries no `const PRECACHE = [...]` line");
  }
  let precache;
  try {
    precache = JSON.parse(precacheMatch[1]);
  } catch {
    fail(".output/public/sw.js has a malformed PRECACHE list (not JSON)");
  }
  if (!Array.isArray(precache) || precache.length === 0) {
    fail(".output/public/sw.js has an empty PRECACHE list");
  }
  for (const entry of precache) {
    if (typeof entry !== "string" || entry.length === 0) {
      fail(`.output/public/sw.js precache entry is not a non-empty string: ${JSON.stringify(entry)}`);
    }
    if (entry.startsWith("/")) {
      fail(`.output/public/sw.js precache entry is absolute: ${entry}`);
    }
    if (entry.includes("http")) {
      fail(`.output/public/sw.js precache entry is a URL: ${entry}`);
    }
    if (entry.includes("plugin-runtime/")) {
      fail(`.output/public/sw.js precache entry names a plugin facade: ${entry}`);
    }
    if (!isNonEmptyFile(join(PUBLIC_DIR, entry))) {
      fail(`.output/public/sw.js precache entry is missing from the artifact: ${entry}`);
    }
  }

  // 3b. The precache must carry every shell member the contract names — a
  // build that silently drops one (e.g. offline.html) would degrade the
  // offline navigation to a plain 503 while still passing (WR-04).
  const REQUIRED_PRECACHE = [
    "offline.html",
    "manifest.webmanifest",
    "pwa-192x192.png",
    "pwa-512x512.png",
  ];
  for (const required of REQUIRED_PRECACHE) {
    if (!precache.includes(required)) {
      fail(`.output/public/sw.js precache is missing the required shell member: ${required}`);
    }
  }

  // 4. The offline page exists, is localized and loads nothing remote.
  if (!isNonEmptyFile(OFFLINE_FILE)) {
    fail(".output/public/offline.html is missing or empty — the offline page was not emitted");
  }
  const offlineSource = readFileSync(OFFLINE_FILE, "utf8");
  // Count actual block attributes only: the inline picker script also names
  // the attribute (twice), which inflated a bare substring count (WR-03).
  const localeBlocks = offlineSource.match(/data-offline-locale="/g) ?? [];
  if (localeBlocks.length !== 8) {
    fail(
      `.output/public/offline.html carries ${localeBlocks.length} localized blocks (exactly 8 expected)`,
    );
  }
  if (REMOTE_URL.test(offlineSource)) {
    fail(".output/public/offline.html loads a remote resource — the offline page must be self-contained");
  }

  // 5. The manifest parses and carries the installability shape.
  if (!isNonEmptyFile(MANIFEST_FILE)) {
    fail(".output/public/manifest.webmanifest is missing or empty — the manifest was not emitted");
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(MANIFEST_FILE, "utf8"));
  } catch {
    fail(".output/public/manifest.webmanifest is not valid JSON");
  }
  if (!Array.isArray(manifest.icons) || manifest.icons.length !== 2) {
    fail(
      `.output/public/manifest.webmanifest must declare exactly two icons, found ${Array.isArray(manifest.icons) ? manifest.icons.length : "none"}`,
    );
  }
  const maskable512 = manifest.icons.some(
    (icon) =>
      icon?.sizes === "512x512" &&
      typeof icon.purpose === "string" &&
      icon.purpose.includes("maskable"),
  );
  if (!maskable512) {
    fail(".output/public/manifest.webmanifest has no 512 icon with a maskable purpose");
  }

  // 6. The Phase 242 tombstone source must not come back.
  if (existsSync(TOMBSTONE_SOURCE)) {
    fail(
      "packages/frontend/public/sw.js exists — the tombstone source collides with the emitted worker",
    );
  }

  console.log("PWA_ARTIFACTS_OK");
}

main();
