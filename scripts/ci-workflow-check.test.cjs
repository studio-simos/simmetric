#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/ci-workflow-check.cjs (DEBT-03).
 *
 * (a) the real workflow is green (every job time-bounded, changes wired);
 * (b) a fixture with a missing job timeout fails;
 * (c) a fixture whose only timeout is at STEP level fails the job-level check;
 * (d) a changes job that does not invoke the helper fails;
 * (e) a changes job with a boolean-true suppression fallback fails;
 * (f) a changes job still carrying the inline shell body fails.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const gate = path.join(__dirname, 'ci-workflow-check.cjs');
const { checkWorkflow } = require(gate);

function hasError(errors, re) {
  return errors.some((error) => re.test(error));
}

// (a) real workflow is green.
{
  const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
  assert.match(stdout, /✓ ci workflow: \d+ jobs, every one time-bounded/);
}
console.log('PASS (a) the real workflow is green');

// A minimal valid fixture used as the base for the negative cases.
const valid = `
jobs:
  changes:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: node scripts/ci-changes.cjs >> "$GITHUB_OUTPUT"
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - run: pnpm build
`;

// (a2) the base fixture itself is green.
{
  const { errors } = checkWorkflow(valid);
  assert.deepStrictEqual(errors, []);
}
console.log('PASS (a2) a valid fixture has no errors');

// (b) a job missing its timeout is detected.
{
  const fixture = valid.replace(
    '  build:\n    runs-on: ubuntu-latest\n    timeout-minutes: 20\n',
    '  build:\n    runs-on: ubuntu-latest\n'
  );
  const { errors } = checkWorkflow(fixture);
  assert(hasError(errors, /build: no finite `timeout-minutes`/), errors.join('\n'));
}
console.log('PASS (b) a missing job timeout is detected');

// (c) a STEP-level timeout does not satisfy the job-level check.
{
  const fixture = `
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - timeout-minutes: 10
        run: pnpm build
`;
  const { errors } = checkWorkflow(fixture);
  assert(hasError(errors, /build: no finite `timeout-minutes`/), errors.join('\n'));
}
console.log('PASS (c) a step-level timeout does not count as a job timeout');

// (d) the changes job without the helper invocation fails.
{
  const fixture = `
jobs:
  changes:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: echo hi
`;
  const { errors } = checkWorkflow(fixture);
  assert(hasError(errors, /changes: does not invoke `node scripts\/ci-changes\.cjs`/), errors.join('\n'));
}
console.log('PASS (d) a changes job without the helper invocation fails');

// (e) a boolean-true error-suppression fallback fails.
{
  const fixture = `
jobs:
  changes:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: node scripts/ci-changes.cjs >> "$GITHUB_OUTPUT"
      - run: git diff --name-only HEAD~1 HEAD || true
`;
  const { errors } = checkWorkflow(fixture);
  assert(hasError(errors, /boolean-true error-suppression fallback/), errors.join('\n'));
}
console.log('PASS (e) a boolean-true suppression fallback fails');

// (f) the inline shell filter body fails.
{
  const fixture = `
jobs:
  changes:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: |
          base="$BEFORE_SHA"
          node scripts/ci-changes.cjs >> "$GITHUB_OUTPUT"
`;
  const { errors } = checkWorkflow(fixture);
  assert(hasError(errors, /still contains the inline shell filter body/), errors.join('\n'));
}
console.log('PASS (f) the inline shell filter body fails');

console.log('\nci-workflow-check self-test: OK');
