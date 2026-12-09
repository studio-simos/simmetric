#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/coolify-upstream-guard.cjs (Phase 266, COOL-04 / D-10).
 *
 * The invariant "no automation opens a PR or pushes to Coolify" must be
 * machine-checkable, and a gate that scans nothing cannot pass. This suite
 * proves, with exit codes 0/1:
 *   (a) inventory — the closed literal list, the two executable scan prefixes
 *       and the two-entry per-file allowlist, each entry with a reason;
 *   (b) a `coollabsio` fixture under `scripts/` is flagged with
 *       file:line:pattern;
 *   (c) `gh pr create` and `gh repo fork` fixtures are flagged;
 *   (d) a `docs/` fixture naming the upstream is OUT of the scan set — the gate
 *       governs executable surfaces only (documents may cite the URLs);
 *   (e) the real tree is green and the scan count is non-zero.
 *
 * Fixtures live in a tmp directory; the real tree uses the same pure
 * `scanFiles` / CLI code path the gate runs in CI.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GATE = path.join(__dirname, 'coolify-upstream-guard.cjs');
const { FORBIDDEN, SCAN_PREFIXES, ALLOWLIST_FILES, scanFiles } = require(GATE);

const REPO_ROOT = path.resolve(__dirname, '..');

function writeFixture(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

function scanOne(root, rel) {
  return scanFiles(root, [rel]);
}

// ── (a) inventory ───────────────────────────────────────────────────────────
assert.deepStrictEqual(
  FORBIDDEN,
  ['coollabsio', 'gh pr create', 'gh repo fork'],
  'forbidden literals must be exactly the upstream identity plus the two PR-creation verbs',
);
console.log('PASS (a) forbidden literals: ' + FORBIDDEN.join(' · '));

assert.deepStrictEqual(
  SCAN_PREFIXES,
  ['.github/workflows/', 'scripts/'],
  'the scan set is exactly the two executable surfaces',
);
console.log('PASS (a) scan set: ' + SCAN_PREFIXES.join(' '));

const allowKeys = Object.keys(ALLOWLIST_FILES).sort();
assert.deepStrictEqual(
  allowKeys,
  ['scripts/coolify-upstream-guard.cjs', 'scripts/coolify-upstream-guard.test.cjs'],
  'the allowlist is exactly the gate and its self-test',
);
for (const key of allowKeys) {
  assert.ok(
    typeof ALLOWLIST_FILES[key] === 'string' && ALLOWLIST_FILES[key].trim().length > 0,
    `allowlist entry ${key} must carry a non-empty reason`,
  );
}
console.log('PASS (a) allowlist: ' + allowKeys.length + ' per-file entries with reasons');

// ── tmp fixtures ────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'coolify-upstream-guard-'));

try {
  // (b) upstream identity
  const coRel = 'scripts/release/upstream.cjs';
  writeFixture(tmp, coRel, "const upstream = 'coollabsio/simmetric-chat';\n");
  const co = scanOne(tmp, coRel);
  assert.strictEqual(co.violations.length, 1, `coollabsio must be flagged, got ${JSON.stringify(co.violations)}`);
  assert.strictEqual(co.violations[0].file, coRel);
  assert.strictEqual(co.violations[0].line, 1);
  assert.strictEqual(co.violations[0].pattern, 'coollabsio');
  console.log(`PASS (b) coollabsio flagged: ${co.violations[0].file}:${co.violations[0].line}: ${co.violations[0].pattern}`);

  // (c) PR-creation verbs
  const prRel = 'scripts/release/open-pr.cjs';
  writeFixture(tmp, prRel, "run('gh pr create --title x --body y');\n");
  const pr = scanOne(tmp, prRel);
  assert.strictEqual(pr.violations.length, 1, `gh pr create must be flagged, got ${JSON.stringify(pr.violations)}`);
  assert.strictEqual(pr.violations[0].pattern, 'gh pr create');
  console.log(`PASS (c) gh pr create flagged: ${pr.violations[0].file}:${pr.violations[0].line}: ${pr.violations[0].pattern}`);

  const forkRel = 'scripts/release/fork-repo.cjs';
  writeFixture(tmp, forkRel, "run('gh repo fork');\n");
  const fork = scanOne(tmp, forkRel);
  assert.strictEqual(fork.violations.length, 1, `gh repo fork must be flagged, got ${JSON.stringify(fork.violations)}`);
  assert.strictEqual(fork.violations[0].pattern, 'gh repo fork');
  console.log(`PASS (c) gh repo fork flagged: ${fork.violations[0].file}:${fork.violations[0].line}: ${fork.violations[0].pattern}`);

  // (d) documents are outside the scan set — URLs stay citable
  const docsRel = 'docs/COOLIFY_TEMPLATE.md';
  writeFixture(tmp, docsRel, 'See https://coolify.io/docs/contribute/service and coollabsio for the upstream.\n');
  const docs = scanOne(tmp, docsRel);
  assert.strictEqual(docs.violations.length, 0, 'docs are not an executable surface');
  assert.strictEqual(docs.scanned, 0, 'docs must not count as scanned');
  console.log('PASS (d) docs URL out of scope: 0 violations, 0 scanned');

  // (e) the real tree is green and the scan is not vacuous
  let stdout;
  try {
    stdout = execFileSync('node', [GATE], { cwd: REPO_ROOT, encoding: 'utf8' });
  } catch (err) {
    console.error('✗ gate on the real tree exited non-zero:\n' + (err.stdout || '') + (err.stderr || ''));
    process.exit(1);
  }
  assert.match(stdout, /✓ coolify upstream guard:/, 'real run must print the green summary');
  const match = stdout.match(/✓ coolify upstream guard: (\d+) tracked files scanned, 0 upstream references/);
  assert.ok(match, `real run must report a non-zero scan and 0 violations, got: ${stdout.trim()}`);
  assert.ok(Number(match[1]) > 0, 'the gate must scan a non-zero number of files');
  console.log('PASS (e) real tree green: ' + stdout.trim());
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('Self-Check: PASSED — 0 failed');
