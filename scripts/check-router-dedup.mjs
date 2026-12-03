#!/usr/bin/env node
/**
 * Phase 238 (WS-04) — the anti-duplicate gate for @tanstack/react-router.
 *
 * Two resolved copies of the router in one client graph split the router
 * context: the hooks read a provider the other copy never mounted, and
 * hydration fails at the first navigation. A single call site happening to
 * work is not evidence — a second version must fail the gate loudly.
 *
 * The scan reads local manifests only: no network, no `pnpm` shell-out, no
 * lockfile parser. It compares the SET of resolved versions, so it is
 * order-independent: the same two versions supplied in either order produce
 * the same failing verdict.
 *
 * The gate fails closed. This repo declares and imports the router
 * (`packages/frontend/package.json` + `src/router.tsx`), so a scan that finds
 * zero manifests is a blind scanner, not a clean tree; and a manifest that
 * exists but cannot be read is a copy the gate cannot clear.
 *
 * Usage:
 *   node scripts/check-router-dedup.mjs             # scan the working tree
 *   node scripts/check-router-dedup.mjs --self-test # fixtures, scans temp trees
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

const PACKAGE_NAME = "@tanstack/react-router";
const PACKAGE_SEGMENTS = ["node_modules", "@tanstack", "react-router", "package.json"];

/** Pseudo-version for a manifest that exists but cannot be read. */
const UNREADABLE_VERSION = "unreadable";

/**
 * The verdict for a list of resolved versions.
 *
 * Zero copies is a `scan-found-nothing` violation: a tree that declares the
 * router but resolves no copy means the scanner looked in the wrong place.
 * An unreadable manifest is an `unreadable-manifest` violation rather than a
 * pseudo-version that can pass when it is the only entry. Exactly one real
 * version passes; two or more distinct versions fail.
 *
 * @public — consumed by the script --self-test (knip cannot trace it).
 */
export function evaluate(versions) {
  const resolved = [...new Set(versions)].sort();
  if (resolved.length === 0) {
    return { ok: false, versions: resolved, reason: "scan-found-nothing" };
  }
  if (resolved.includes(UNREADABLE_VERSION)) {
    return { ok: false, versions: resolved, reason: "unreadable-manifest" };
  }
  return {
    ok: resolved.length === 1,
    versions: resolved,
    reason: resolved.length === 1 ? null : "duplicate-versions",
  };
}

function readVersion(manifestPath) {
  if (!existsSync(manifestPath)) return undefined;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    return typeof manifest.version === "string" ? manifest.version : UNREADABLE_VERSION;
  } catch {
    // An unreadable copy is still a copy: clearing it would hide a real
    // duplicate behind a permissions/format error.
    return UNREADABLE_VERSION;
  }
}

/** Every manifest path that could hold a copy of the router, deduplicated. */
function candidateManifests(root) {
  const candidates = [join(root, ...PACKAGE_SEGMENTS)];

  const packagesDir = join(root, "packages");
  if (existsSync(packagesDir)) {
    for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        candidates.push(join(packagesDir, entry.name, ...PACKAGE_SEGMENTS));
      }
    }
  }

  const pnpmStore = join(root, "node_modules", ".pnpm");
  if (existsSync(pnpmStore)) {
    const prefix = "@tanstack+react-router@";
    for (const entry of readdirSync(pnpmStore, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith(prefix)) {
        candidates.push(join(pnpmStore, entry.name, ...PACKAGE_SEGMENTS));
      }
    }
  }

  return [...new Set(candidates)];
}

function scan(root) {
  const versions = [];
  const unreadable = [];
  for (const manifestPath of candidateManifests(root)) {
    const version = readVersion(manifestPath);
    if (version === undefined) continue;
    versions.push(version);
    if (version === UNREADABLE_VERSION) unreadable.push(manifestPath);
  }
  return { versions, unreadable };
}

const FIXTURES = [
  { name: "zero copies", input: [], ok: false, reason: "scan-found-nothing" },
  { name: "one copy", input: ["1.170.46"], ok: true, reason: null },
  { name: "adjacent drift", input: ["1.170.46", "1.170.41"], ok: false, reason: "duplicate-versions" },
  {
    name: "adjacent drift, reversed input",
    input: ["1.170.41", "1.170.46"],
    ok: false,
    reason: "duplicate-versions",
  },
  { name: "the same version twice", input: ["1.170.46", "1.170.46"], ok: true, reason: null },
  {
    name: "an unreadable manifest alone",
    input: [UNREADABLE_VERSION],
    ok: false,
    reason: "unreadable-manifest",
  },
];

