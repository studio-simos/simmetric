// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck
// Phase 249 (LOCK-06 / D-11) — the lock posture inventory gate.
//
// Plan 02 made `posture` and `onUnavailable` REQUIRED arguments of
// `withExclusiveLock`, so tsc enumerates the call sites: a new site that
// stays silent does not compile. That is the first line of defence. This
// gate is the loud second line — it pins what each declared site actually
// DECLARED, so re-posturing a site or adding a marked site is a red build
// until the inventory pin below is updated deliberately.
//
// Modelled exactly on analyticsScopeGrepGate.test.ts (three parts, @ts-nocheck,
// fs/path, `gateRe.lastIndex = 0` before every `.test()`). The marker is a
// plain comment so the contract is readable from the call site itself:
//
//   // lock-posture: <posture>/<onUnavailable>
//   withExclusiveLock(...)
//
// The marker must sit within THREE non-blank lines above the call.
//
// Three parts:
//   Part A — inventory: the FULL scanned tree (file:line → posture/
//            onUnavailable) deep-equals the pinned EXPECTED array. Because
//            the comparison is the whole inventory, a NEW marked call site
//            fails until it is pinned, and a changed posture fails too.
//   Part B — scanner: every `withExclusiveLock(` in the production tree
//            carries a marker whose token is one of the four legal
//            posture × onUnavailable combinations (a typo fails).
//   Part C — self-test: synthetic sources prove both failure directions —
//            unmarked call flagged, marked call passes, a marker older than
//            the three-line window fails, an unknown token fails, and an
//            empty source does not throw.
//
// `withDistributedLock` is NOT in this inventory: docs/SCALING.md records
// that it has no production callers (only the smoke script and unit tests).

import fs from "fs";
import path from "path";
import { describe, it, expect } from "@jest/globals";

const SERVER_SRC = path.resolve(__dirname, "..");

