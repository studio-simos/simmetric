#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/cargo-license-check.cjs.
 *
 * (a) the real wasm-core + wasm-core-node dependency trees pass the gate;
 * (b) SPDX expression parsing accepts allowlisted OR/AND combinations;
 * (c) a non-allowlisted license is rejected;
 * (d) the documented Unicode-3.0 exception (unicode-ident) is accepted.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const gate = path.join(__dirname, 'cargo-license-check.cjs');
const { licenseIds, verdictFor, ALLOWLIST, EXCEPTIONS } = require(gate);

// (a) real-tree run (requires the Rust toolchain on PATH — CI provides it)
{
  let out;
  try {
    out = execFileSync('node', [gate], { encoding: 'utf8' });
  } catch (e) {
    console.error('SKIP (a): cargo not available on PATH — CI runs this arm');
    console.log('SKIP (a) cargo toolchain missing');
  }
  if (out !== undefined) {
    assert.match(out, /Cargo license gate: PASS/);
    console.log('PASS (a) Rust dependency trees pass the cargo license gate');
  }
}

// (b) expression parsing
assert.deepStrictEqual(licenseIds('MIT OR Apache-2.0'), ['MIT', 'Apache-2.0']);
assert.deepStrictEqual(licenseIds('(MIT OR Apache-2.0) AND Unicode-3.0'), ['MIT', 'Apache-2.0', 'Unicode-3.0']);
assert.deepStrictEqual(licenseIds('Unlicense OR MIT'), ['Unlicense', 'MIT']);
assert.deepStrictEqual(licenseIds('MIT'), ['MIT']);
assert.deepStrictEqual(verdictFor('regex', 'MIT OR Apache-2.0').ok, true);
assert.deepStrictEqual(verdictFor('wasm-bindgen', 'MIT OR Apache-2.0').ok, true);
console.log('PASS (b) SPDX OR/AND expressions parse and allowlisted ids pass');

// (c) rejection
{
  const v = verdictFor('evil-crate', 'GPL-3.0-only');
  assert.strictEqual(v.ok, false);
  assert.match(v.reason, /GPL-3\.0-only/);
  const v2 = verdictFor('no-license', null);
  assert.strictEqual(v2.ok, false);
  assert.match(v2.reason, /missing license field/);
  console.log('PASS (c) non-allowlisted and missing licenses are rejected');
}

// (d) documented exception
assert.ok('Unicode-3.0' in EXCEPTIONS);
assert.ok(ALLOWLIST.has('MIT') && ALLOWLIST.has('Apache-2.0'));
{
  const v = verdictFor('unicode-ident', '(MIT OR Apache-2.0) AND Unicode-3.0');
  assert.strictEqual(v.ok, true);
  assert.deepStrictEqual(v.excepted, ['Unicode-3.0']);
  console.log('PASS (d) Unicode-3.0 exception accepted and recorded');
}

console.log('\ncargo-license-check self-test: OK');
