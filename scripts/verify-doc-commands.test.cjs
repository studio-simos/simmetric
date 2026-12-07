#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for the verify-doc-commands denylist (261207-f98, third review).
 *
 * The denylist is a HARD ERROR (exit 1): a fenced doc command matching it must
 * never be auto-run by a full local `verify-doc-commands` run. Raw-text matching
 * alone is bypassable by quoting/expansion, so `denylistHit` also matches a
 * normalized line. An over-long line is denied outright before any regex runs.
 *
 * Residual risk (accepted, pre-existing): the full non-dry-run mode still
 * executes documented commands by design; this denylist is defense-in-depth,
 * not a sandbox.
 */

const assert = require('node:assert');

const {
  normalizeShellLine,
  denylistHit,
  MAX_SHELL_LINE,
} = require('./verify-doc-commands.cjs');

// ── denied forms ──────────────────────────────────────────────────────────
const denied = [
  'pnpm history:replay --confirm-publish',
  'pnpm history:replay --check',
  'node x --confirm-publish',
  'node x --confirm-"publish"',
  'node x --confirm-${X}publish',
  'node x --confirm-$(echo publi)sh',
  'node scripts/replay-public-history.cjs --dry-run',
  'node scripts/sync-public-release.cjs --check',
  // Quote-split prefix: raw text has no `--confirm-`, normalization restores it.
  'node x --conf"irm"-publish',
  'node x --conf\\irm-publish',
];
for (const command of denied) {
  assert.strictEqual(denylistHit(command), true, `must deny: ${command}`);
}
console.log('PASS denied flag/entry-point forms are rejected');

// ── benign forms stay runnable in principle ───────────────────────────────
for (const command of [
  'pnpm check:docs',
  'pnpm check:scripts',
  'git status --short',
  'pnpm --filter server test -- src/__tests__/auth.test.ts',
]) {
  assert.strictEqual(denylistHit(command), false, `must not deny: ${command}`);
}
console.log('PASS benign commands are not denied');

// ── normalization ─────────────────────────────────────────────────────────
assert.strictEqual(normalizeShellLine('--confirm-"publish"'), '--confirm-publish');
assert.strictEqual(normalizeShellLine('--conf"irm"-publish'), '--confirm-publish');
assert.strictEqual(normalizeShellLine('--confirm-${X}publish'), '--confirm-publish');
assert.strictEqual(normalizeShellLine('--confirm-`x`publish'), '--confirm-publish');
assert.strictEqual(normalizeShellLine('--conf\\irm-publish'), '--confirm-publish');
assert.strictEqual(normalizeShellLine('  pnpm   check:docs  '), 'pnpm check:docs');
assert.ok(
  normalizeShellLine('a'.repeat(MAX_SHELL_LINE + 500)).length <= MAX_SHELL_LINE,
  'normalization output is bounded',
);
console.log('PASS quotes, backslashes and substitutions are normalized');

// ── over-long lines are denied outright ───────────────────────────────────
const longLine = `pnpm check:docs ${'x'.repeat(MAX_SHELL_LINE + 1)}`;
assert.strictEqual(denylistHit(longLine), true, 'a line longer than the cap is denied');
console.log('PASS over-long lines are denied before any regex runs');

console.log('\nverify-doc-commands self-test: OK');
