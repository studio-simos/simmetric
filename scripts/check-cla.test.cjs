#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/check-cla.cjs (run by run-script-selftests.cjs).
 * Pure inputs only: no GitHub context needed.
 */

const assert = require('node:assert');
const { ACCEPTANCE_LINE, hasAcceptance, decide } = require('./check-cla.cjs');

// Acceptance-line detection.
assert.strictEqual(hasAcceptance(ACCEPTANCE_LINE), true);
assert.strictEqual(hasAcceptance(`  ${ACCEPTANCE_LINE}  `), true);
assert.strictEqual(hasAcceptance(`preface\r\n\t${ACCEPTANCE_LINE}\r\nthanks`), true);
assert.strictEqual(hasAcceptance(''), false);
assert.strictEqual(hasAcceptance(undefined), false);
assert.strictEqual(hasAcceptance('I have read and agree to the Contributor License Agreement (v1.0).'), false);

// Decision matrix.
assert.deepStrictEqual(decide({ eventName: 'push' }), {
  status: 'skip',
  reason: 'not a pull request (the CLA is checked at PR time)',
});
assert.strictEqual(decide({ eventName: 'pull_request', author: 'x', body: ACCEPTANCE_LINE }).status, 'pass');
assert.strictEqual(
  decide({ eventName: 'pull_request', author: 'x', body: 'no cla here' }).status,
  'fail',
);
assert.strictEqual(
  decide({ eventName: 'pull_request', author: 'dependabot[bot]', body: '', skipActors: 'dependabot[bot],renovate[bot]' }).status,
  'skip',
);
assert.strictEqual(
  decide({ eventName: 'pull_request', author: 'x', body: '', labels: 'bug,cla-signed' }).status,
  'pass',
);

console.log('✓ check-cla self-test: 11 cases passed');
