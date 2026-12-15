#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/dependency-accept-check.cjs.
 *
 * (a) the gate binary exits 0 on the real docs/DEPENDENCIES.md;
 * (b) the real doc passes the pure validator — this is the case that makes
 *     `scripts/run-script-selftests.cjs` (and so `pnpm check:scripts` in CI and
 *     `check:push`) fail when the accept entry drifts away;
 * (c) a fixture without the register section fails;
 * (d) a fixture without a dated entry fails;
 * (e) each of the three GHSA ids is required;
 * (f) a fixture without the unlock condition fails;
 * (g) a fixture that does not name css-what fails.
 *
 * (c) is the "entry dropped" case: the register itself is the entry.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const gate = path.join(__dirname, 'dependency-accept-check.cjs');
const { checkAccept, REQUIRED_GHSA } = require(gate);
const REPO_ROOT = path.dirname(__dirname);
const REAL_DOC = path.join(REPO_ROOT, 'docs', 'DEPENDENCIES.md');

// (a) real-repo run
const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
assert.match(stdout, /dependency accept: dated css-what disposition/);
console.log('PASS (a) gate exits 0 on the real doc: ' + stdout.trim());

// (b) the real doc passes the pure validator
const realDoc = fs.readFileSync(REAL_DOC, 'utf8');
assert.deepStrictEqual(checkAccept(realDoc).errors, []);
console.log('PASS (b) real docs/DEPENDENCIES.md is accepted');

// A valid fixture; every negative case mutates exactly one property of it, so a
// failure is attributable to that mutation and not to a malformed fixture.
const GOOD = `## Accepted advisories

### 2026-12-13 — \`css-what@6.2.2\` (3 moderate)

- **Advisories:** GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff.
- **Unlock condition:** upstream adopts node-html-parser >= 9.

## Next section
`;
assert.deepStrictEqual(checkAccept(GOOD).errors, []);

// (c) missing the register section
const noSection = '## Exclusions\n\nnothing to see.\n';
assert(
  checkAccept(noSection).errors.some((e) => /no "## Accepted advisories" section/.test(e)),
  'a document without the register must fail'
);
console.log('PASS (c) a document without the register fails');

// (d) missing date
const noDate = GOOD.replace('### 2026-12-13 —', '### —');
assert(
  checkAccept(noDate).errors.some((e) => /no dated entry/.test(e)),
  'an entry without a date must fail'
);
console.log('PASS (d) an entry without a date fails');

// (e) every GHSA id is required
for (const ghsa of REQUIRED_GHSA) {
  const missing = GOOD.replace(ghsa, '');
  assert(
    checkAccept(missing).errors.some((e) => e.includes(ghsa)),
    `dropping ${ghsa} must fail`
  );
}
console.log('PASS (e) each GHSA id is required');

// (f) missing unlock condition
const noUnlock = GOOD.replace('- **Unlock condition:** upstream adopts node-html-parser >= 9.\n', '');
assert(
  checkAccept(noUnlock).errors.some((e) => /no unlock condition/.test(e)),
  'an entry without the unlock clause must fail'
);
console.log('PASS (f) an entry without the unlock clause fails');

// (g) missing css-what package name
const noPackage = GOOD.replace(/css-what/g, 'other-package');
assert(
  checkAccept(noPackage).errors.some((e) => /does not name css-what/.test(e)),
  'an entry that does not name css-what must fail'
);
console.log('PASS (g) an entry that does not name css-what fails');

console.log('\ndependency-accept-check self-test: OK');
