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

console.log(`\ntypescript7-spike self-test: ${passed} passed, 0 failed`);
