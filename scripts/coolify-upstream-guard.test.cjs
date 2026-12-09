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
 *   (a) inventory — the closed literal list, the executable scan set (three
 *       directory prefixes plus two exact files), exact-path skips and the
 *       two-entry per-file allowlist, each entry with a reason;
 *   (b) a `coollabsio` fixture under `scripts/` is flagged with
 *       file:line:pattern;
 *   (c) `gh pr create` and `gh repo fork` fixtures are flagged;
 *   (d) a `docs/` fixture naming the upstream is OUT of the scan set — the gate
 *       governs executable surfaces only (documents may cite the URLs);
 *   (e) the real tree is green and the scan count is non-zero.
 *
 * The bypass matrix in (g) pins the hardening from the automated security
 * reviews: exact-path skips (no prefix escape), case-insensitive and REST PR
 * verbs, extensionless/.py coverage, NUL bytes that must not hide a literal,
 * workspace manifests at any depth and `.github/actions/` inside the scan set.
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
const { FORBIDDEN, SCAN_PREFIXES, SCAN_BASENAMES, SKIP_FILES, ALLOWLIST_FILES, scanFiles } = require(GATE);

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
  [
    '.github/workflows/',
    '.github/actions/',
    'scripts/',
    'e2e/',
    'packages/frontend/scripts/',
    'packages/server/scripts/',
    'packages/collector/scripts/',
    'packages/widget/scripts/',
    'packages/shared/scripts/',
  ],
  'the scan set is every executable directory surface CI runs',
);
assert.deepStrictEqual(
  SCAN_BASENAMES,
  ['package.json', 'turbo.json', 'pnpm-workspace.yaml'],
  'the scan set includes the files whose bodies run release automation, at any workspace depth',
);
assert.deepStrictEqual(
  [...SKIP_FILES].sort(),
  ['scripts/coolify-upstream-guard.cjs', 'scripts/coolify-upstream-guard.test.cjs'],
  'structural skips are exact paths, never prefixes',
);
console.log('PASS (a) scan set: ' + SCAN_PREFIXES.join(' ') + ' + ' + SCAN_BASENAMES.join(' '));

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

  // ── (f) boundary matrix — what is allowed, what stays closed ────────────
  // Generic publication verbs are NOT the forbidden pattern: the two
  // publication scripts push to OUR public repository (Pitfall 7).
  const publishRel = 'scripts/release/publish.cjs';
  writeFixture(tmp, publishRel, "run('git push origin main');\n");
  const publish = scanOne(tmp, publishRel);
  assert.strictEqual(publish.violations.length, 0, 'the generic publication verb must not be flagged');
  assert.strictEqual(publish.scanned, 1, 'the publication fixture is inside the scan set');
  console.log('PASS (f) publication verb allowed in scripts/: 0 violations');

  // The upstream identity in a docs path is out of scope.
  const docsCoRel = 'docs/notes.md';
  writeFixture(tmp, docsCoRel, 'coollabsio/simmetric-chat is the upstream.\n');
  assert.deepStrictEqual(scanOne(tmp, docsCoRel), { violations: [], scanned: 0, errors: [] });
  console.log('PASS (f) coollabsio under docs/ out of scope: 0 violations, 0 scanned');

  // The same literal under a workflow IS a violation.
  const wfRel = '.github/workflows/rogue.yml';
  writeFixture(tmp, wfRel, 'run: echo coollabsio/simmetric-chat\n');
  const wf = scanOne(tmp, wfRel);
  assert.strictEqual(wf.violations.length, 1);
  assert.strictEqual(wf.violations[0].file, wfRel);
  assert.strictEqual(wf.violations[0].pattern, 'coollabsio');
  console.log('PASS (f) coollabsio under .github/workflows/ flagged');

  // Comments are not exempt: a disabled automation note still documents the
  // forbidden action and a reviewer must see it (intentional).
  const commentRel = 'scripts/release/commented.cjs';
  writeFixture(tmp, commentRel, '// upstream: coollabsio (legacy note)\n');
  const commented = scanOne(tmp, commentRel);
  assert.strictEqual(commented.violations.length, 1, 'comments are NOT exempt (intentional)');
  assert.strictEqual(commented.violations[0].pattern, 'coollabsio');
  console.log('PASS (f) comment line still flagged (intentional)');

  // An allowlisted path is skipped even when it carries the literal.
  const allowedRel = 'scripts/coolify-upstream-guard.test.cjs';
  writeFixture(tmp, allowedRel, "const upstream = 'coollabsio';\n");
  assert.deepStrictEqual(scanOne(tmp, allowedRel), { violations: [], scanned: 0, errors: [] });
  console.log('PASS (f) allowlisted gate self-test skipped');

  // ── (g) bypass matrix — the fixes from the automated security review ──────
  // A suffix copy is NOT exempt: skips match the exact path, not a prefix.
  const suffixRel = 'scripts/coolify-upstream-guard.cjs.bak.cjs';
  writeFixture(tmp, suffixRel, "const upstream = 'coollabsio';\n");
  const suffix = scanOne(tmp, suffixRel);
  assert.strictEqual(suffix.violations.length, 1, 'a .bak suffix copy must still be flagged');
  assert.strictEqual(suffix.violations[0].pattern, 'coollabsio');
  console.log('PASS (g) suffixed gate copy is not exempt: flagged');

  // Case-insensitive matching: a differently-cased organisation is the same host.
  const caseRel = 'scripts/release/Case.cjs';
  writeFixture(tmp, caseRel, "const upstream = 'CoolLabsIO/simmetric-chat';\n");
  const caseVariant = scanOne(tmp, caseRel);
  assert.strictEqual(caseVariant.violations.length, 1, 'case variants must be flagged');
  assert.strictEqual(caseVariant.violations[0].pattern, 'coollabsio');
  console.log('PASS (g) case variant flagged');

  // Alternate PR verb and the REST equivalents.
  const newRel = 'scripts/release/pr-new.cjs';
  writeFixture(tmp, newRel, "run('gh pr new --title x');\n");
  assert.strictEqual(scanOne(tmp, newRel).violations[0].pattern, 'gh pr create');
  const apiRel = 'scripts/release/api-pr.cjs';
  writeFixture(tmp, apiRel, "run('gh api repos/owner/repo/pulls -X POST');\n");
  assert.strictEqual(scanOne(tmp, apiRel).violations[0].pattern, 'gh api pulls/forks');
  console.log('PASS (g) gh pr new and gh api .../pulls flagged');

  // Extension allowlist is gone: `.py` and extensionless shebang hooks are scanned.
  const pyRel = 'scripts/tools/thing.py';
  writeFixture(tmp, pyRel, "# upstream: coollabsio\n");
  assert.strictEqual(scanOne(tmp, pyRel).violations.length, 1, '.py files must be scanned');
  const hookRel = 'scripts/git-hooks/pre-commit';
  writeFixture(tmp, hookRel, '#!/bin/sh\n# coollabsio\n');
  assert.strictEqual(scanOne(tmp, hookRel).violations.length, 1, 'extensionless hooks must be scanned');
  console.log('PASS (g) .py and extensionless files are scanned');

  // Workspace manifests are in scope at any depth, and the workspace file too.
  const wsPkgRel = 'packages/server/package.json';
  writeFixture(tmp, wsPkgRel, '{"scripts":{"x":"gh repo fork"}}\n');
  assert.strictEqual(scanOne(tmp, wsPkgRel).violations.length, 1, 'workspace package.json bodies must be scanned');
  const wsRel = 'pnpm-workspace.yaml';
  writeFixture(tmp, wsRel, '- coollabsio\n');
  assert.strictEqual(scanOne(tmp, wsRel).violations.length, 1, 'pnpm-workspace.yaml must be scanned');
  const actRel = '.github/actions/build/action.yml';
  writeFixture(tmp, actRel, 'run: echo coollabsio\n');
  assert.strictEqual(scanOne(tmp, actRel).violations.length, 1, 'composite actions must be scanned');
  console.log('PASS (g) workspace manifests and .github/actions/ are scanned');

  // A NUL byte is NOT a skip: prepending one to a script must not hide a
  // literal after it (the file is decoded losslessly and scanned).
  const nulRel = 'scripts/release/nul.cjs';
  fs.mkdirSync(path.dirname(path.join(tmp, nulRel)), { recursive: true });
  fs.writeFileSync(path.join(tmp, nulRel), Buffer.concat([Buffer.from([0x00]), Buffer.from("const u='coollabsio';\n")]));
  const nulScan = scanOne(tmp, nulRel);
  assert.strictEqual(nulScan.violations.length, 1, 'a NUL byte must not hide a literal');
  assert.strictEqual(nulScan.scanned, 1, 'a NUL-bearing file is still scanned');
  console.log('PASS (g) NUL byte does not bypass the scan');

  // UTF-16 text is decoded, not read as empty latin1 garbage.
  const utf16Rel = 'scripts/release/utf16.cjs';
  fs.mkdirSync(path.dirname(path.join(tmp, utf16Rel)), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, utf16Rel),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("const u='coollabsio';\n", 'utf16le')]),
  );
  assert.strictEqual(scanOne(tmp, utf16Rel).violations.length, 1, 'UTF-16 literals must be found');

  // A UTF-16 BOM in front of ASCII text must not reinterpret the bytes out of
  // the scan: both the raw and the decoded view are searched.
  const bomAsciiRel = 'scripts/release/bom-ascii.cjs';
  fs.mkdirSync(path.dirname(path.join(tmp, bomAsciiRel)), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, bomAsciiRel),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("const u='coollabsio';\n")]),
  );
  assert.strictEqual(scanOne(tmp, bomAsciiRel).violations.length, 1, 'BOM + ASCII must still be flagged');
  console.log('PASS (g) UTF-16 files are decoded and the raw view is always scanned');

  // A non-ASCII path is scanned like any other (the CLI reads git ls-files -z).
  const nonAsciiRel = 'scripts/pwné.cjs';
  writeFixture(tmp, nonAsciiRel, "const u='coollabsio';\n");
  assert.strictEqual(scanOne(tmp, nonAsciiRel).violations.length, 1, 'non-ASCII paths must be scanned');
  const nonAsciiPkg = 'packages/café/package.json';
  writeFixture(tmp, nonAsciiPkg, '{"scripts":{"x":"coollabsio"}}\n');
  assert.strictEqual(scanOne(tmp, nonAsciiPkg).violations.length, 1, 'non-ASCII manifest dirs must be scanned');
  console.log('PASS (g) non-ASCII paths are scanned');

  // Case-insensitive matching: a tracked capitalised spelling must not evade
  // the scan set on a case-insensitive filesystem.
  const upperRel = 'Scripts/Upper.cjs';
  writeFixture(tmp, upperRel, "const u='coollabsio';\n");
  assert.strictEqual(scanOne(tmp, upperRel).violations.length, 1, 'capitalised dirs must be scanned');
  const upperPkg = 'Packages/Server/Package.json';
  writeFixture(tmp, upperPkg, '{"scripts":{"x":"coollabsio"}}\n');
  assert.strictEqual(scanOne(tmp, upperPkg).violations.length, 1, 'capitalised manifests must be scanned');
  console.log('PASS (g) case variants of the scan set are covered');

  // An unreadable in-scope file is an error, never a silent skip.
  fs.mkdirSync(path.join(tmp, 'scripts/unreadable'), { recursive: true });
  const unreadable = scanFiles(tmp, ['scripts/unreadable']);
  assert.strictEqual(unreadable.errors.length, 1, 'a read error must be reported');
  console.log('PASS (g) read errors fail closed');

  // A mixed list proves the scan set is closed: only the scripts file counts.
  const mixed = scanFiles(tmp, [docsCoRel, publishRel]);
  assert.strictEqual(mixed.scanned, 1, 'only the scripts/ file belongs to the scan set');
  assert.strictEqual(mixed.violations.length, 0);
  console.log('PASS (f) mixed list scans only the executable surface');

  // Inventory invariants that keep the allowlist honest.
  for (const key of Object.keys(ALLOWLIST_FILES)) {
    assert.ok(!key.includes('*'), `allowlist key ${key} must be an exact path, not a glob`);
  }
  assert.deepStrictEqual(
    SCAN_PREFIXES,
    [
      '.github/workflows/',
      '.github/actions/',
      'scripts/',
      'e2e/',
      'packages/frontend/scripts/',
      'packages/server/scripts/',
      'packages/collector/scripts/',
      'packages/widget/scripts/',
      'packages/shared/scripts/',
    ],
    'the scan set must stay every executable directory surface',
  );
  assert.deepStrictEqual(
    SCAN_BASENAMES,
    ['package.json', 'turbo.json', 'pnpm-workspace.yaml'],
    'the basename scan set must stay closed',
  );
  console.log('PASS (f) allowlist has no glob; scan set and exact files stay closed');

  // The real tree stays green after the matrix.
  const real = scanFiles(
    REPO_ROOT,
    execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean),
  );
  assert.strictEqual(real.violations.length, 0, 'the real tree must be green');
  assert.ok(real.scanned > 0, 'the real tree scan must not be vacuous');
  console.log(`PASS (f) real tree green: ${real.scanned} files scanned, 0 violations`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('Self-Check: PASSED — 0 failed');
