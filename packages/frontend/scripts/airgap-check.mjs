#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * packages/frontend/scripts/airgap-check.mjs
 *
 * Gate: no remote resource may be loaded from `src/**` or `public/**`.
 *
 * A naive `https?://` grep is unusable on this tree: it matches test fixtures,
 * form placeholders and XML namespaces (`xmlns="http://www.w3.org/2000/svg"`).
 * The air-gap only breaks when something actually LOADS a resource, so the
 * scanner models the five constructs that do (`@import`, `url()`, `href`,
 * `src`, `srcSet`) and ignores everything else.
 *
 * Node-native on purpose (mirrors scripts/check-license-language.cjs): the CI
 * runner image may not ship `rg`, and the old `if rg …; then fail; fi` shape
 * reads exit 127 as "no match" — a gate that disappears with the tool. This
 * file is the ONE implementation; the vitest suite imports it and CI runs it.
 *
 * Usage:
 *   node packages/frontend/scripts/airgap-check.mjs             # scan src/ + public/
 *   node packages/frontend/scripts/airgap-check.mjs --self-test # in-memory fixtures
 *
 * Exit 0 = clean · Exit 1 = a remote resource was found (or the self-test failed).
 */

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** Package-relative roots the gate protects. */
const SCAN_ROOTS = ["src", "public"];

/** Extensions that can carry a resource reference. */
const TEXT_EXTENSIONS = new Set([
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "css",
  "html",
  "json",
  "svg",
  "txt",
  "webmanifest",
]);

/** Test trees are fixtures, not shipped resources. */
const TEST_DIR_PREFIX = "src/test/";

/**
 * The five constructs that load a resource, each anchored on `http(s)://`.
 *
 * Every attribute arm is case-insensitive and tolerates the JSX brace form and
 * a template-literal quote: `src="https://…"`, `src={"https://…"}`,
 * `src={`https://…`}`, `srcSet=`/`srcset=` and `URL(` all have to be caught.
 * A gate that only sees the bare-attribute spelling is a gate an asset can walk
 * past (code review WR-01).
 */
/**
 * Loopback hosts never leave the machine, so a resource loaded from them does
 * not break the air gap. The negative lookahead sits directly after the scheme
 * and rejects ONLY localhost/127.0.0.1/[::1]; every other host still matches,
 * and a line carrying a loopback URL before a remote one is still caught
 * because the engine advances past the rejected attempt.
 */
const LOOPBACK_HOST = String.raw`(?!(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/"'` + "`" + String.raw`]|$))`;

const PATTERNS = [
  ["css-import", new RegExp(String.raw`@import\s+(?:url\()?\s*["'\`]?\s*https?:\/\/${LOOPBACK_HOST}`, "gi")],
  ["css-url", new RegExp(String.raw`url\(\s*["'\`]?\s*https?:\/\/${LOOPBACK_HOST}`, "gi")],
  ["attr-href", new RegExp(String.raw`\bhref\s*[:=]\s*\{?\s*["'\`]?https?:\/\/${LOOPBACK_HOST}`, "gi")],
  ["attr-src", new RegExp(String.raw`\bsrc\s*[:=]\s*\{?\s*["'\`]?https?:\/\/${LOOPBACK_HOST}`, "gi")],
  ["attr-srcset", new RegExp(String.raw`\bsrcset\s*[:=]\s*\{?\s*["'\`]?https?:\/\/${LOOPBACK_HOST}`, "gi")],
];

const MAX_REPORTED = 60;

function extensionOf(relPath) {
  const base = relPath.split("/").pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot + 1).toLowerCase();
}

/** A test tree or test file never ships. */
function isTestPath(relPath) {
  if (relPath.startsWith(TEST_DIR_PREFIX)) return true;
  const base = relPath.split("/").pop() ?? "";
  return /\.(test|spec)\.[^/]+$/.test(base);
}

function walk(dir, files = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return files; // absent root (e.g. no public/ yet) scans as empty
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

/**
 * Pure helper (exported for the self-test and the vitest suite): matches the
 * five loading constructs in one file's content.
 *
 * @param {string} relPath package-relative path recorded on each hit
 * @param {string} content file contents
 * @returns {Array<{file: string, line: number, pattern: string, text: string}>}
 */
export function findRemoteResources(relPath, content) {
  const hits = [];
  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const [pattern, regex] of PATTERNS) {
      regex.lastIndex = 0;
      if (regex.test(line)) {
        hits.push({ file: relPath, line: i + 1, pattern, text: line.trim().slice(0, 200) });
        break; // first loading construct on a line is enough
      }
    }
  }
  return hits;
}

/**
 * Scan `src/` and `public/` under `packageRoot`.
 *
 * @param {string} packageRoot absolute path to packages/frontend
 * @returns {{hits: Array<{file: string, line: number, pattern: string, text: string}>, scanned: number}}
 */