function writeFixtureManifest(root, dirName, contents) {
  const manifestPath = join(root, "packages", dirName, ...PACKAGE_SEGMENTS);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, contents);
}

const SCAN_FIXTURES = [
  { name: "scan: zero manifests", ok: false, reason: "scan-found-nothing", setup: () => {} },
  {
    name: "scan: one manifest",
    ok: true,
    reason: null,
    setup: (root) => writeFixtureManifest(root, "frontend", JSON.stringify({ version: "1.170.46" })),
  },
  {
    name: "scan: two versions",
    ok: false,
    reason: "duplicate-versions",
    setup: (root) => {
      writeFixtureManifest(root, "frontend", JSON.stringify({ version: "1.170.46" }));
      writeFixtureManifest(root, "widget", JSON.stringify({ version: "1.170.41" }));
    },
  },
  {
    name: "scan: an unreadable manifest",
    ok: false,
    reason: "unreadable-manifest",
    setup: (root) => writeFixtureManifest(root, "frontend", "{not json"),
  },
  {
    name: "scan: a manifest without a version",
    ok: false,
    reason: "unreadable-manifest",
    setup: (root) => writeFixtureManifest(root, "frontend", JSON.stringify({ name: PACKAGE_NAME })),
  },
];

function report(name, matched, verdict, detail = "") {
  const verdictLabel = verdict.ok ? "ok" : `violation (${verdict.reason})`;
  console.log(
    `self-test: ${name}${detail} → ${matched ? "PASS" : "FAIL"} (verdict: ${verdictLabel}, ` +
      `resolved: ${verdict.versions.join(", ") || "none"})`,
  );
}

function selfTest() {
  let failed = false;

  // The pure verdict arms: zero / one / two versions and order independence.
  for (const fixture of FIXTURES) {
    const verdict = evaluate(fixture.input);
    const matched = verdict.ok === fixture.ok && verdict.reason === fixture.reason;
    if (!matched) failed = true;
    report(fixture.name, matched, verdict, ` [${fixture.input.join(", ") || "none"}]`);
  }

  // The scanner arms: a real temp tree exercises candidateManifests/readVersion,
  // which evaluate-only fixtures never touch.
  for (const fixture of SCAN_FIXTURES) {
    const root = mkdtempSync(join(tmpdir(), "router-dedup-"));
    try {
      fixture.setup(root);
      const { versions } = scan(root);
      const verdict = evaluate(versions);
      const matched = verdict.ok === fixture.ok && verdict.reason === fixture.reason;
      if (!matched) failed = true;
      report(fixture.name, matched, verdict, ` [${versions.join(", ") || "none"}]`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  console.log(failed ? "SELF_TEST_FAILED" : "SELF_TEST_OK");
  return failed ? 1 : 0;
}

function reportFailure(reason, versions, unreadable) {
  if (reason === "scan-found-nothing") {
    console.error(
      `FAIL: no local manifest of ${PACKAGE_NAME} was found. This repo declares and ` +
        `imports the router, so a zero-copy scan means the gate looked in the wrong ` +
        `place (missing node_modules, a different store layout, a moved .pnpm).`,
    );
    return;
  }
  if (reason === "unreadable-manifest") {
    console.error(
      `FAIL: a ${PACKAGE_NAME} manifest could not be read ` +
        `(${unreadable.join(", ") || "unknown path"}). An unreadable copy is still a copy.`,
    );
    return;
  }
  console.error(
    `FAIL: ${versions.length} distinct versions of ${PACKAGE_NAME} resolve ` +
      `(${versions.join(", ")}). Pin one version in the root ` +
      `pnpm-workspace.yaml overrides.`,
  );
}

function main(argv) {
  if (argv.includes("--self-test")) return selfTest();

  const root = resolve(import.meta.dirname, "..");
  const { versions, unreadable } = scan(root);
  const verdict = evaluate(versions);
  console.log(
    `resolved ${PACKAGE_NAME}: ${verdict.versions.join(", ") || "none"} ` +
      `(${versions.length} manifest${versions.length === 1 ? "" : "s"} found)`,
  );
  if (!verdict.ok) {
    reportFailure(verdict.reason, verdict.versions, unreadable);
    return 1;
  }
  console.log("DEDUP_OK");
  return 0;
}

process.exitCode = main(process.argv.slice(2));
