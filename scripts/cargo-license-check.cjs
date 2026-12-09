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
 * PUB-03-02): runs `cargo metadata` on each Rust crate (packages/wasm-core,
 * packages/wasm-core-node and, since Phase 265 / TAURI-05, src-tauri), extracts
 * each CRATE's license field, and enforces the same core allowlist as the npm
 * gate. The native napi binding crate is included because it adds
 * napi/napi-build to the dependency tree; the Simmetric crates themselves
 * (`simmetric-wasm-core`, `simmetric-wasm-core-node`, `simmetric-chat`) are
 * project code and are skipped.
 *
 * SPDX parsing note: unlike the npm gate's EXACT string matching
 * (license-checker-rseidelsohn --onlyAllow), cargo license fields are SPDX
 * EXPRESSIONS ("MIT OR Apache-2.0", "(MIT OR Apache-2.0) AND Unicode-3.0").
 * Two normalizations run before parsing:
 *   1. `/`-separated forms (`MIT/Apache-2.0`, `Apache-2.0 / MIT`) mean a
 *      disjunction — normalize `/` to ` OR `.
 *   2. `WITH <exception>` (`Apache-2.0 WITH LLVM-exception`) is a grant of
 *      ADDITIONAL permissions on the same license id, not a separate license —
 *      strip the clause and evaluate the base id.
 * The expression is then read as an OR of AND-groups: a disjunction is
 * satisfied by ANY acceptable branch (the standard SPDX reading, and what the
 * npm gate already does for `(MIT OR GPL-3.0-or-later)`), while a conjunction
 * requires EVERY id to be allowlisted or excepted. A lone unknown id still
 * fails. The project's own crates (AGPL-3.0-or-later) are skipped — they are
 * the code under check, not a dependency.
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
  path.join(ROOT, 'src-tauri'),
];
const PROJECT_CRATES = new Set(['simmetric-wasm-core', 'simmetric-wasm-core-node', 'simmetric-chat']);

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
    'unicode-ident (and the ICU4X `icu_*`/`zerovec` family in the Tauri tree) —',
    '  Unicode Character Database terms (Unicode-3.0) alongside a permissive',
    '  MIT/Apache grant; permissive UCD terms, required by proc-macro2/syn.',
    '  Approved addendum (see file header).',
  ].join('\n'),
  'MPL-2.0': [
    'cssparser, cssparser-macros, dtoa-short, option-ext, selectors — Mozilla',
    '  Public License 2.0, a FILE-LEVEL weak copyleft. Used unmodified as',
    '  transitive dependencies of the Tauri/GTK stack; the MPL obligations',
    '  attach to the individual files and are satisfied by shipping the',
    '  unmodified crates.',
  ].join('\n'),
  'CDLA-Permissive-2.0': [
    'webpki-root-certs — Community Data License Agreement, Permissive 2.0 (a',
    '  permissive DATA license). Recorded for the optional Tauri updater tree',
    '  (tauri-plugin-updater); it is not present in the current shell resolve,',
    '  so the exception keeps the gate ready when the updater lands. Approved',
    '  addendum (see file header).',
  ].join('\n'),
  'MIT-0': [
    'constant_time_eq, dunce — the composite "CC0-1.0 OR MIT-0 OR Apache-2.0";',
    '  MIT-0 is the zero-clause MIT variant (public-domain-equivalent), and all',
    '  three branches are permissive.',
  ].join('\n'),
  'Zlib': [
    'foldhash, zlib-rs (and the "Zlib OR Apache-2.0 OR MIT" / "MIT OR Zlib OR',
    '  Apache-2.0" disjunctions) — the zlib license is OSI-approved and',
    '  permissive: no copyleft, no obligation beyond preserving the notice.',
  ].join('\n'),
};

/**
 * Normalize an SPDX license expression before splitting:
 *   - `/` between ids is a disjunction (`MIT/Apache-2.0` → `MIT OR Apache-2.0`)
 *   - `WITH <SPDX-exception>` grants extra permissions on the SAME license, so
 *     drop it (`Apache-2.0 WITH LLVM-exception` → `Apache-2.0`).
 */
function normalizeExpression(expr) {
  return expr.replace(/\s+WITH\s+[A-Za-z0-9.+-]+/gi, '').replace(/\//g, ' OR ');
}

/** Extract every license id token from an SPDX expression string. */
function licenseIds(expr) {
  return normalizeExpression(expr)
    .split(/\s+(?:OR|AND|WITH)\s+/i)
    .map((s) => s.trim().replace(/^[({]+|[)}]+$/g, '').trim())
    .filter(Boolean);
}

/** Split a normalized expression into its top-level OR branches (paren-aware). */
function splitTopLevelOr(expr) {
  const tokens = expr.match(/\(|\)|[^\s()]+/g) || [];
  const groups = [];
  let depth = 0;
  let current = '';
  for (const token of tokens) {
    if (token === '(') {
      depth += 1;
      current += ` ${token}`;
    } else if (token === ')') {
      depth = Math.max(0, depth - 1);
      current += ` ${token}`;
    } else if (depth === 0 && token.toUpperCase() === 'OR') {
      groups.push(current);
      current = '';
    } else {
      current += ` ${token}`;
    }
  }
  groups.push(current);
  return groups.map((group) => group.trim()).filter(Boolean);
}

/** A conjunction: every id must be allowlisted or explicitly excepted. */
function evaluateAndGroup(ids) {
  const bad = ids.filter((id) => !ALLOWLIST.has(id) && !(id in EXCEPTIONS));
  const excepted = ids.filter((id) => id in EXCEPTIONS);
  return { ok: bad.length === 0, bad, excepted };
}

/** Pure helper (exported for the self-test): verdict for one crate. */
function verdictFor(name, licenseExpr) {
  if (!licenseExpr) return { ok: false, reason: 'missing license field' };
  const groups = splitTopLevelOr(normalizeExpression(licenseExpr));
  const results = groups.map((group) => evaluateAndGroup(licenseIds(group)));
  const accepted = results.find((result) => result.ok);
  if (accepted) return { ok: true, excepted: [...new Set(accepted.excepted)] };
  const bad = [...new Set(results.flatMap((result) => result.bad))];
  return { ok: false, reason: `non-allowlisted: ${bad.join(', ')}` };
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
        // The Tauri dependency graph serialises past the 1 MiB default.
        maxBuffer: 64 * 1024 * 1024,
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

module.exports = {
  licenseIds,
  verdictFor,
  normalizeExpression,
  splitTopLevelOr,
  ALLOWLIST,
  EXCEPTIONS,
};
