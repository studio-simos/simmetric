#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/check-tracked-generated.cjs.
 *
 * (a) the real repo is green (the invariant holds as committed);
 * (b) a tracked-ignored path outside .planning/ is detected;
 * (c) .planning/ is exempt;
 * (d) an allowlisted path is not flagged.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const gate = path.join(__dirname, 'check-tracked-generated.cjs');
const { classify, SKIP_PREFIXES } = require(gate);

// (a) real-repo run
const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
assert.match(stdout, /tracked-generated gate: 0 violations/);
console.log('PASS (a) real-repo gate exits 0: ' + stdout.trim());

// (b) detection — the historical Prisma residue
const prismaResidue = ['packages/server/src/generated/prisma/index.js'];
assert.deepStrictEqual(classify(prismaResidue), prismaResidue);
assert.deepStrictEqual(classify(['packages/shared/dist/index.js']), ['packages/shared/dist/index.js']);
console.log('PASS (b) tracked generated artifacts are detected');

// (c) .planning/ hybrid state is exempt
assert.deepStrictEqual(classify(['.planning/STATE.md', '.planning/graphs/graph.json']), []);
assert(SKIP_PREFIXES.includes('.planning/'));
console.log('PASS (c) .planning/ is exempt');

// (d) allowlist semantics
assert.deepStrictEqual(
  classify(['vendor/kept.js'], { allowlist: { 'vendor/kept.js': 'vendored on purpose' } }),
  []
);
console.log('PASS (d) allowlisted paths are not flagged');

console.log('\ncheck-tracked-generated self-test: OK');
