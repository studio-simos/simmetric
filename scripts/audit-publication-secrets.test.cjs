#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/audit-publication-secrets.cjs.
 *
 * `scanContent` is the shared credential scan: the CLI below uses it for every
 * tracked file, and scripts/replay-public-history.cjs uses it per public blob
 * and per commit message. A hit aborts the publication path, so the allowlists
 * and the binary skip must stay exact.
 *
 * No credential-shaped literal is stored in this file: every probe is built at
 * runtime or read from the exported allowlists.
 */

const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  scanContent,
  PATTERNS,
  FILE_ALLOWLIST,
  VALUE_ALLOWLIST,
  isAllowlistedFile,
} = require('./audit-publication-secrets.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

// Runtime-constructed fake key: `sk-` plus a repeated character.
const FAKE_KEY = ['sk', '-', 'x'.repeat(32)].join('');

// (a) a credential-shaped value is reported, on the right line, with its value.
assert.ok(
  PATTERNS.some((pattern) => pattern.name === 'OpenAI-style key'),
  'the OpenAI-shaped pattern is part of the exported rule set',
);
const hits = scanContent('src/fake.ts', `const key = "${FAKE_KEY}";\n`);
assert.ok(
  hits.some((hit) => hit.name === 'OpenAI-style key' && hit.line === 1),
  'a credential-shaped value is reported',
);
assert.strictEqual(hits[0].value, FAKE_KEY, 'the caller can act on the matched value');
console.log('PASS (a) credential-shaped content is reported');

// (b) a VALUE_ALLOWLIST entry is not reported even though it matches a pattern.
const allowedValue = [...VALUE_ALLOWLIST][0];
assert.deepStrictEqual(
  scanContent('src/fixture.ts', allowedValue),
  [],
  'an allowlisted value is not reported',
);
assert.deepStrictEqual(
  scanContent('src/fixture.ts', `const key = "${allowedValue}";`),
  [],
  'an allowlisted value is not reported inside an assignment',
);
console.log('PASS (b) VALUE_ALLOWLIST entries are not reported');

// (c) an allowlisted FILE is skipped wholesale.
const allowedPrefix = FILE_ALLOWLIST.find((entry) => entry.endsWith('/')) || FILE_ALLOWLIST[0];
assert.strictEqual(isAllowlistedFile(`${allowedPrefix}probe.ts`), true, 'the allowlist predicate matches');
assert.strictEqual(isAllowlistedFile('src/clean.ts'), false, 'ordinary files are not allowlisted');
assert.deepStrictEqual(
  scanContent(`${allowedPrefix}probe.ts`, `const key = "${FAKE_KEY}";`),
  [],
  'an allowlisted file is not scanned',
);
console.log('PASS (c) FILE_ALLOWLIST entries are skipped');

// (d) NUL-containing (binary) content is skipped.
assert.deepStrictEqual(
  scanContent('src/binary.bin', `${FAKE_KEY}\u0000`),
  [],
  'NUL-containing content is skipped',
);

// (e) ordinary text is not reported (no false positive).
assert.deepStrictEqual(
  scanContent('src/clean.ts', 'const greeting = "hello world";\n'),
  [],
  'a clean line is not reported',
);
console.log('PASS (d) binary content is skipped and clean text passes');

// (f) the CLI over the current tracked tree must stay clean.
const cli = spawnSync('node', [path.join(__dirname, 'audit-publication-secrets.cjs')], {
  cwd: REPO_ROOT,
  encoding: 'utf8',
});
assert.strictEqual(cli.status, 0, `audit CLI must exit 0 on the current tree\n${cli.stderr}`);
assert.match(cli.stdout, /Secret audit PASSED/, 'audit CLI reports its pass');
console.log('PASS (e) the tracked-tree audit CLI passes');

console.log('\naudit-publication-secrets self-test: OK');
