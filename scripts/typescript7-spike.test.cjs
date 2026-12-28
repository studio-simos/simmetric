#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for the TECH-01 ts-jest removal (Phase 287, D-01 / D-07).
 *
 * ts-jest was a dead rollback transformer — every Jest config already ran on
 * @swc/jest. This file pins its absence across every surface the removal
 * touched, so a regression that reintroduces the dependency, a config
 * reference or a stale comment turns the suite red instead of slipping back in.
 *
 * Run by `scripts/run-script-selftests.cjs` (glob `scripts/*.test.cjs`).
 *
 * Usage: node scripts/typescript7-spike.test.cjs
 * Exit 0 = every surface is clean · Exit 1 = at least one reference returned.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

const REMOVED = /ts-jest/;
let passed = 0;

function assertGroupAbsent(label, files) {
  for (const rel of files) {
    assert.ok(
      !REMOVED.test(read(rel)),
      `${rel} still references the removed ts-jest transformer`,
    );
  }
  passed += 1;
  console.log(`PASS (${label}) no ts-jest reference in ${files.length} file(s)`);
}

// (a) root manifest and the five package manifests.
assertGroupAbsent('manifests', [
  'package.json',
  'packages/shared/package.json',
  'packages/server/package.json',
  'packages/collector/package.json',
  'packages/widget/package.json',
  'packages/frontend/package.json',
]);

// (b) tooling configuration surfaces (dead-code, upgrade cadence, CI).
assertGroupAbsent('tooling configs', [
  'knip.json',
  'renovate.json',
  '.github/workflows/ci.yml',
]);

// (c) all seven Jest configs (four project configs plus three integration arms).
assertGroupAbsent('jest configs', [
  'packages/shared/jest.config.js',
  'packages/server/jest.config.js',
  'packages/server/jest.config.integration.js',
  'packages/server/jest.config.integration-nodb.js',
  'packages/collector/jest.config.js',
  'packages/collector/jest.config.integration.cjs',
  'packages/widget/jest.config.js',
]);

// (d) the regenerated lockfile.
assertGroupAbsent('lockfile', ['pnpm-lock.yaml']);

// (e) documentation references cleaned in Phase 287.
assertGroupAbsent('docs', [
  'docs/TESTING.md',
  'docs/DEVELOPMENT.md',
  'packages/server/README.md',
]);

// (f) the six source comments reworded in Phase 287-03.
assertGroupAbsent('source comments', [
  'packages/server/src/__mocks__/puppeteer.ts',
  'packages/server/src/__mocks__/jsdom.ts',
  'packages/server/src/__mocks__/pdfjs-dist.ts',
  'packages/server/src/__tests__/check-build-freshness.test.ts',
  'packages/widget/src/__tests__/useWidgetChat.dedup.test.ts',
  'e2e/lib/prisma.ts',
]);

// (g) the dated spike evidence document (Phase 287-04, TECH-02, D-07).
assert.ok(
  fs.existsSync(path.join(REPO_ROOT, 'docs/TYPESCRIPT7_SPIKE.md')),
  'docs/TYPESCRIPT7_SPIKE.md must exist',
);
const spikeDoc = read('docs/TYPESCRIPT7_SPIKE.md');
const spikeLines = spikeDoc.split('\n');

assert.ok(
  spikeLines.some((line) => /^Dated: [0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(line)),
  'docs/TYPESCRIPT7_SPIKE.md must carry a Dated: YYYY-MM-DD line',
);
passed += 1;
console.log('PASS (spike doc) dated evidence line present');

const verdictLines = spikeLines.filter((line) => /^Verdict:/.test(line));
assert.strictEqual(
  verdictLines.length,
  1,
  `docs/TYPESCRIPT7_SPIKE.md must have exactly one Verdict: line (found ${verdictLines.length})`,
);
passed += 1;
console.log('PASS (spike doc) exactly one Verdict: line');

const REQUIRED_TOOLS = [
  'oxlint',
  'knip',
  'vite',
  'prisma',
  'jest',
  '@swc/jest',
  'tsx',
  'tsc',
  'turbo',
];
const matrixRows = spikeLines.filter((line) => /^\|\s*[^|]+\|/.test(line));
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
for (const tool of REQUIRED_TOOLS) {
  const toolCellPattern = new RegExp(
    `(^|[^a-z0-9])${escapeRegex(tool)}([^a-z0-9]|$)`,
    'i',
  );
  assert.ok(
    matrixRows.some((row) => toolCellPattern.test(row.split('|')[1].trim())),
    `docs/TYPESCRIPT7_SPIKE.md matrix row missing for ${tool}`,
  );
}
passed += 1;
console.log(`PASS (spike doc) covers all ${REQUIRED_TOOLS.length} required tools`);

assert.ok(
  read('docs/INDEX.md').includes('TYPESCRIPT7_SPIKE.md'),
  'docs/INDEX.md must link TYPESCRIPT7_SPIKE.md',
);
passed += 1;
console.log('PASS (docs) INDEX.md links TYPESCRIPT7_SPIKE.md');

// (h) D-07 pin consistency between the verdict and the main-tree typescript pins.
const catalogMatch = read('pnpm-workspace.yaml').match(/^  typescript:\s*(\S+)\s*$/m);
assert.ok(catalogMatch, 'pnpm-workspace.yaml must declare a catalog typescript entry');
const catalogPin = catalogMatch[1];

for (const rel of [
  'package.json',
  'packages/shared/package.json',
  'packages/server/package.json',
  'packages/collector/package.json',
  'packages/widget/package.json',
]) {
  const manifest = JSON.parse(read(rel));
  const declared =
    manifest.dependencies?.typescript ?? manifest.devDependencies?.typescript;
  assert.strictEqual(
    declared,
    'catalog:',
    `${rel} must consume the catalog typescript entry as catalog:`,
  );
}

const frontendManifest = JSON.parse(read('packages/frontend/package.json'));
const frontendPin =
  frontendManifest.dependencies?.typescript ??
  frontendManifest.devDependencies?.typescript;
const verdictLine = verdictLines[0];
const verdictMatch = verdictLine.match(/^Verdict:\s*(DEFERRED|GO)(?=\s|$)/);
assert.ok(verdictMatch, `Unrecognized Verdict line: ${verdictLine}`);
const isDeferred = verdictMatch[1] === 'DEFERRED';

if (isDeferred) {
  assert.strictEqual(catalogPin, '^6.0.3', 'DEFERRED verdict requires catalog typescript ^6.0.3');
  assert.strictEqual(frontendPin, '~6.0.3', 'DEFERRED verdict requires frontend typescript ~6.0.3');
  passed += 1;
  console.log('PASS (D-07) DEFERRED verdict matches main-tree typescript pins');
} else {
  assert.strictEqual(catalogPin, '7.1.2', 'GO verdict requires catalog typescript 7.1.2');
  assert.strictEqual(frontendPin, '7.1.2', 'GO verdict requires frontend typescript 7.1.2');
  passed += 1;
  console.log('PASS (D-07) GO verdict matches main-tree typescript pins');
}

console.log(`\ntypescript7-spike self-test: ${passed} passed, 0 failed`);
