#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/sync-public-release.cjs.
 *
 * This script publishes to a PUBLIC repository. The guard under test exists
 * because `--help` was once silently ignored and the script pushed a snapshot
 * (HART violation, 2026-12-03). The contract:
 *   (a) unknown arguments are a hard error, never silently ignored;
 *   (b) `--help` prints usage and exits 0 without touching git;
 *   (c) publication is opt-in: only `--confirm-publish` reaches the push;
 *   (d) contradictory flags fail closed.
 */

const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { parseArgs, plan } = require('./sync-public-release.cjs');

const script = path.join(__dirname, 'sync-public-release.cjs');

// (a) unknown arguments fail hard
assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
assert.throws(() => parseArgs(['--help-me']), /unknown argument/);
console.log('PASS (a) unknown arguments are rejected');

// (b) --help is parsed as help, not ignored
assert.deepStrictEqual(parseArgs(['--help']), {
  help: true,
  dryRun: false,
  checkOnly: false,
  confirmPublish: false,
});
const help = spawnSync('node', [script, '--help'], { encoding: 'utf8' });
assert.strictEqual(help.status, 0, '--help must exit 0');
assert.match(help.stdout, /--confirm-publish/, '--help must document the publish gate');
assert.doesNotMatch(help.stdout, /pushed public main/, '--help must not publish');
console.log('PASS (b) --help exits 0 and never publishes');

// (c) publication is opt-in
assert.deepStrictEqual(parseArgs([]), {
  help: false,
  dryRun: false,
  checkOnly: false,
  confirmPublish: false,
});
assert.strictEqual(plan({}), 'assemble-only', 'no flag must not reach git');
assert.strictEqual(plan({ dryRun: true }), 'dry-run', '--dry-run previews without publishing');
assert.strictEqual(plan({ confirmPublish: true }), 'publish', '--confirm-publish is the only path to push');
console.log('PASS (c) publication requires --confirm-publish');

// (d) contradictory flags fail closed
assert.throws(() => parseArgs(['--confirm-publish', '--dry-run']), /cannot be combined/);
assert.throws(() => parseArgs(['--confirm-publish', '--check']), /cannot be combined/);
const bogus = spawnSync('node', [script, '--nope'], { encoding: 'utf8' });
assert.strictEqual(bogus.status, 2, 'unknown argument must exit non-zero');
assert.match(bogus.stderr, /unknown argument/);
console.log('PASS (d) contradictory flags fail closed');

console.log('\nsync-public-release self-test: OK');
