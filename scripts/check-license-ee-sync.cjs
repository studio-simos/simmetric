#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Cross-repo master-copy gate for LICENSE_EE.md.
 *
 * The community repository carries the MASTER of the enterprise license
 * (docs/ENTERPRISE_PLUGIN.md, "the community copy is the master"). The
 * private plugin repository must ship it byte-for-byte — a divergent applied
 * license is how the 2026-11-30 audit found the enterprise copy describing a
 * non-existent JWT `modules` array while the schema has only `features`.
 *
 * Behaviour:
 *   - sibling checked out  → byte comparison; any difference exits 1 and
 *                            prints the first differing line + both hashes;
 *   - sibling absent       → loud skip, exit 0 (CI checkouts of the community
 *                            repo do not carry the private sibling).
 *
 * Run from either repository: this file is copied into the sibling
 * (`scripts/check-license-ee-sync.cjs`) with the master/sibling roles swapped.
 * Paths resolve relative to `__dirname`, so the script is location-independent.
 *
 * Plain-Node CJS Script Pattern: zero deps (node:fs / node:path / node:crypto),
 * `main()` returns the exit code, `module.exports` for testability.
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MASTER = path.resolve(__dirname, '..', 'LICENSE_EE.md');
const SIBLING = path.resolve(
  __dirname,
  '..',
  '..',
  'simmetric-enterprise',
  'LICENSE_EE.md'
);
const SIBLING_LABEL = path.join('..', 'simmetric-enterprise', 'LICENSE_EE.md');

/**
 * Compare two license buffers byte-for-byte.
 * @param {Buffer} masterBuf
 * @param {Buffer} siblingBuf
 * @returns {{ok: true} | {ok: false, line: number, master: string, sibling: string, masterHash: string, siblingHash: string}}
 */
function compare(masterBuf, siblingBuf) {
  if (masterBuf.equals(siblingBuf)) return { ok: true };

  const a = masterBuf.toString('utf8').split('\n');
  const b = siblingBuf.toString('utf8').split('\n');
  let line = 0;
  const max = Math.max(a.length, b.length);
  while (line < max && a[line] === b[line]) line++;

  return {
    ok: false,
    line: line + 1,
    master: a[line] === undefined ? '<EOF>' : a[line],
    sibling: b[line] === undefined ? '<EOF>' : b[line],
    masterHash: crypto.createHash('sha256').update(masterBuf).digest('hex'),
    siblingHash: crypto.createHash('sha256').update(siblingBuf).digest('hex'),
  };
}

/**
 * Verify the master exists and, when the sibling is checked out, that its copy
 * is byte-identical. Does NOT call `process.exit`.
 * @returns {number} 0 on match or skip, 1 on drift / unreadable master
 */
function main() {
  let masterBuf;
  try {
    masterBuf = fs.readFileSync(MASTER);
  } catch (e) {
    console.error('✗ cannot read the master LICENSE_EE.md — ' + e.message);
    return 1;
  }

  if (!fs.existsSync(SIBLING)) {
    console.log(
      '· LICENSE_EE.md sync: skipped — sibling not checked out at ' +
        SIBLING_LABEL +
        ' (the community copy is the master; this gate runs where both repos are present).'
    );
    return 0;
  }

  let siblingBuf;
  try {
    siblingBuf = fs.readFileSync(SIBLING);
  } catch (e) {
    console.error('✗ cannot read the sibling LICENSE_EE.md — ' + e.message);
    return 1;
  }

  const result = compare(masterBuf, siblingBuf);
  if (result.ok) {
    console.log('✓ LICENSE_EE.md sync: master and sibling copy are byte-identical');
    return 0;
  }

  console.error('✗ LICENSE_EE.md drift — the sibling copy is not byte-identical to the master.');
  console.error('  master : LICENSE_EE.md (sha256 ' + result.masterHash + ')');
  console.error('  sibling: ' + SIBLING_LABEL + ' (sha256 ' + result.siblingHash + ')');
  console.error('  first difference at line ' + result.line + ':');
  console.error('  master : ' + result.master);
  console.error('  sibling: ' + result.sibling);
  console.error(
    '  Fix: copy the community master over the sibling copy (the community repo is the master per docs/ENTERPRISE_PLUGIN.md).'
  );
  return 1;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = { compare, MASTER };
