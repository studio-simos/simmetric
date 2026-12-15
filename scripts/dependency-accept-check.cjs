#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/dependency-accept-check.cjs
 *
 * Gate for the advisory disposition register in `docs/DEPENDENCIES.md`.
 *
 * 2026-12-13 (Phase 267, DEBT-06, D-05): the three moderate Dependabot
 * advisories were one dev-only `css-what@6.2.2` chain rooted in the widget
 * build tooling; the register recorded a dated accept because the patched
 * 8.1.0 is ESM-only.
 * 2026-12-15: the accept was superseded — `pnpm-workspace.yaml` overrides
 * `css-what` to 8.1.0 (Node >= 26 native `require(esm)`, unchanged export
 * surface), CI is green and the alerts are closed. There are currently no
 * accepted advisories; the resolved entry stays in the register as the audit
 * trail.
 *
 * That record is only durable if something fails when it disappears. This gate
 * asserts, inside the `## Accepted advisories` section:
 *
 *   1. a dated entry (YYYY-MM-DD) exists;
 *   2. the register names `css-what`;
 *   3. all three GHSA advisories are listed;
 *   4. the register carries the upstream unlock condition.
 *
 * Zero dependencies. The companion self-test reads the real doc, so
 * `scripts/run-script-selftests.cjs` — and therefore `pnpm check:scripts` in CI
 * and in `check:push` — fails on drift.
 *
 * Usage: node scripts/dependency-accept-check.cjs [path]
 * Exit 0 = the advisory register is intact · Exit 1 = a required element is missing.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_DOC = path.join(REPO_ROOT, 'docs', 'DEPENDENCIES.md');

const REQUIRED_GHSA = [
  'GHSA-4x64-245j-54h4',
  'GHSA-2xp8-p559-r942',
  'GHSA-9j36-46c5-8qff',
];
const REQUIRED_PACKAGE = 'css-what';
const DATE_RE = /\b20\d{2}-\d{2}-\d{2}\b/;
const UNLOCK_RE = /\bunlock\b/i;
const SECTION_HEADING_RE = /^##\s+Accepted advisories\s*$/;
const TOP_LEVEL_HEADING_RE = /^##\s+/;

/**
 * Return the body of the `## Accepted advisories` section (heading excluded),
 * or `null` when the heading is absent. The section ends at the next top-level
 * `## ` heading or at end of file.
 */
function extractSection(text) {
  const lines = String(text == null ? '' : text).split('\n');
  let start = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (SECTION_HEADING_RE.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (TOP_LEVEL_HEADING_RE.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}

/** Validate the accept register. Returns `{ errors: string[] }`. */
function checkAccept(docText) {
  const errors = [];
  const section = extractSection(docText);
  if (section === null) {
    errors.push('no "## Accepted advisories" section in the document');
    return { errors };
  }
  if (!DATE_RE.test(section)) {
    errors.push('the advisory register has no dated entry (expected YYYY-MM-DD)');
  }
  if (!section.includes(REQUIRED_PACKAGE)) {
    errors.push(`the advisory register does not name ${REQUIRED_PACKAGE}`);
  }
  for (const ghsa of REQUIRED_GHSA) {
    if (!section.includes(ghsa)) {
      errors.push(`the advisory register does not list ${ghsa}`);
    }
  }
  if (!UNLOCK_RE.test(section)) {
    errors.push('the advisory register has no unlock condition');
  }
  return { errors };
}

function main() {
  const explicitPath = process.argv[2];
  const docPath = explicitPath ? path.resolve(explicitPath) : DEFAULT_DOC;
  const shown = path.relative(REPO_ROOT, docPath) || docPath;
  if (!fs.existsSync(docPath)) {
    console.error(`✗ dependency accept: ${shown} not found`);
    return 1;
  }
  const { errors } = checkAccept(fs.readFileSync(docPath, 'utf8'));
  if (errors.length) {
    console.error(`✗ dependency accept: ${shown} — ${errors.length} missing element(s):`);
    for (const error of errors) console.error(`  ${error}`);
    return 1;
  }
  console.log(
    '✓ dependency accept: dated css-what disposition, 3 GHSA ids and unlock condition present'
  );
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = { checkAccept, extractSection, REQUIRED_GHSA };
