#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/e2e-spec-coverage.cjs
 *
 * INVARIANT (Phase 243, E2E-05 + E2E-06): a green Playwright run must be able
 * to say HOW MANY tests actually executed. Two silent-pass shapes are refused:
 *
 *   1. a spec file present on disk but absent from the report (deleted from the
 *      run while the file still exists), or a report entry with no file;
 *   2. a spec that executed ZERO tests — allowed only when every skipped test
 *      carries a written reason of at least 20 characters. "Skipped" without a
 *      reason is a pass-by-absence, not evidence.
 *
 * Reads the JSON report `playwright.config.ts` writes to
 * `test-results/e2e-report.json` (list output stays on stdout for humans).
 *
 * Zero dependencies. Runs in CI without install.
 *
 * Usage: node scripts/e2e-spec-coverage.cjs [report-path]
 * Exit 0 = the spec set is exact and every full skip is explained · Exit 1.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_REPORT = path.join(REPO_ROOT, 'test-results', 'e2e-report.json');
const DEFAULT_E2E_DIR = path.join(REPO_ROOT, 'e2e');

const MIN_REASON_LENGTH = 20;

/** Every spec object in the report, across nested describe suites. */
function collectSpecs(report) {
  const specs = [];
  const walk = (suites) => {
    for (const suite of suites || []) {
      for (const spec of suite.specs || []) specs.push(spec);
      walk(suite.suites);
    }
  };
  walk(report.suites);
  return specs;
}

function reportBasenames(report) {
  const names = new Set();
  for (const spec of collectSpecs(report)) {
    if (typeof spec.file === 'string' && spec.file.length > 0) {
      names.add(path.basename(spec.file));
    }
  }
  return names;
}

function diskSpecBasenames(e2eDir) {
  if (!fs.existsSync(e2eDir)) return new Set();
  return new Set(fs.readdirSync(e2eDir).filter((name) => name.endsWith('.spec.ts')));
}

function testsOf(spec) {
  return Array.isArray(spec.tests) ? spec.tests : [];
}

function isSkippedTest(test) {
  const results = Array.isArray(test.results) ? test.results : [];
  return results.length > 0 && results.every((result) => result.status === 'skipped');
}

/** The written skip reason, or '' when the test was skipped without one. */
function skipReason(test) {
  const annotations = Array.isArray(test.annotations) ? test.annotations : [];
  const skip = annotations.find((annotation) => annotation.type === 'skip');
  return skip && typeof skip.description === 'string' ? skip.description.trim() : '';
}

/**
 * Analyze a parsed Playwright JSON report against an `e2e/` directory.
 * Returns `{ failures, table, totals }`; empty `failures` is green.
 */
function analyze(report, e2eDir = DEFAULT_E2E_DIR) {
  const failures = [];
  const table = [];
  const totals = { executed: 0, skipped: 0, specs: 0 };

  const seen = reportBasenames(report);
  const onDisk = diskSpecBasenames(e2eDir);

  for (const name of [...onDisk].sort()) {
    if (!seen.has(name)) failures.push(`${name}: present on disk but missing from the Playwright report`);
  }
  for (const name of [...seen].sort()) {
    if (!onDisk.has(name)) failures.push(`${name}: reported by Playwright but absent from ${path.basename(e2eDir)}/`);
  }

  const specs = collectSpecs(report);
  // The JSON reporter emits one suite/spec entry per test; the contractual
  // unit is the spec FILE, so aggregate every entry sharing a basename.
  const byFile = new Map();
  for (const spec of specs) {
    const file = path.basename(String(spec.file || spec.title || '<unknown>'));
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file).push(...testsOf(spec));
  }

  for (const file of [...byFile.keys()].sort()) {
    const tests = byFile.get(file);
    let executed = 0;
    let skipped = 0;

    for (const test of tests) {
      if (isSkippedTest(test)) skipped += 1;
      else executed += 1;
    }

    totals.executed += executed;
    totals.skipped += skipped;
    totals.specs += 1;
    table.push({ file, executed, skipped, total: tests.length });

    if (tests.length === 0) {
      failures.push(`${file}: the report contains no tests for this spec`);
      continue;
    }

    if (executed === 0) {
      for (const test of tests) {
        const reason = skipReason(test);
        if (reason.length < MIN_REASON_LENGTH) {
          const title = test.title ? ` "${test.title}"` : '';
          failures.push(
            `${file}: zero executed tests and test${title} has no written skip reason ` +
              `(need >= ${MIN_REASON_LENGTH} chars, got ${reason.length}) — use test.skip(true, notPortedReason(...))`
          );
        }
      }
    }
  }

  return { failures, table, totals };
}

function formatTable(table) {
  const header = ['spec', 'executed', 'skipped', 'total'];
  const rows = table.map((row) => [row.file, String(row.executed), String(row.skipped), String(row.total)]);
  const widths = header.map((cell, index) =>
    Math.max(cell.length, ...rows.map((row) => row[index].length))
  );
  const line = (cells) => cells.map((cell, index) => cell.padEnd(widths[index])).join('  ');
  return [line(header), line(widths.map((width) => '-'.repeat(width))), ...rows.map(line)];
}

function main(reportPath = process.argv[2] || process.env.E2E_REPORT_PATH || DEFAULT_REPORT) {
  if (!fs.existsSync(reportPath)) {
    console.error(`✗ e2e spec coverage gate — report is missing: ${reportPath}`);
    console.error('  Run `pnpm test:e2e` first; playwright.config.ts writes this JSON report.');
    return 1;
  }

  let report;
  try {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  } catch (error) {
    console.error(`✗ e2e spec coverage gate — report is not valid JSON: ${error.message}`);
    return 1;
  }

  const { failures, table, totals } = analyze(report, DEFAULT_E2E_DIR);

  console.log(formatTable(table).join('\n'));
  console.log(
    `\n${totals.specs} spec(s): ${totals.executed} executed test(s), ${totals.skipped} skipped test(s)`
  );

  if (failures.length) {
    console.error(`\n✗ e2e spec coverage gate — ${failures.length} violation(s):`);
    for (const failure of failures) console.error(`  ${failure}`);
    return 1;
  }

  console.log('e2e spec coverage gate: OK');
  return 0;
}

if (require.main === module) process.exit(main());

// Only the seams the self-test consumes are exported: `main` is the CLI entry
// (`require.main === module`), and `collectSpecs` / `formatTable` are internal
// helpers of `analyze` — exporting them would arm knip's dead-code gate on
// names nothing imports.
module.exports = { analyze, MIN_REASON_LENGTH };
