#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/ci-changes.cjs (DEBT-03, T-267-07).
 *
 * (a) push happy path: a package file widens both outputs;
 * (b) a docs-only diff widens neither;
 * (c) pull_request uses the PR base SHA with `git diff`;
 * (d) an empty and an all-zero base fall back to `git ls-tree` at HEAD;
 * (e) a throwing runGit fails CLOSED: { tauri: true, e2e: true, failClosed }.
 */

const assert = require('node:assert');
const path = require('node:path');

const gate = path.join(__dirname, 'ci-changes.cjs');
const { computeFilter } = require(gate);

function recorder(stdout, calls) {
  return (args) => {
    calls.push(args);
    return stdout;
  };
}

// (a) push happy path: a packages/ path matches both regexes.
{
  const calls = [];
  const out = computeFilter({
    eventName: 'push',
    beforeSha: 'aaaa',
    headSha: 'bbbb',
    runGit: recorder('packages/frontend/src/main.tsx\n', calls),
  });
  assert.deepStrictEqual(out, { tauri: true, e2e: true });
  assert.deepStrictEqual(calls, [['diff', '--name-only', 'aaaa', 'bbbb']]);
}
console.log('PASS (a) push happy path widens both outputs');

// (b) docs-only diff widens neither.
{
  const out = computeFilter({
    eventName: 'push',
    beforeSha: 'aaaa',
    headSha: 'bbbb',
    runGit: () => 'docs/README.md\n.github/ISSUE_TEMPLATE.md\n',
  });
  assert.deepStrictEqual(out, { tauri: false, e2e: false });
}
console.log('PASS (b) docs-only diff widens neither output');

// (b2) a tauri-only path sets tauri but not e2e.
{
  const out = computeFilter({
    eventName: 'push',
    beforeSha: 'aaaa',
    headSha: 'bbbb',
    runGit: () => 'src-tauri/tauri.conf.json\n',
  });
  assert.deepStrictEqual(out, { tauri: true, e2e: false });
}
console.log('PASS (b2) a desktop-only path widens tauri only');

// (c) pull_request resolves the base from PR_BASE_SHA.
{
  const calls = [];
  const out = computeFilter({
    eventName: 'pull_request',
    beforeSha: 'ignored-before',
    prBaseSha: 'prbase',
    headSha: 'prhead',
    runGit: recorder('e2e/login.spec.ts\n', calls),
  });
  assert.deepStrictEqual(out, { tauri: false, e2e: true });
  assert.deepStrictEqual(calls, [['diff', '--name-only', 'prbase', 'prhead']]);
}
console.log('PASS (c) pull_request uses the PR base SHA');

// (d) an empty and an all-zero base fall back to ls-tree at HEAD.
{
  const zero = '0000000000000000000000000000000000000000';
  for (const base of ['', zero]) {
    const calls = [];
    const out = computeFilter({
      eventName: 'push',
      beforeSha: base,
      headSha: 'headsha',
      runGit: recorder('packages/server/src/index.ts\n', calls),
    });
    assert.deepStrictEqual(out, { tauri: true, e2e: true });
    assert.deepStrictEqual(calls, [['ls-tree', '-r', '--name-only', 'headsha']]);
  }
}
console.log('PASS (d) empty and zero base fall back to ls-tree');

// (e) a throwing runGit fails CLOSED.
{
  const out = computeFilter({
    eventName: 'push',
    beforeSha: 'aaaa',
    headSha: 'bbbb',
    runGit: () => {
      throw new Error('git exploded');
    },
  });
  assert.deepStrictEqual(out, { tauri: true, e2e: true, failClosed: true });
}
console.log('PASS (e) a throwing runGit fails closed to both true');

console.log('\nci-changes-filter self-test: OK');
