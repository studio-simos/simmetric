// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/check-license-ee-sync.cjs.
 *
 * Two jobs:
 *  1. unit-test the byte-comparison (identical / first-difference reporting);
 *  2. pin the master LICENSE_EE.md facts the 2026-11-30 audit corrected, so a
 *     future edit cannot silently reintroduce the `modules` array, the wrong
 *     feature keys, the missing DLP row or the inline VERIFY note.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { compare, MASTER } = require('./check-license-ee-sync.cjs');

test('compare: identical buffers pass', () => {
  const result = compare(Buffer.from('a\nb\n'), Buffer.from('a\nb\n'));
  assert.deepStrictEqual(result, { ok: true });
});

test('compare: reports the first differing line and both hashes', () => {
  const result = compare(Buffer.from('a\nb\n'), Buffer.from('a\nc\n'));
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.line, 2);
  assert.strictEqual(result.master, 'b');
  assert.strictEqual(result.sibling, 'c');
  assert.match(result.masterHash, /^[0-9a-f]{64}$/);
  assert.match(result.siblingHash, /^[0-9a-f]{64}$/);
  assert.notStrictEqual(result.masterHash, result.siblingHash);
});

test('compare: handles a shorter sibling (EOF on the missing line)', () => {
  const result = compare(Buffer.from('a\nb'), Buffer.from('a'));
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.line, 2);
  assert.strictEqual(result.master, 'b');
  assert.strictEqual(result.sibling, '<EOF>');
});

test('master LICENSE_EE.md pins the corrected JWT model and module table', () => {
  const text = fs.readFileSync(MASTER, 'utf8');

  // The schema is `features: z.record(...)`; there is no `modules` JWT array.
  assert.match(text, /JWT `features` record/);
  assert.doesNotMatch(text, /JWT `modules` array/);

  // The four real boolean feature keys plus the DLP row.
  for (const key of ['sso_enabled', 'audit_log_immutable', 'white_label', 'backup_enabled']) {
    assert.ok(text.includes('"' + key + '"'), 'missing feature key ' + key);
  }
  assert.match(text, /\| DLP \| `"audit_log_immutable"`/);

  // Connectors are community code since Phase 247, not an enterprise module.
  assert.match(text, /connectors \(Telegram, Discord, Slack, WhatsApp\) are community/);

  // The relationship clause lives in the master (it was enterprise-only before).
  assert.match(text, /Relationship to the community build/);

  // The audit removed the inline fact-check note from the legal text.
  assert.doesNotMatch(text, /<!--\s*VERIFY/);
});

test('master LICENSE_EE.md keeps the proprietary copyright line', () => {
  const head = fs.readFileSync(MASTER, 'utf8').split('\n').slice(0, 5).join('\n');
  assert.match(
    head,
    /Copyright \(c\) 2026 Simone Foschi \(Simmetric Chat\)\.?\s*All rights reserved/i
  );
  assert.doesNotMatch(fs.readFileSync(MASTER, 'utf8'), /^GNU AFFERO GENERAL PUBLIC LICENSE/);
});

test('master path resolves inside the community repository', () => {
  // Location-independent: the public snapshot checks out into
  // `.../studio-simos/simmetric`, so the directory NAME is not the contract.
  // The contract is that the master is the repo-root LICENSE_EE.md.
  const repoRoot = path.resolve(__dirname, '..');
  assert.strictEqual(path.basename(MASTER), 'LICENSE_EE.md');
  assert.strictEqual(MASTER, path.join(repoRoot, 'LICENSE_EE.md'));
  assert.ok(!path.relative(repoRoot, MASTER).startsWith('..'));
});
