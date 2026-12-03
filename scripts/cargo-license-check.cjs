#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/cargo-license-check.cjs
 *
 * Cargo (Rust) counterpart of scripts/license-policy-check.cjs (Phase 134 /
 * PUB-03-02): runs `cargo metadata` on each Rust crate (packages/wasm-core
 * and packages/wasm-core-node), extracts each CRATE's license field, and
 * enforces the same core allowlist as the npm gate. The native napi binding
 * crate is included because it adds napi/napi-build to the dependency tree;
 * the two Simmetric crates themselves are project code and are skipped.
 *
 * SPDX parsing note: unlike the npm gate's EXACT string matching
 * (license-checker-rseidelsohn --onlyAllow), cargo license fields are SPDX
 * EXPRESSIONS ("MIT OR Apache-2.0", "(MIT OR Apache-2.0) AND Unicode-3.0").
 * An expression is accepted when EVERY license id inside it is allowlisted
 * (OR/AND both resolve to an allowlisted branch for the ids present). The
 * project's own crate (AGPL-3.0-or-later) is skipped — it is the code under
 * check, not a dependency.
 *
 * Documented exception (mirrors the COPY_VERDICTS pattern in
 * scripts/license-policy-check.cjs):
 *   unicode-ident — "(MIT OR Apache-2.0) AND Unicode-3.0". The Unicode
 *   Character Database terms (Unicode-3.0) are the same license family the
 *   Unicode Consortium uses for its data; they are permissive and
 *   GPL-incompatible-but-copyleft-free for code distribution, and the crate
 *   is a compile-time identifier table required by proc-macro2/syn. APPROVED
 *   addendum, recorded here like the npm COPY_VERDICTS entries: no silent
 *   passes (D-05).
 *
 * Usage: node scripts/cargo-license-check.cjs
 * Exit 0 = every dependency crate license resolves to the allowlist
 * (or the documented exception) · Exit 1 = at least one crate is outside.
 */

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CRATE_DIRS = [
  path.join(ROOT, 'packages', 'wasm-core'),
  path.join(ROOT, 'packages', 'wasm-core-node'),
];
const PROJECT_CRATES = new Set(['simmetric-wasm-core', 'simmetric-wasm-core-node']);

// Core allowlist (D-02) — the same 8 licenses as the npm gate.
const ALLOWLIST = new Set([
  'MIT',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  '0BSD',
  'CC0-1.0',
  'Unlicense',
]);

// Approved addenda: license ids NOT in the core allowlist that are explicitly
// accepted, each with the crate(s) they apply to and the reason (D-05: no
// silent passes — every non-standard id is recorded here, like COPY_VERDICTS).
const EXCEPTIONS = {
  'Unicode-3.0': [
    'unicode-ident — Unicode Character Database terms (Unicode-3.0) alongside',
    '  its MIT OR Apache-2.0 grant; permissive UCD terms, required by',
    '  proc-macro2/syn. Approved addendum (see file header).',
  ].join('\n'),
};

/** Extract every license id token from an SPDX expression string. */
function licenseIds(expr) {
  return expr
    .split(/\s+(?:OR|AND|WITH)\s+/i)
    .map((s) => s.trim().replace(/^[({]+|[)}]+$/g, '').trim())
    .filter(Boolean);
}

/** Pure helper (exported for the self-test): verdict for one crate. */
function verdictFor(name, licenseExpr) {
  if (!licenseExpr) return { ok: false, reason: 'missing license field' };
  const ids = licenseIds(licenseExpr);
  const bad = ids.filter((id) => !ALLOWLIST.has(id) && !(id in EXCEPTIONS));
  if (bad.length) return { ok: false, reason: `non-allowlisted: ${bad.join(', ')}` };
  const excepted = ids.filter((id) => id in EXCEPTIONS);
  return { ok: true, excepted };
}

function main() {
  // Aggregate both crate trees; the shared wasm-core dependencies appear in
  // each metadata run, so dedupe by name@version.
  const byKey = new Map();
  for (const crateDir of CRATE_DIRS) {
    let metadata;
    try {
      metadata = execFileSync('cargo', ['metadata', '--format-version', '1'], {
        cwd: crateDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      console.error(
        `✗ cargo metadata failed in ${path.relative(ROOT, crateDir)} — is the Rust toolchain on PATH?`,
      );
      console.error(String(e.stderr || e.message));
      process.exit(1);
    }
    for (const crate of JSON.parse(metadata).packages) {
      if (PROJECT_CRATES.has(crate.name)) continue;
      byKey.set(`${crate.name}@${crate.version}`, crate);
    }
  }
  const crates = [...byKey.values()];

  let failed = false;
  const rows = [];
  for (const crate of crates) {
    const v = verdictFor(crate.name, crate.license);
    rows.push({ name: crate.name, version: crate.version, license: crate.license || '(none)', ...v });
    if (!v.ok) failed = true;
  }

  for (const r of rows.sort((a, b) => a.name.localeCompare(b.name))) {
    const mark = r.ok ? '✓' : '✗';
    const note = r.excepted && r.excepted.length ? ` (exception: ${r.excepted.join(', ')})` : '';
    const line = `${mark} ${r.name}@${r.version} — ${r.license}${note}`;
    if (r.ok) console.log(line);
    else console.error(`${line} — ${r.reason}`);
  }

  if (failed) {
    console.error('\nCargo license gate: FAIL');
    console.error('Non-allowlisted crate license(s) found. Allowed core set: ' + [...ALLOWLIST].join(', '));
    console.error('Approved exceptions: ' + Object.keys(EXCEPTIONS).join(', ') + ' — see the file header (COPY_VERDICTS-style record).');
    process.exit(1);
  }
  console.log(`\nCargo license gate: PASS (${rows.length} dependency crates)`);
}

if (require.main === module) main();

module.exports = { licenseIds, verdictFor, ALLOWLIST, EXCEPTIONS };
