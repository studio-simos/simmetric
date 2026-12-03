#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/check-license-language.cjs.
 *
 * (a) the real repo is clean;
 * (b) a stale reference is detected with its line number;
 * (c) the documented dependency/history exclusions are honored.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const gate = path.join(__dirname, 'check-license-language.cjs');
const { findStaleReferences, EXCLUDES } = require(gate);

// (a) real-repo run
const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
assert.match(stdout, /license language gate: no stale old-permissive references/);
console.log('PASS (a) real-repo license language is clean');

// (b) detection
const hits = findStaleReferences('README.md', 'ok line\nlicensed under Apache-2.0 today\n');
assert.deepStrictEqual(hits, [{ file: 'README.md', line: 2 }]);
console.log('PASS (b) stale reference detected with line number');

// (c) exclusions
assert(EXCLUDES.has('docs/LICENSE_AUDIT.md'));
assert.deepStrictEqual(findStaleReferences('docs/LICENSE_AUDIT.md', 'Apache-2.0 dep entry'), []);
assert.deepStrictEqual(findStaleReferences('docs/COPY_VERDICTS.md', 'Apache-2.0 dep entry'), []);
assert(EXCLUDES.has('docs/LICENSE_JUSTIFICATIONS.md'));
assert.deepStrictEqual(findStaleReferences('docs/LICENSE_JUSTIFICATIONS.md', 'Apache-2.0 dep entry'), []);
console.log('PASS (c) dependency/history exclusions honored');

console.log('\ncheck-license-language self-test: OK');
