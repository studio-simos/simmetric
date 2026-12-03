#!/usr/bin/env node
/**
 * scripts/verify-protocol-table.cjs
 *
 * Phase 136 (PUB-05-02) — protocol-table completeness check.
 *
 * Derives every `simmetric:*` literal from `packages/widget/src/` and asserts
 * each one appears in `docs/WIDGET.md`. This is the "don't hand-roll" gate
 * (research §"Don't Hand-Roll"): the source of truth is the codebase, not a
 * hand-maintained list, so the doc cannot drift from the code.
 *
 * Zero external dependencies — pure Node (fs/path). The original version
 * shelled out to ripgrep; the Docs Guard run on 2026-10-25 failed with
 * `rg: not found` on a runner image that does not ship it. Gate scripts must
 * not depend on a tool the environment happens to provide.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const WIDGET_SRC = path.join(REPO_ROOT, 'packages/widget/src');
const WIDGET_MD = path.join(REPO_ROOT, 'docs/WIDGET.md');

const LITERAL_RE = /simmetric:\w+/g;

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

/** Every distinct `simmetric:<word>` literal found under the widget source. */
function findLiterals(sourceDir) {
  const literals = new Set();
  for (const file of walk(sourceDir)) {
    let content;
    try {
      content = fs.readFileSync(file, 'utf8');
    } catch {
      continue; // unreadable/binary
    }
    for (const match of content.matchAll(LITERAL_RE)) literals.add(match[0]);
  }
  return Array.from(literals).sort();
}

function main() {
  if (!fs.existsSync(WIDGET_MD)) {
    console.error(`MISSING: docs/WIDGET.md not found at ${WIDGET_MD}`);
    process.exit(1);
  }
  if (!fs.existsSync(WIDGET_SRC)) {
    console.error(`MISSING: packages/widget/src not found at ${WIDGET_SRC}`);
    process.exit(1);
  }

  const literals = findLiterals(WIDGET_SRC);
  if (literals.length === 0) {
    console.error('FAIL: no simmetric:* literals found in packages/widget/src — the protocol table cannot be verified.');
    process.exit(1);
  }

  const widgetMd = fs.readFileSync(WIDGET_MD, 'utf8');
  const missing = literals.filter((literal) => !widgetMd.includes(literal));
  if (missing.length > 0) {
    console.error('Protocol table incomplete — missing from docs/WIDGET.md:');
    for (const literal of missing) console.error(`  MISSING: ${literal}`);
    console.error(`\n${missing.length} missing type(s); ${literals.length - missing.length}/${literals.length} verified.`);
    process.exit(1);
  }

  console.log(`Protocol table complete: ${literals.length} message types verified`);
}

if (require.main === module) main();
