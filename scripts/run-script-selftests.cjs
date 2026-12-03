#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/run-script-selftests.cjs
 *
 * Runs every `scripts/*.test.cjs` self-test and reports one line each.
 *
 * Why a runner: these self-tests existed for years without ever running —
 * `release-yml.test.cjs` had a syntax error (`module.exports = { , , , , }`)
 * that nobody could have seen, and three others had drifted red. A gate that
 * is not executed is not a gate. `pnpm check:scripts` calls this runner, and
 * the Docs Guard / main CI call `pnpm check`.
 *
 * Adding a self-test is enough: the glob picks it up. Tests that pin live
 * state must gate that family behind an explicit flag (see
 * quick-task-triage-check.test.cjs) — a backlog snapshot is not a regression.
 *
 * Usage: node scripts/run-script-selftests.cjs
 * Exit 0 = every self-test passed · Exit 1 = at least one failed.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS_DIR = __dirname;
const TIMEOUT_MS = 120_000;

function listSelfTests() {
  return fs
    .readdirSync(SCRIPTS_DIR)
    .filter((name) => name.endsWith('.test.cjs'))
    .sort();
}

function shortReason(output) {
  const lines = output.split('\n').map((line) => line.trim()).filter(Boolean);
  const failedLine = lines.find((line) => /failed|✗|FAIL|Error/.test(line));
  return (failedLine || lines[lines.length - 1] || 'no output').slice(0, 160);
}

function main() {
  const tests = listSelfTests();
  if (tests.length === 0) {
    console.error('FAIL: no scripts/*.test.cjs found');
    process.exit(1);
  }

  let failed = 0;
  for (const test of tests) {
    const result = spawnSync('node', [path.join(SCRIPTS_DIR, test)], {
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
    });
    const output = `${result.stdout || ''}${result.stderr || ''}`;
    if (result.status === 0) {
      console.log(`  ✓ ${test}`);
    } else {
      failed += 1;
      console.error(`  ✗ ${test} — ${shortReason(output)}`);
      if (process.env.SELFTEST_VERBOSE) console.error(output);
    }
  }

  console.log(`\n${tests.length - failed}/${tests.length} script self-tests passed`);
  if (failed > 0) {
    console.error('Re-run a failing test directly for the full output, or set SELFTEST_VERBOSE=1.');
    process.exit(1);
  }
}

if (require.main === module) main();
