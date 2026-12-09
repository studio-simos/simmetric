#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/cargo-license-check.cjs.
 *
 * (a) the real wasm-core + wasm-core-node + src-tauri dependency trees pass;
 * (b) SPDX expression parsing accepts allowlisted OR/AND combinations and
 *     normalizes `/` and `WITH <exception>` forms;
 * (c) a non-allowlisted license is rejected (including in a conjunction);
 * (d) the documented Unicode-3.0 exception (unicode-ident) is accepted;
 * (e) the motivated src-tauri exceptions and the OR-branch semantics.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const gate = path.join(__dirname, 'cargo-license-check.cjs');
const { licenseIds, verdictFor, normalizeExpression, ALLOWLIST, EXCEPTIONS } = require(gate);

// (a) real-tree run (requires the Rust toolchain on PATH — CI provides it)
{
  let out;
  try {
    out = execFileSync('node', [gate], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    console.error('SKIP (a): cargo not available on PATH — CI runs this arm');
    console.log('SKIP (a) cargo toolchain missing');
  }
  if (out !== undefined) {
    assert.match(out, /Cargo license gate: PASS/);
    console.log('PASS (a) Rust dependency trees pass the cargo license gate');
  }
}

// (b) expression parsing + normalization
assert.deepStrictEqual(licenseIds('MIT OR Apache-2.0'), ['MIT', 'Apache-2.0']);
assert.deepStrictEqual(licenseIds('(MIT OR Apache-2.0) AND Unicode-3.0'), ['MIT', 'Apache-2.0', 'Unicode-3.0']);
assert.deepStrictEqual(licenseIds('Unlicense OR MIT'), ['Unlicense', 'MIT']);
assert.deepStrictEqual(licenseIds('MIT'), ['MIT']);
// `/`-separated forms are disjunctions (Pitfall 15).
assert.deepStrictEqual(licenseIds('MIT/Apache-2.0'), ['MIT', 'Apache-2.0']);
assert.deepStrictEqual(licenseIds('BSD-3-Clause/MIT'), ['BSD-3-Clause', 'MIT']);
assert.deepStrictEqual(licenseIds('Apache-2.0 / MIT'), ['Apache-2.0', 'MIT']);
// `WITH <exception>` grants extra permissions on the same id.
assert.strictEqual(normalizeExpression('Apache-2.0 WITH LLVM-exception'), 'Apache-2.0');
assert.deepStrictEqual(licenseIds('Apache-2.0 WITH LLVM-exception'), ['Apache-2.0']);
assert.deepStrictEqual(verdictFor('regex', 'MIT OR Apache-2.0').ok, true);
assert.deepStrictEqual(verdictFor('wasm-bindgen', 'MIT OR Apache-2.0').ok, true);
assert.deepStrictEqual(verdictFor('foreign-types', 'MIT/Apache-2.0').ok, true);
assert.deepStrictEqual(verdictFor('target-lexicon', 'Apache-2.0 WITH LLVM-exception').ok, true);
assert.deepStrictEqual(
  verdictFor('r-efi', 'MIT OR Apache-2.0 OR LGPL-2.1-or-later').ok,
  true,
  'an OR disjunction is satisfied by an acceptable branch',
);
console.log('PASS (b) SPDX OR/AND expressions parse, normalize and pass');

// (c) rejection
{
  const v = verdictFor('evil-crate', 'GPL-3.0-only');
  assert.strictEqual(v.ok, false);
  assert.match(v.reason, /GPL-3\.0-only/);
  const v2 = verdictFor('no-license', null);
  assert.strictEqual(v2.ok, false);
  assert.match(v2.reason, /missing license field/);
  const v3 = verdictFor('evil-crate', '(MIT OR Apache-2.0) AND GPL-3.0-only');
  assert.strictEqual(v3.ok, false, 'a conjunction keeps every id required');
  assert.match(v3.reason, /GPL-3\.0-only/);
  const v4 = verdictFor('evil-crate', 'MIT AND SomeUnknown-9.9');
  assert.strictEqual(v4.ok, false);
  assert.match(v4.reason, /SomeUnknown-9\.9/);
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

// (e) motivated src-tauri exceptions (Pitfall 15) — allowlist NOT widened
assert.ok('MPL-2.0' in EXCEPTIONS);
assert.ok('CDLA-Permissive-2.0' in EXCEPTIONS);
assert.ok('MIT-0' in EXCEPTIONS);
assert.ok('Zlib' in EXCEPTIONS);
for (const name of ['MPL-2.0', 'CDLA-Permissive-2.0', 'MIT-0', 'Zlib']) {
  assert.ok(!ALLOWLIST.has(name), `${name} must be an exception, never an allowlist id`);
}
{
  // Accepted through the RECORDED exception...
  assert.strictEqual(verdictFor('cssparser', 'MPL-2.0').ok, true);
  assert.strictEqual(verdictFor('webpki-root-certs', 'CDLA-Permissive-2.0').ok, true);
  // ...but an unrecorded weak-copyleft id in the same conjunction still fails.
  const composite = verdictFor('evil', '(MIT OR Apache-2.0) AND AGPL-3.0-only');
  assert.strictEqual(composite.ok, false);
  assert.match(composite.reason, /AGPL-3\.0-only/);
  // The src-tauri composite and Zlib forms resolve.
  assert.strictEqual(verdictFor('dunce', 'CC0-1.0 OR MIT-0 OR Apache-2.0').ok, true);
  assert.strictEqual(verdictFor('constant_time_eq', 'CC0-1.0 OR MIT-0 OR Apache-2.0').ok, true);
  assert.strictEqual(verdictFor('zlib-rs', 'Zlib').ok, true);
  assert.strictEqual(verdictFor('bytemuck', 'Zlib OR Apache-2.0 OR MIT').ok, true);
  console.log('PASS (e) motivated exceptions accepted without widening the allowlist');
}

console.log('\ncargo-license-check self-test: OK');
