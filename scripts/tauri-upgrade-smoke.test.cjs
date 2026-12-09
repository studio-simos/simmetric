#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/tauri/upgrade-smoke.cjs (TAURI-03, TAURI-04).
 *
 * The full upgrade proof is a plan-gate container run (install A → data → install
 * B → data → re-migrate). This file is the fast per-task signal: it exercises the
 * argument parsing, the same-artifact default, the migrate-output report parser
 * and the phase-state contract, with no Docker and no network.
 *
 * The runner (scripts/run-script-selftests.cjs) auto-discovers scripts/*.test.cjs.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  selfTest,
  parseArgs,
  resolveArtifacts,
  parseMigrateOutput,
  validateState,
  containerScript,
  BUNDLE_DEB,
} = require('./tauri/upgrade-smoke.cjs');

// The canonical self-test carries the ordering/parsing pins.
assert.strictEqual(selfTest(), 0, 'upgrade-smoke self-test reported failures');

// A few direct pins on the exported surface, so a regression is caught even if
// the self-test is edited.
const defaulted = parseArgs(['--artifact-a', '/tmp/a.deb']);
assert.strictEqual(defaulted.artifactB, '/tmp/a.deb', 'B must default to A');

const explicit = parseArgs(['--artifact-a', '/tmp/a.deb', '--artifact-b', '/tmp/b.deb']);
assert.strictEqual(explicit.artifactB, '/tmp/b.deb', 'an explicit B must be kept');

const phase = parseArgs(['--phase', '1', '--binary', '/app', '--home', '/h', '--state', '/s']);
assert.strictEqual(phase.phase, '1', 'phase mode must parse');
assert.ok(!phase.error, `phase mode rejected: ${phase.error}`);

assert.ok(parseMigrateOutput('No pending migrations to apply.').noPending, 'no-pending not detected');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-upgrade-test-'));
const deb = path.join(root, 'app_0.1.0_amd64.deb');
fs.writeFileSync(deb, 'stub');
const resolved = resolveArtifacts({ artifactA: deb });
assert.strictEqual(resolved.b, deb, 'same-artifact default must hold in resolveArtifacts');
fs.rmSync(root, { recursive: true, force: true });

assert.ok(containerScript('/a.deb', '/a.deb').includes('UPGRADE_OK'), 'container script must print UPGRADE_OK');
assert.ok(BUNDLE_DEB.endsWith(path.join('bundle', 'deb')), 'BUNDLE_DEB must point at the .deb bundle');

assert.throws(() => validateState({ dataRoot: '/d' }), /missing/, 'incomplete state must throw');

console.log('\ntauri-upgrade-smoke self-test: OK');