export function scan(packageRoot) {
  const hits = [];
  let scanned = 0;

  for (const rootName of SCAN_ROOTS) {
    for (const abs of walk(join(packageRoot, rootName))) {
      const relPath = relative(packageRoot, abs).split(sep).join("/");
      if (isTestPath(relPath)) continue;
      if (!TEXT_EXTENSIONS.has(extensionOf(relPath))) continue;

      let content;
      try {
        content = readFileSync(abs, "utf8");
      } catch {
        continue;
      }
      if (content.includes("\u0000")) continue; // binary

      scanned++;
      hits.push(...findRemoteResources(relPath, content));
    }
  }

  return { hits, scanned };
}

const HIT_FIXTURES = [
  ["css-import", '@import "https://fonts.example/x.css";', "css-import"],
  ["css-url", ".a { background: url(https://cdn.example/x.png); }", "css-url"],
  ["css-url-template", ".a { background: url(`https://cdn.example/x.png`); }", "css-url"],
  ["attr-href", '<link href="https://fonts.example/x.css" />', "attr-href"],
  ["attr-src", '<img src="https://cdn.example/x.png" />', "attr-src"],
  ["attr-src-jsx-string", '<img src={"https://cdn.example/x.png"} />', "attr-src"],
  ["attr-src-jsx-template", '<img src={`https://cdn.example/x.png`} />', "attr-src"],
  ["attr-srcset", '<img srcSet="https://cdn.example/x.png 2x" />', "attr-srcset"],
  ["attr-srcset-lowercase", '<img srcset="https://cdn.example/x.png 2x" />', "attr-srcset"],
];

const CLEAN_FIXTURES = [
  ["XML namespace", '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
  ["relative url()", ".a { background: url(/assets/x.png); }"],
  ["relative href", '<a href="/settings">x</a>'],
  ["hashed same-origin asset", 'src="/assets/geist-latin-wght-normal-abc123.woff2"'],
  ["loopback widget loader", 'loader.src = "http://localhost:3211/widget/x.js";'],
  ["loopback IPv4 API", 'const u = "http://127.0.0.1:3000/api";'],
  ["loopback IPv6 API", 'const u = "http://[::1]:3000/api";'],
];

function selfTest() {
  let failed = false;
  const check = (name, matched) => {
    if (!matched) failed = true;
    console.log(`self-test: ${name} → ${matched ? "PASS" : "FAIL"}`);
  };

  for (const [name, content, expectedPattern] of HIT_FIXTURES) {
    const hits = findRemoteResources(`src/${name}.ts`, content);
    check(
      `${name} is caught`,
      hits.length === 1 && hits[0].pattern === expectedPattern,
    );
  }

  for (const [name, content] of CLEAN_FIXTURES) {
    check(`${name} is ignored`, findRemoteResources(`src/${name}.ts`, content).length === 0);
  }

  // scan() itself — the exclusion rules live there, not in the pure helper.
  const root = mkdtempSync(join(tmpdir(), "airgap-check-"));
  try {
    mkdirSync(join(root, "src", "components"), { recursive: true });
    mkdirSync(join(root, "src", "test"), { recursive: true });
    writeFileSync(join(root, "src", "components", "clean.tsx"), "export const a = 1;\n");
    writeFileSync(
      join(root, "src", "components", "clean.test.tsx"),
      '<img src="https://cdn.example/x.png" />\n',
    );
    writeFileSync(
      join(root, "src", "test", "helper.ts"),
      '<img src="https://cdn.example/y.png" />\n',
    );
    const { hits, scanned } = scan(root);
    check("scan ignores src/test/** and *.test.*", hits.length === 0 && scanned === 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  console.log(failed ? "SELF_TEST_FAILED" : "SELF_TEST_OK");
  return failed ? 1 : 0;
}

function main(argv) {
  if (argv.includes("--self-test")) return selfTest();

  const packageRoot = join(import.meta.dirname, "..");
  const { hits, scanned } = scan(packageRoot);

  if (hits.length) {
    console.error(`✗ ${hits.length} remote resource reference(s) in src/ or public/:`);
    for (const hit of hits.slice(0, MAX_REPORTED)) {
      console.error(`  ${hit.file}:${hit.line}: ${hit.pattern}`);
    }
    if (hits.length > MAX_REPORTED) {
      console.error(`  … and ${hits.length - MAX_REPORTED} more`);
    }
    return 1;
  }

  console.log(
    `✓ air-gap check: ${scanned} files scanned, zero remote resources in src/ or public/`,
  );
  return 0;
}

/**
 * Run the CLI only when this file IS the entry point. Importing it — which the
 * vitest gate does — must not scan the tree, print, or set `process.exitCode`
 * (code review WR-02).
 */
function isEntryPoint() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  process.exitCode = main(process.argv.slice(2));
}
