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
 * Scan set — executable surfaces only, matched EXACTLY (no prefix allowlist):
 *   `.github/workflows/`  CI definitions run by GitHub
 *   `.github/actions/`    composite actions run by those workflows
 *   `scripts/`            repository scripts and the release helpers
 *   `e2e/`                browser suites CI runs
 *   `packages/<pkg>/scripts/`  build, freshness and release helpers per package
 *   `package.json`        script bodies executed by pnpm (any workspace depth)
 *   `turbo.json`          task graph the package scripts run through (any depth)
 *   `pnpm-workspace.yaml` workspace definition
 *
 * Documents are deliberately OUT of scope: `docs/` may cite the official
 * Coolify URLs, the upstream repository name and the contribution guide. The
 * gate governs code that runs, not prose that explains. Docker entrypoints are
 * also out of scope: the images carry no repository credentials and no
 * release automation.
 *
 * Forbidden patterns are case-insensitive and cover the documented verbs plus
 * their alternate spellings and the REST equivalents:
 *   `coollabsio`                       the upstream GitHub organisation
 *   `gh pr create` / `gh pr new`       opens a PR
 *   `gh repo fork`                     forks a repository
 *   `gh api …/pulls` / `…/forks`       opens a PR or fork through the API
 *
 * A generic `git push` is ALLOWED by design: `scripts/sync-public-release.cjs`
 * and `scripts/replay-public-history.cjs` push to OUR public repository, not
 * to the upstream (Pitfall 7 in 266-RESEARCH.md).
 *
 * Fail-closed rules:
 *   - `git ls-files` failing is a named error and exit 1.
 *   - `scanned === 0` is exit 1: a gate that scans nothing must not pass.
 *   - the gate and its self-test are skipped by EXACT path (`SKIP_FILES`), not
 *     by prefix — a `scripts/coolify-upstream-guard.cjs.bak.cjs` copy is still
 *     scanned and flagged.
 *   - every tracked file under the scan set is read and scanned (decoded
 *     losslessly as latin1), never skipped by extension or by a NUL byte: a
 *     NUL prepended to a script is otherwise a trivial bypass.
 *
 * Usage: node scripts/coolify-upstream-guard.cjs
 * Exit 0 = no upstream reference outside the allowlist · Exit 1 = violation(s).
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

/** Closed literal list, kept for the inventory contract. `git push` is intentionally absent. */
const FORBIDDEN = ['coollabsio', 'gh pr create', 'gh repo fork'];

/**
 * Executable directory surfaces this gate governs. Documents are out of scope.
 * The package-level `scripts/` directories and `e2e/` are included because CI
 * runs them (build, freshness check, browser suites).
 */
const SCAN_PREFIXES = [
  '.github/workflows/',
  '.github/actions/',
  'scripts/',
  'e2e/',
  'packages/frontend/scripts/',
  'packages/server/scripts/',
  'packages/collector/scripts/',
  'packages/widget/scripts/',
  'packages/shared/scripts/',
];

/**
 * Executable files matched by BASENAME at any tracked depth (script bodies and
 * the task graph). `git ls-files` never lists `node_modules`, so this covers
 * the workspace manifests without pulling in dependencies.
 */
const SCAN_BASENAMES = ['package.json', 'turbo.json', 'pnpm-workspace.yaml'];

/**
 * Structural skips — matched by EXACT path so a suffix copy is not exempt.
 * Every entry also appears in ALLOWLIST_FILES with a reason.
 */
const SKIP_FILES = new Set([
  'scripts/coolify-upstream-guard.cjs',
  'scripts/coolify-upstream-guard.test.cjs',
]);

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

/**
 * Case-insensitive detectors. `label` is the stable name reported per
 * violation; the first detector that matches a line wins.
 */
const DETECTORS = [
  { label: 'coollabsio', re: /coollabsio/i },
  { label: 'gh pr create', re: /\bgh\s+pr\s+(create|new)\b/i },
  { label: 'gh repo fork', re: /\bgh\s+repo\s+fork\b/i },
  { label: 'gh api pulls/forks', re: /\bgh\s+api\b[^\r\n]*\/(pulls|forks)\b/i },
];

