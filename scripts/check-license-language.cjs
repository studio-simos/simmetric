#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/check-license-language.cjs
 *
 * Gate: user-facing docs must not present `Apache-2.0` as the project's own
 * license (the project is AGPL-3.0-or-later, per docs/LICENSE_DECISION.md).
 *
 * Replaces the inline ripgrep step that used to live in ci.yml. That step
 * silently PASSED when `rg` was absent (`if rg ...; then fail; fi` sees exit
 * 127 as "no match") — a gate that disappears with the tool is worse than no
 * gate. Zero dependencies, same file set and exclusions as the original.
 *
 * Excluded files legitimately mention Apache-2.0 for DEPENDENCIES
 * (LICENSE_AUDIT.md, COPY_VERDICTS.md, THIRD_PARTY_NOTICES.md) or in
 * historical/decision context (LICENSE_DECISION.md, ENTERPRISE_LICENSE_TERMS.md,
 * ENTERPRISE_PLUGIN.md, ARCHITECTURE.md).
 *
 * Usage: node scripts/check-license-language.cjs
 * Exit 0 = clean · Exit 1 = stale reference found.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SCAN_ROOTS = ['docs', 'README.md', 'CONTRIBUTING.md'];
const EXCLUDES = new Set([
  'docs/LICENSE_AUDIT.md',
  'docs/COPY_VERDICTS.md',
  'docs/LICENSE_JUSTIFICATIONS.md',
  'docs/LICENSE_DECISION.md',
  'docs/ENTERPRISE_LICENSE_TERMS.md',
  'docs/ENTERPRISE_PLUGIN.md',
  'docs/ARCHITECTURE.md',
]);
const STALE_RE = /Apache-2\.0/g;

function walk(dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, files);
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

function listFiles() {
  const files = [];
  for (const root of SCAN_ROOTS) {
    const abs = path.join(REPO_ROOT, root);
    if (!fs.existsSync(abs)) continue;
    if (fs.statSync(abs).isDirectory()) walk(abs, files);
    else files.push(abs);
  }
  return files;
}

/** Pure helper (exported for the self-test): matches in one file's content. */
function findStaleReferences(relPath, content) {
  if (EXCLUDES.has(relPath)) return [];
  const hits = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    STALE_RE.lastIndex = 0;
    if (STALE_RE.test(lines[i])) hits.push({ file: relPath, line: i + 1 });
  }
  return hits;
}

function main() {
  const hits = [];
  for (const abs of listFiles()) {
    const rel = path.relative(REPO_ROOT, abs).split(path.sep).join('/');
    let content;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    if (content.includes('\u0000')) continue; // binary
    hits.push(...findStaleReferences(rel, content));
  }

  if (hits.length) {
    console.error('✗ stale old-permissive-license reference in user-facing docs (project license is AGPL-3.0):');
    for (const hit of hits) console.error(`  ${hit.file}:${hit.line}`);
    process.exit(1);
  }
  console.log('✓ license language gate: no stale old-permissive references in user-facing docs');
}

if (require.main === module) main();

module.exports = { findStaleReferences, EXCLUDES };
