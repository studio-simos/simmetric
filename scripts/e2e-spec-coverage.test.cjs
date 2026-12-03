#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/e2e-spec-coverage.cjs (Phase 243, plan 243-10 Task 3).
 *
 * Four report shapes, each asserted against a synthetic `e2e/` directory under
 * `os.tmpdir()` (never under `.planning/`, which is gitignored):
 *
 *   (a) a fully-executed spec passes;
 *   (b) a fully-skipped spec with a written reason passes;
 *   (c) a fully-skipped spec with an empty reason fails, naming the spec;
 *   (d) a report missing a spec file present on disk fails, naming it.
 *
 * The gate is the detector; a broken detector must break this check.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { analyze, MIN_REASON_LENGTH } = require('./e2e-spec-coverage.cjs');

function makeReport(specs) {
  return {
    suites: specs.map((spec) => ({
      title: spec.file,
      file: spec.file,
      specs: [
        {
          title: spec.file,
          file: spec.file,
          tests: spec.tests,
        },
      ],
      suites: [],
    })),
  };
}

function executedTest(title) {
  return {
    title,
    annotations: [],
    results: [{ status: 'passed', duration: 1 }],
  };
}

function skippedTest(title, description) {
  return {
    title,
    annotations: [{ type: 'skip', description }],
    results: [{ status: 'skipped', duration: 0 }],
  };
}

function withFixtureE2e(files, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-coverage-'));
  const e2eDir = path.join(root, 'e2e');
  fs.mkdirSync(e2eDir, { recursive: true });
  for (const name of files) fs.writeFileSync(path.join(e2eDir, name), '// fixture\n');
  try {
    return fn(e2eDir);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// (a) fully executed
withFixtureE2e(['alpha.spec.ts'], (e2eDir) => {
  const report = makeReport([
    { file: 'e2e/alpha.spec.ts', tests: [executedTest('one'), executedTest('two')] },
  ]);
  const { failures, table, totals } = analyze(report, e2eDir);
  assert.deepStrictEqual(failures, []);
  assert.deepStrictEqual(table, [{ file: 'alpha.spec.ts', executed: 2, skipped: 0, total: 2 }]);
  assert.deepStrictEqual(totals, { executed: 2, skipped: 0, specs: 1 });
  console.log('PASS (a) a fully-executed spec passes');
});

// (b) fully skipped WITH written reasons
const written = 'This surface is not ported to the shipped TanStack Start DOM yet.';
assert(written.length >= MIN_REASON_LENGTH);
withFixtureE2e(['beta.spec.ts'], (e2eDir) => {
  const report = makeReport([
    { file: 'e2e/beta.spec.ts', tests: [skippedTest('one', written), skippedTest('two', written)] },
  ]);
  const { failures, totals } = analyze(report, e2eDir);
  assert.deepStrictEqual(failures, []);
  assert.strictEqual(totals.executed, 0);
  assert.strictEqual(totals.skipped, 2);
  console.log('PASS (b) a fully-skipped spec with written reasons passes');
});

// (c) fully skipped with an EMPTY reason
withFixtureE2e(['gamma.spec.ts'], (e2eDir) => {
  const report = makeReport([
    { file: 'e2e/gamma.spec.ts', tests: [skippedTest('one', ''), skippedTest('two', 'short')] },
  ]);
  const { failures } = analyze(report, e2eDir);
  assert.strictEqual(failures.length, 2);
  assert(failures.every((failure) => failure.startsWith('gamma.spec.ts:')));
  assert(failures.every((failure) => failure.includes('no written skip reason')));
  console.log('PASS (c) a fully-skipped spec with an empty/short reason fails by name');
});

// (d) report missing a spec present on disk
withFixtureE2e(['alpha.spec.ts', 'missing.spec.ts'], (e2eDir) => {
  const report = makeReport([{ file: 'e2e/alpha.spec.ts', tests: [executedTest('one')] }]);
  const { failures } = analyze(report, e2eDir);
  assert.strictEqual(failures.length, 1);
  assert(failures[0].includes('missing.spec.ts'));
  assert(failures[0].includes('missing from the Playwright report'));
  console.log('PASS (d) a spec present on disk but absent from the report fails by name');
});

// (e) an unexpected report entry (no file on disk) also fails
withFixtureE2e(['alpha.spec.ts'], (e2eDir) => {
  const report = makeReport([
    { file: 'e2e/alpha.spec.ts', tests: [executedTest('one')] },
    { file: 'e2e/extra.spec.ts', tests: [executedTest('one')] },
  ]);
  const { failures } = analyze(report, e2eDir);
  assert.strictEqual(failures.length, 1);
  assert(failures[0].includes('extra.spec.ts'));
  console.log('PASS (e) an unexpected report entry fails by name');
});

console.log('\ne2e spec coverage self-test: OK');
