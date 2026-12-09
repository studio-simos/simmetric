#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/coolify-upstream-guard.cjs
 *
 * INVARIANT (Phase 266, COOL-04 / D-10): no automation in this repository
 * opens a pull request against the Coolify upstream or pushes to it. The HART
 * policy already forbids the agent from running `git push`; this gate makes
 * the promise machine-checkable on the surfaces a workflow can actually
 * execute.
 *
 * Scan set — executable surfaces only:
 *   `.github/workflows/`  CI definitions run by GitHub
 *   `scripts/`            repository scripts and the release helpers
 *
 * Documents are deliberately OUT of scope: `docs/` may cite the official
 * Coolify URLs, the upstream repository name and the contribution guide. The
 * gate governs code that runs, not prose that explains.
 *
 * Forbidden literals (FULL literals, first match per line):
 *   `coollabsio`      the upstream GitHub organisation
 *   `gh pr create`    opens a PR
 *   `gh repo fork`    forks a repository
 *
 * A generic `git push` is ALLOWED by design: `scripts/sync-public-release.cjs`
 * and `scripts/replay-public-history.cjs` push to OUR public repository, not
 * to the upstream (Pitfall 7 in 266-RESEARCH.md).
 *
 * Fail-closed rules:
 *   - `git ls-files` failing is a named error and exit 1.
 *   - `scanned === 0` is exit 1: a gate that scans nothing must not pass.
 *   - only the gate and its self-test are skipped/allowlisted, each with a
 *     reason; there is no glob and no directory-wide allowlist.
 *
 * Usage: node scripts/coolify-upstream-guard.cjs
 * Exit 0 = no upstream reference outside the allowlist · Exit 1 = violation(s).
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/** Closed literal list. `git push` is intentionally absent (Pitfall 7). */
const FORBIDDEN = ['coollabsio', 'gh pr create', 'gh repo fork'];

/** The two executable surfaces this gate governs. Documents are out of scope. */
const SCAN_PREFIXES = ['.github/workflows/', 'scripts/'];

/**
 * Structural skips — the files that carry the literals by design and must
 * never be scanned. Every entry also appears in ALLOWLIST_FILES with a reason.
 */
const SKIP_PREFIXES = [
  'scripts/coolify-upstream-guard.cjs', // the gate itself
  'scripts/coolify-upstream-guard.test.cjs', // the self-test fixtures
];

/**
 * Per-file allowlist: tracked files that legitimately carry a forbidden
 * literal. Baseline verified by 266-RESEARCH.md: zero occurrences in
 * `.github/workflows/` and `scripts/` today, so the allowlist holds only the
 * gate and its test. Every entry carries a non-empty reason; a new entry is a
 * conscious, reviewable policy decision.
 */
const ALLOWLIST_FILES = {
  'scripts/coolify-upstream-guard.cjs':
    'the gate itself carries the forbidden literals by design (FORBIDDEN and its documentation)',
  'scripts/coolify-upstream-guard.test.cjs':
    'the self-test fixtures carry the forbidden literals by design (they prove the detector fires)',
};

const TEXT_EXT =
  /\.(c|m|j|t)sx?$|\.md$|\.ya?ml$|\.json$|\.cjs$|\.mjs$|\.sql$|\.txt$|\.snap$|\.html$|\.css$|\.svg$|\.toml$|\.sh$|\.bash$/i;
const BINARY_EXT =
  /\.(png|jpe?g|gif|ico|webp|woff2?|ttf|otf|eot|pdf|zip|gz|tgz|wav|mp3|mp4|wasm|node|traineddata)$/i;

/**
 * Pure scan (self-testable): counts as a violation any occurrence of a
 * forbidden literal in a tracked text file under one of the scan prefixes
 * that is neither structurally skipped nor allowlisted.
 * @returns {{violations: Array<{file: string, line: number, pattern: string, text: string}>, scanned: number}}
 */
function scanFiles(rootDir, files) {
  const violations = [];
  let scanned = 0;
  for (const rel of files) {
    const norm = rel.replace(/\\/g, '/');
    if (!SCAN_PREFIXES.some((prefix) => norm.startsWith(prefix))) continue;
    if (SKIP_PREFIXES.some((prefix) => norm.startsWith(prefix))) continue;
    if (Object.prototype.hasOwnProperty.call(ALLOWLIST_FILES, norm)) continue;
    if (!TEXT_EXT.test(norm) || BINARY_EXT.test(norm)) continue;

    let content;
    try {
      content = fs.readFileSync(path.resolve(rootDir, rel), 'utf8');
    } catch {
      continue;
    }
    scanned++;
    content.split('\n').forEach((lineText, idx) => {
      for (const pattern of FORBIDDEN) {
        if (lineText.includes(pattern)) {
          violations.push({
            file: norm,
            line: idx + 1,
            pattern,
            text: lineText.trim().slice(0, 200),
          });
          break; // first forbidden literal per line is enough
        }
      }
    });
  }
  return { violations, scanned };
}

function main() {
  const root = path.resolve(__dirname, '..');
  let files;
  try {
    files = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    console.error('✗ coolify upstream guard: `git ls-files` failed — run inside the repo work tree');
    process.exit(1);
  }

  const { violations, scanned } = scanFiles(root, files);

  if (scanned === 0) {
    console.error('✗ coolify upstream guard: scanned 0 tracked text files — refusing to pass vacuously');
    process.exit(1);
  }

  if (violations.length > 0) {
    console.error(`✗ coolify upstream violation(s): ${violations.length} (scanned ${scanned} tracked text files)`);
    for (const v of violations.slice(0, 60)) {
      console.error(`   ${v.file}:${v.line}: ${v.pattern} → ${v.text.slice(0, 140)}`);
    }
    if (violations.length > 60) console.error(`   … and ${violations.length - 60} more`);
    console.error('   Intentional? → extend ALLOWLIST_FILES in scripts/coolify-upstream-guard.cjs WITH A REASON.');
    process.exit(1);
  }

  console.log(`✓ coolify upstream guard: ${scanned} tracked files scanned, 0 upstream references`);
}

module.exports = {
  FORBIDDEN,
  SCAN_PREFIXES,
  SKIP_PREFIXES,
  ALLOWLIST_FILES,
  scanFiles,
  main,
};

if (require.main === module) main();