/** Bound a message so one long error cannot flood the printed report. */
function truncate(value, max = 200) {
  const text = String(value == null ? '' : value);
  return text.length > max ? text.slice(0, max) + '…' : text;
}

/**
 * True when a repo-relative path belongs to the executable scan set. Matching
 * is case-insensitive: on a case-insensitive filesystem git preserves the
 * tracked spelling, so `Scripts/x.cjs` or `Packages/Server/Package.json` must
 * not fall outside a control that a case-sensitive compare would miss.
 */
function inScanSet(norm) {
  const lower = norm.toLowerCase();
  const base = lower.split('/').pop();
  return SCAN_PREFIXES.some((prefix) => lower.startsWith(prefix)) || SCAN_BASENAMES.includes(base);
}

/**
 * Return every text view worth scanning for a tracked file. The raw latin1 view
 * (one char per byte) is ALWAYS included, so a NUL, a non-ASCII byte or a BOM
 * cannot hide a following literal. When a UTF-16 BOM is present the decoded
 * view is added too — an interpreter may execute either reading, so a match in
 * EITHER view is a violation. UTF-16 without a BOM is still caught by the raw
 * view? No: it is not, and that residual is stated rather than papered over;
 * the BOM-prefixed file is the case this control can decide.
 * @param {Buffer} buf
 * @returns {string[]}
 */
function decodeViews(buf) {
  const views = [buf.toString('latin1')];
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    views.push(buf.toString('utf16le', 2));
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    views.push(swapped.toString('utf16le'));
  }
  return views;
}

/**
 * Pure scan (self-testable): counts as a violation any occurrence of a
 * forbidden pattern in a tracked file under the scan set that is neither
 * structurally skipped nor allowlisted. A file that cannot be read is an
 * error, never a silent skip.
 * @returns {{violations: Array<{file: string, line: number, pattern: string, text: string}>, scanned: number, errors: Array<{file: string, message: string}>}}
 */
function scanFiles(rootDir, files) {
  const violations = [];
  const errors = [];
  let scanned = 0;
  for (const rel of files) {
    const norm = rel.replace(/\\/g, '/');
    if (!inScanSet(norm)) continue;
    if (SKIP_FILES.has(norm)) continue;
    if (Object.prototype.hasOwnProperty.call(ALLOWLIST_FILES, norm)) continue;

    let buf;
    try {
      buf = fs.readFileSync(path.resolve(rootDir, rel));
    } catch (err) {
      errors.push({ file: norm, message: truncate(err && err.message) });
      continue;
    }
    scanned++;
    const seen = new Set();
    for (const view of decodeViews(buf)) {
      view.split('\n').forEach((lineText, idx) => {
        for (const detector of DETECTORS) {
          if (detector.re.test(lineText)) {
            const key = norm + ':' + (idx + 1) + ':' + detector.label;
            if (!seen.has(key)) {
              seen.add(key);
              violations.push({
                file: norm,
                line: idx + 1,
                pattern: detector.label,
                text: lineText.trim().slice(0, 200),
              });
            }
            break; // first forbidden pattern per line is enough
          }
        }
      });
    }
  }
  return { violations, scanned, errors };
}

function main() {
  const root = path.resolve(__dirname, '..');
  let files;
  try {
    // -z: paths are NUL-separated and never C-quoted, so a non-ASCII or
    // whitespace path arrives verbatim and cannot escape the scan set.
    files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    console.error('✗ coolify upstream guard: `git ls-files` failed — run inside the repo work tree');
    process.exit(1);
  }

  const { violations, scanned, errors } = scanFiles(root, files);

  if (errors.length > 0) {
    console.error(`✗ coolify upstream guard: ${errors.length} tracked file(s) could not be read — refusing to pass`);
    for (const e of errors.slice(0, 20)) console.error(`   ${e.file}: ${e.message}`);
    process.exit(1);
  }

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
  SCAN_BASENAMES,
  SKIP_FILES,
  ALLOWLIST_FILES,
  DETECTORS,
  inScanSet,
  scanFiles,
  main,
};

if (require.main === module) main();