/** A production `withExclusiveLock` invocation, optionally generic-typed. */
const CALL_RE = /\bwithExclusiveLock\s*(?:<[^>]*>)?\s*\(/g;

/** `// lock-posture: <posture>/<onUnavailable>` anywhere on the marker line. */
const MARKER_RE = /\/\/\s*lock-posture:\s*([^\s/]+)\/([^\s/]+)/;

/** The four legal combinations (D-03): the two axes are orthogonal. */
const LEGAL_COMBINATIONS = new Set([
  "fail-closed/fail",
  "fail-closed/run",
  "run-local/fail",
  "run-local/run",
]);

/** Every `.ts` file under `dir`, skipping the test tree. */
function walkSources(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (full.includes("__tests__")) continue;
      walkSources(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

/** Nearest `// lock-posture:` marker within 3 non-blank lines above `lineIdx`. */
function markerAbove(lines, lineIdx) {
  let seen = 0;
  for (let i = lineIdx - 1; i >= 0 && seen < 3; i--) {
    if (lines[i].trim() === "") continue;
    seen++;
    const match = MARKER_RE.exec(lines[i]);
    if (match) return { posture: match[1], onUnavailable: match[2] };
  }
  return null;
}

/**
 * Scan one source string. Returns the inventory entries it declares and the
 * violation strings it carries (unmarked call, or a marker token outside the
 * four legal combinations). The definition line (`function withExclusiveLock`)
 * is skipped so `distributedLock.ts` contributes no call site of its own.
 */
function scanSource(source, file = "<synthetic>") {
  const lines = source.split("\n");
  const inventory = [];
  const violations = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.includes("function withExclusiveLock")) continue;
    CALL_RE.lastIndex = 0;
    if (!CALL_RE.test(line)) continue;
    const marker = markerAbove(lines, i);
    if (!marker) {
      violations.push(`${file}:${i + 1} has no // lock-posture: marker`);
      continue;
    }
    if (!LEGAL_COMBINATIONS.has(`${marker.posture}/${marker.onUnavailable}`)) {
      violations.push(
        `${file}:${i + 1} declares ${marker.posture}/${marker.onUnavailable} — not a legal posture pair`,
      );
    }
    inventory.push({
      file,
      line: i + 1,
      posture: marker.posture,
      onUnavailable: marker.onUnavailable,
    });
  }
  return { inventory, violations };
}

/** Scan the whole production tree, sorted by file then line. */
function scanTree() {
  const inventory = [];
  const violations = [];
  for (const absolute of walkSources(SERVER_SRC)) {
    const rel = path.relative(SERVER_SRC, absolute).split(path.sep).join("/");
    const result = scanSource(fs.readFileSync(absolute, "utf8"), rel);
    inventory.push(...result.inventory);
    violations.push(...result.violations);
  }
  inventory.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  return { inventory, violations };
}

// ─── Part A: the pinned inventory (D-11) ──────────────────────────────────────

const EXPECTED = [
  { file: "services/connectors/messageRouter.ts", line: 135, posture: "run-local", onUnavailable: "run" },
  { file: "services/mcpRefreshCoordination.ts", line: 65, posture: "fail-closed", onUnavailable: "fail" },
  { file: "services/wikiLockService.ts", line: 119, posture: "fail-closed", onUnavailable: "fail" },
];

describe("lockPostureInventory — Part A: every production call site is pinned", () => {
  it("the live tree scans to EXACTLY the three pinned call sites (file, line, posture, onUnavailable)", () => {
    expect(scanTree().inventory).toEqual(EXPECTED);
  });

  it("exactly three production call sites exist (a fourth must be pinned deliberately)", () => {
    expect(scanTree().inventory).toHaveLength(3);
  });
});

// ─── Part B: the scanner over the live tree ───────────────────────────────────

describe("lockPostureInventory — Part B: every call site carries a legal marker", () => {
  it("the scanner reports zero violations across the production tree", () => {
    expect(scanTree().violations).toEqual([]);
  });

  it("every walked file that contains a call site contributes a marker (distance + token are enforced)", () => {
    const { inventory, violations } = scanTree();
    expect(violations).toEqual([]);
    for (const entry of inventory) {
      expect(LEGAL_COMBINATIONS.has(`${entry.posture}/${entry.onUnavailable}`)).toBe(true);
    }
  });
});

// ─── Part C: scanner self-test on synthetic sources ───────────────────────────

describe("lockPostureInventory — Part C: scanner self-test (synthetic sources)", () => {
  it("flags an UNMARKED call site", () => {
    const src = `
      await withExclusiveLock("wiki:repo:a", 10_000, fn, 5_000, {});
    `;
    const { inventory, violations } = scanSource(src);
    // An unmarked site is not part of the declared inventory — it is a
    // violation that turns the build red.
    expect(inventory).toHaveLength(0);
    expect(violations).toHaveLength(1);
  });

  it("passes a correctly MARKED call site (marker immediately above)", () => {
    const src = `
      // lock-posture: fail-closed/fail
      await withExclusiveLock("wiki:repo:a", 10_000, fn, 5_000, {});
    `;
    const { inventory, violations } = scanSource(src);
    expect(violations).toEqual([]);
    expect(inventory).toEqual([
      { file: "<synthetic>", line: 3, posture: "fail-closed", onUnavailable: "fail" },
    ]);
  });

  it("fails a marker OLDER than the three non-blank line window", () => {
    const src = `
      // lock-posture: fail-closed/fail

      // an unrelated comment line
      // another one
      // yet another filler comment

      await withExclusiveLock("wiki:repo:a", 10_000, fn, 5_000, {});
    `;
    expect(scanSource(src).violations).toHaveLength(1);
  });

  it("fails an UNKNOWN posture token", () => {
    const src = `
      // lock-posture: fail-open/run
      await withExclusiveLock("wiki:repo:a", 10_000, fn, 5_000, {});
    `;
    const { inventory, violations } = scanSource(src);
    expect(inventory).toHaveLength(1);
    expect(violations).toHaveLength(1);
  });

  it("matches a generic-typed call but ignores the definition line and comments", () => {
    const src = `
      export async function withExclusiveLock<T>(a, b, c, d, e) {}
      // the withExclusiveLock\` helper is documented in prose
      // lock-posture: run-local/run
      await withExclusiveLock<T>("connector:session:c:u", 1, fn, 1, {});
    `;
    const { inventory, violations } = scanSource(src);
    expect(violations).toEqual([]);
    expect(inventory).toEqual([
      { file: "<synthetic>", line: 5, posture: "run-local", onUnavailable: "run" },
    ]);
  });

  it("an empty or absent source produces zero matches and zero violations (no throw)", () => {
    expect(scanSource("")).toEqual({ inventory: [], violations: [] });
  });
});
