#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/tauri-frozen.cjs.
 *
 * The desktop build is frozen (src-tauri/FROZEN.md); this test makes the
 * contract executable instead of remembered:
 *
 *   (a) invoking the guard as a child process exits non-zero and names
 *       FROZEN.md — the hook sees a failure, not a warning;
 *   (b) the exported main() returns a non-zero number when required directly,
 *       proving the code is testable without the CLI wrapper terminating the
 *       test process;
 *   (c) src-tauri/tauri.conf.json declares build.beforeBuildCommand (and has
 *       NO build.beforeBuild, a key Tauri v2 never executes), and both hooks
 *       start with the guard. beforeDevCommand must use the grouped
 *       `&& ( … )` form so the guard is never backgrounded and its status is
 *       the hook's status. Neither hook may use the `../scripts/…` form: Tauri
 *       resolves the frontend directory to the nearest package.json, which is
 *       the repo root for the documented invocations.
 *
 * The runner (scripts/run-script-selftests.cjs) auto-discovers scripts/*.test.cjs;
 * there is no registry to edit.
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const GUARD = path.join(__dirname, 'tauri-frozen.cjs');
const TAURI_CONF = path.join(REPO_ROOT, 'src-tauri', 'tauri.conf.json');
const GUARD_PREFIX = 'node scripts/tauri-frozen.cjs && ';
const GUARD_DEV_PREFIX = 'node scripts/tauri-frozen.cjs && (';
const PARENT_FORM = '../scripts/';

// (a) child-process run: the hook path must fail, loudly.
const child = spawnSync('node', [GUARD], { cwd: REPO_ROOT, encoding: 'utf8' });
const childOutput = `${child.stdout || ''}${child.stderr || ''}`;
assert.notStrictEqual(
  child.status,
  0,
  `the guard must exit non-zero when invoked as a child, got status ${child.status}:\n${childOutput}`
);
assert.match(childOutput, /FROZEN\.md/, 'the guard output must name src-tauri/FROZEN.md');
assert.match(
  childOutput,
  /frontendDist/,
  'the guard output must name the stale frontendDist target'
);
console.log('PASS (a) the guard exits non-zero as a child and names FROZEN.md + frontendDist');

// (b) direct call: main() returns the code, the test process survives.
// A static relative require so knip can see the export being consumed.
const { main } = require('./tauri-frozen.cjs');
const code = main();
assert.strictEqual(typeof code, 'number', 'main() must return a number');
assert.notStrictEqual(code, 0, `main() must return non-zero, got ${code}`);
console.log('PASS (b) main() returns a non-zero code without exiting the test process');

// (c) the hooks run the guard first, from the repository root.
// `src-tauri/` is excluded from the publication tree (prepare-public-release.cjs),
// so this half is a loud skip there; the fail-closed guard itself is still
// exercised by (a) and (b) above.
if (!fs.existsSync(TAURI_CONF)) {
  console.log('SKIP (c) src-tauri/tauri.conf.json is not part of the publication tree');
} else {
  const conf = JSON.parse(fs.readFileSync(TAURI_CONF, 'utf8'));
  const build = conf.build || {};

assert.ok(
  Object.prototype.hasOwnProperty.call(build, 'beforeBuildCommand'),
  'build.beforeBuildCommand must exist (Tauri v2 does not execute beforeBuild)'
);
assert.ok(
  !Object.prototype.hasOwnProperty.call(build, 'beforeBuild'),
  'build.beforeBuild must NOT exist — Tauri v2 never executes that key'
);

assert.ok(
  typeof build.beforeBuildCommand === 'string' &&
    build.beforeBuildCommand.startsWith(GUARD_PREFIX),
  `build.beforeBuildCommand must start with "${GUARD_PREFIX}", got ${JSON.stringify(build.beforeBuildCommand)}`
);
assert.ok(
  typeof build.beforeDevCommand === 'string' &&
    build.beforeDevCommand.startsWith(GUARD_DEV_PREFIX),
  `build.beforeDevCommand must start with the grouped "${GUARD_DEV_PREFIX}", got ${JSON.stringify(build.beforeDevCommand)}`
);

for (const key of ['beforeBuildCommand', 'beforeDevCommand']) {
  assert.ok(
    !build[key].includes(PARENT_FORM),
    `${key} must use the repo-root-relative "scripts/" path, never "${PARENT_FORM}"`
  );
}
console.log(
  'PASS (c) beforeBuildCommand exists, beforeBuild is gone, both hooks start with the guard from the repo root'
);
}

console.log('\ntauri-frozen self-test: OK');
