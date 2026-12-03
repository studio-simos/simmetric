#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/check-windows-ledger.cjs.
 *
 * (a) the real ledger is consistent;
 * (b) a counter that disagrees with the rows is detected;
 * (c) a fresh `fixed` row with no reason / no resolved_at is detected;
 * (d) a resolved_at that precedes recorded_at is detected;
 * (e) an open row carrying resolved_at is detected;
 * (f) the grandfather list only silences pre-existing rows.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const gate = path.join(__dirname, 'check-windows-ledger.cjs');
const { validateLedger } = require(gate);
const LEDGER = path.join(__dirname, '..', '.planning', 'WINDOWS.md');

const header = (counts) => `---
schema_version: 1
open_count: ${counts.open}
waived_count: ${counts.waived}
fixed_count: ${counts.fixed}
total_count: ${counts.open + counts.waived + counts.fixed}
last_updated: 2026-10-25T00:00:00.000Z
---

# Broken Windows Ledger

| id | phase | kind | file | line | description | status | reason | recorded_at | resolved_at |
|----|-------|------|------|------|-------------|--------|--------|-------------|-------------|
`;

const row = (id, status, reason, recorded, resolved, description = 'desc') =>
  `| ${id} | quick | deviation | packages/x.ts |  | ${description} | ${status} | ${reason} | ${recorded} | ${resolved} |\n`;

// (a) real-repo run — skipped in the publication tree, where prepare-public-release.cjs
// excludes `.planning/`. The pure-function cases below still run everywhere.
if (fs.existsSync(LEDGER)) {
  const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
  assert.match(stdout, /windows ledger: \d+ rows consistent/);
  console.log('PASS (a) real-repo ledger is consistent: ' + stdout.trim());
} else {
  console.log('SKIP (a) .planning/WINDOWS.md is not part of the publication tree');
}

// (b) counter drift
{
  const text = header({ open: 0, waived: 0, fixed: 2 }) + row(1, 'fixed', 'ok', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z');
  const { errors } = validateLedger(text);
  assert(errors.some((e) => /total_count=2 but 1 rows/.test(e)), errors.join('\n'));
  console.log('PASS (b) counter drift detected');
}

// (c) fresh fixed row without reason / resolved_at
{
  const text =
    header({ open: 0, waived: 0, fixed: 1 }) + row(99, 'fixed', '', '2026-01-01T00:00:00Z', '');
  const { errors } = validateLedger(text);
  assert(errors.some((e) => /#99: fixed row has no resolved_at/.test(e)), errors.join('\n'));
  assert(errors.some((e) => /#99: fixed row has an empty reason/.test(e)), errors.join('\n'));
  console.log('PASS (c) evidence-less close detected');
}

// (d) resolved before recorded
{
  const text =
    header({ open: 0, waived: 1, fixed: 0 }) +
    row(99, 'waived', 'reason', '2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z');
  const { errors } = validateLedger(text);
  assert(errors.some((e) => /#99: resolved_at .* precedes recorded_at/.test(e)), errors.join('\n'));
  console.log('PASS (d) timestamp inversion detected');
}

// (e) open row with resolved_at
{
  const text = header({ open: 1, waived: 0, fixed: 0 }) + row(99, 'open', '', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z');
  const { errors } = validateLedger(text);
  assert(errors.some((e) => /#99: open row carries resolved_at/.test(e)), errors.join('\n'));
  console.log('PASS (e) open row with resolved_at detected');
}

// (f) grandfather list is row-scoped, not global
{
  const text =
    header({ open: 0, waived: 0, fixed: 2 }) +
    row(1, 'fixed', '', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z') +
    row(99, 'fixed', '', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z');
  const { errors } = validateLedger(text);
  assert(!errors.some((e) => /#1:/.test(e)), 'grandfathered row 1 must not fail');
  assert(errors.some((e) => /#99: .*empty reason/.test(e)), 'row 99 must fail');
  console.log('PASS (f) grandfather list is row-scoped');
}

console.log('\ncheck-windows-ledger self-test: OK');
