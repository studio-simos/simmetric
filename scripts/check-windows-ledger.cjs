#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/check-windows-ledger.cjs
 *
 * Consistency gate for `.planning/WINDOWS.md` (the Broken Windows ledger).
 *
 * The ledger is written by `gsd-tools windows <verb>` and by hand; nothing
 * validates it. On 2026-10-25 the sweep found `#36` marked `fixed` with no
 * evidence, contradicting four phase notes that say it must stay `open` until
 * an owner-gated run lands — a bookkeeping flip no check could catch. This
 * gate covers the mechanical invariants:
 *
 *   1. frontmatter counters match the table rows;
 *   2. every `fixed` / `waived` row carries a `resolved_at`;
 *   3. `resolved_at >= recorded_at`;
 *   4. every timestamp parses as ISO-8601.
 *
 * Pre-existing rows that violate (2) or (3) are listed in GRANDFATHERED with
 * the reason they are exempt. A new violation fails the gate: add an entry
 * only when the row predates the gate, never to silence a fresh flip.
 *
 * Zero dependencies. Runs in CI without install.
 *
 * Usage: node scripts/check-windows-ledger.cjs [path]
 * Exit 0 = consistent · Exit 1 = violations.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_LEDGER = path.join(REPO_ROOT, '.planning', 'WINDOWS.md');

// Rows written before this gate existed. `emptyReason`: closed without a reason
// column (the remedy lives in the description). `resolvedBeforeRecorded`: #16
// was recorded and closed inside the same session with clock ordering that
// does not reflect the real sequence; the row is closed and verified.
const GRANDFATHERED = {
  emptyReason: new Set([1, 16, 45, 46]),
  closedWithoutResolution: new Set(),
  resolvedBeforeRecorded: new Set([16]),
};

const ROW_RE =
  /^\|\s*(\d+)\s*\|([\s\S]*)\|\s*(open|fixed|waived)\s*\|\s*([\s\S]*?)\s*\|\s*([0-9T:.+\-Z]*)\s*\|\s*([0-9T:.+\-Z]*)\s*\|\s*$/;

function parseLedger(text) {
  const counters = {};
  const rows = [];
  for (const line of text.split('\n')) {
    const counter = line.match(/^(open_count|waived_count|fixed_count|total_count):\s*(\d+)\s*$/);
    if (counter) counters[counter[1]] = Number(counter[2]);
    const row = line.match(ROW_RE);
    if (row) {
      rows.push({
        id: Number(row[1]),
        status: row[3],
        reason: row[4].trim(),
        recordedAt: row[5].trim(),
        resolvedAt: row[6].trim(),
      });
    }
  }
  return { counters, rows };
}

function isIso(value) {
  return Boolean(value) && !Number.isNaN(Date.parse(value));
}

function validateLedger(text, options = {}) {
  const grandfathered = options.grandfathered || GRANDFATHERED;
  const { counters, rows } = parseLedger(text);
  const errors = [];

  const actual = { open: 0, fixed: 0, waived: 0 };
  for (const row of rows) actual[row.status] += 1;

  if (!rows.length) errors.push('no ledger rows parsed — table format changed?');
  if (counters.total_count !== rows.length) {
    errors.push(`total_count=${counters.total_count} but ${rows.length} rows found`);
  }
  for (const status of ['open', 'fixed', 'waived']) {
    const declared = counters[`${status}_count`];
    if (declared !== actual[status]) {
      errors.push(`${status}_count=${declared} but ${actual[status]} ${status} rows found`);
    }
  }

  for (const row of rows) {
    if (!isIso(row.recordedAt)) {
      errors.push(`#${row.id}: recorded_at is not a valid ISO timestamp (${row.recordedAt || 'empty'})`);
    }
    if (row.status === 'open') {
      if (row.resolvedAt) errors.push(`#${row.id}: open row carries resolved_at (${row.resolvedAt})`);
      continue;
    }
    if (!row.resolvedAt && !grandfathered.closedWithoutResolution.has(row.id)) {
      errors.push(`#${row.id}: ${row.status} row has no resolved_at`);
    }
    if (!row.reason && !grandfathered.emptyReason.has(row.id)) {
      errors.push(`#${row.id}: ${row.status} row has an empty reason (record WHY it is closed)`);
    }
    if (!row.resolvedAt) continue;
    if (!isIso(row.resolvedAt)) {
      errors.push(`#${row.id}: resolved_at is not a valid ISO timestamp (${row.resolvedAt})`);
      continue;
    }
    if (isIso(row.recordedAt) && Date.parse(row.resolvedAt) < Date.parse(row.recordedAt)) {
      if (!grandfathered.resolvedBeforeRecorded.has(row.id)) {
        errors.push(`#${row.id}: resolved_at (${row.resolvedAt}) precedes recorded_at (${row.recordedAt})`);
      }
    }
  }

  return { errors, counters, rows, actual };
}

function main() {
  const explicitPath = process.argv[2];
  const ledgerPath = explicitPath ? path.resolve(explicitPath) : DEFAULT_LEDGER;
  if (!fs.existsSync(ledgerPath)) {
    // `.planning/` is excluded from the publication snapshot, where this gate
    // is also invoked by the Docs Guard. An absent DEFAULT ledger is a loud
    // skip; an explicitly named path that does not exist is still an error.
    if (!explicitPath) {
      console.log(
        `· windows ledger: skipped — ${path.relative(REPO_ROOT, ledgerPath)} is not part of the publication tree.`
      );
      return 0;
    }
    console.error(`✗ ${ledgerPath}: ledger not found`);
    return 1;
  }
  const text = fs.readFileSync(ledgerPath, 'utf8');
  const { errors, counters, rows } = validateLedger(text);
  if (errors.length) {
    console.error(`✗ ${path.relative(REPO_ROOT, ledgerPath)} — ${errors.length} violation(s):`);
    for (const error of errors) console.error(`  ${error}`);
    return 1;
  }
  console.log(
    `✓ windows ledger: ${rows.length} rows consistent ` +
      `(open ${counters.open_count}, waived ${counters.waived_count}, fixed ${counters.fixed_count})`
  );
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = { validateLedger };
