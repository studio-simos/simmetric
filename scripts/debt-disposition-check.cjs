#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/debt-disposition-check.cjs
 *
 * Zero-dependency gate for a phase code-review disposition ledger (e.g. the
 * Phase 266 `266-REVIEW-DISPOSITION.md`). The ledger is written by hand; this
 * gate keeps it honest after a closure pass (Phase 267 D-04: no advisory may
 * stay implicitly open). It enforces the mechanical invariants:
 *
 *   1. no finding row is `open`;
 *   2. the frontmatter `open:` counter equals the number of `open` rows;
 *   3. `total:` equals the number of parsed rows;
 *   4. every non-open row carries a non-empty source note, and (except for the
 *      pre-existing fixed rows listed below) a dated note (YYYY-MM-DD).
 *
 * `CR-01` / `CR-02` were already `fixed` before the Phase 267 closure pass and
 * cite the fixing commit instead of a date; they are exempt from the date
 * requirement only (their source note is still required). This mirrors the
 * grandfathered-row pattern in `check-windows-ledger.cjs`: exempt a row only
 * because it PREDATES the gate, never to silence a fresh flip.
 *
 * Usage: node scripts/debt-disposition-check.cjs [path]
 * Exit 0 = consistent · Exit 1 = violations.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_LEDGER = path.join(
  REPO_ROOT,
  '.planning',
  'milestones',
  'v0.39-phases',
  '266-coolify-readiness-pin-e-release',
  '266-REVIEW-DISPOSITION.md',
);

const DISPOSITIONS = new Set(['open', 'fixed', 'skipped', 'deferred']);

// Fixed BEFORE this gate existed: the source names the fixing commit, not a
// date. Still requires a non-empty source note.
const PRE_EXISTING_FIXED = new Set(['CR-01', 'CR-02']);

const ROW_RE =
  /^\|\s*([A-Za-z]+-\d+)\s*\|\s*(critical|warning|info)\s*\|\s*(open|fixed|skipped|deferred)\s*\|\s*(.*?)\s*\|\s*$/;
const DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/;

function parseFrontmatter(text) {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const body = match[1];
  const open = body.match(/^open:\s*(\d+)\s*$/m);
  const total = body.match(/^total:\s*(\d+)\s*$/m);
  return {
    open: open ? Number(open[1]) : null,
    total: total ? Number(total[1]) : null,
  };
}

function parseRows(text) {
  const rows = [];
  for (const line of text.split('\n')) {
    const m = line.match(ROW_RE);
    if (!m) continue;
    rows.push({
      id: m[1],
      severity: m[2],
      disposition: m[3],
      source: m[4].trim(),
    });
  }
  return rows;
}

/**
 * Validate a disposition ledger body. Pure — no filesystem access.
 * @param {string} text markdown ledger contents
 * @returns {{ ok: boolean, errors: string[], counters: object|null, rows: object[] }}
 */
function validateDisposition(text) {
  const errors = [];
  const counters = parseFrontmatter(text);
  const rows = parseRows(text);

  if (!counters) {
    errors.push('no YAML frontmatter block found');
  } else {
    if (counters.open === null) errors.push('frontmatter has no `open:` counter');
    if (counters.total === null) errors.push('frontmatter has no `total:` counter');
  }

  if (rows.length === 0) {
    errors.push('no disposition rows parsed — table format changed?');
  }

  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.id)) errors.push(`${row.id}: duplicate row`);
    seen.add(row.id);
    if (!DISPOSITIONS.has(row.disposition)) {
      errors.push(`${row.id}: unknown disposition "${row.disposition}"`);
    }
  }

  if (counters && counters.total !== null && counters.total !== rows.length) {
    errors.push(`total=${counters.total} but ${rows.length} rows found`);
  }

  const openRows = rows.filter((row) => row.disposition === 'open');
  for (const row of openRows) {
    errors.push(`${row.id}: still open — no advisory may remain implicitly open`);
  }

  if (counters && counters.open !== null && counters.open !== openRows.length) {
    errors.push(
      `open=${counters.open} but ${openRows.length} open row(s) found`,
    );
  }

  for (const row of rows) {
    if (row.disposition === 'open') continue;
    if (!row.source) {
      errors.push(`${row.id}: ${row.disposition} row has an empty source note`);
      continue;
    }
    if (!PRE_EXISTING_FIXED.has(row.id) && !DATE_RE.test(row.source)) {
      errors.push(`${row.id}: ${row.disposition} row needs a dated source note (YYYY-MM-DD)`);
    }
  }

  return { ok: errors.length === 0, errors, counters, rows };
}

function main() {
  const explicitPath = process.argv[2];
  const ledgerPath = explicitPath ? path.resolve(explicitPath) : DEFAULT_LEDGER;
  if (!fs.existsSync(ledgerPath)) {
    console.error(`✗ ${ledgerPath}: disposition ledger not found`);
    return 1;
  }
  const text = fs.readFileSync(ledgerPath, 'utf8');
  const { ok, errors, counters, rows } = validateDisposition(text);
  if (!ok) {
    console.error(
      `✗ ${path.relative(REPO_ROOT, ledgerPath)} — ${errors.length} violation(s):`,
    );
    for (const error of errors) console.error(`  ${error}`);
    return 1;
  }
  console.log(
    `✓ disposition ledger: ${rows.length} findings, ${counters ? counters.open : 0} open ` +
      `(all closed with a dated source note)`,
  );
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = { validateDisposition };
