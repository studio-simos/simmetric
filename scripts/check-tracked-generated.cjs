#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/check-tracked-generated.cjs
 *
 * Gate: a file that `.gitignore` already excludes must not be versioned.
 * Residues of this class survive because `git add` of an already-tracked file
 * ignores the ignore rule — the 2026-10-25 docs sweep found a 13 MB Prisma
 * client under `packages/server/src/` that nobody imported.
 *
 * The `.planning/` tree is exempt: thousands of planning files predate the
 * ignore rule and stay versioned by design (AGENTS.md § Conventions).
 *
 * Zero dependencies — only git + node builtins. Runs in CI without install.
 *
 * Usage: node scripts/check-tracked-generated.cjs
 * Exit 0 = clean · Exit 1 = at least one tracked-but-ignored file.
 */

const { execFileSync } = require('node:child_process');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

// Tracked-ignored trees that are deliberate. Prefix match, trailing slash.
const SKIP_PREFIXES = ['.planning/'];

// Individual tracked files kept on purpose, each with a written reason.
// Keep this empty unless the reason survives review: an allowlist entry is a
// permanent exception that no gate will ever re-open.
const ALLOWLIST = {};

/**
 * Pure classifier: returns the tracked-ignored paths that are violations.
 * Exported for the self-test.
 */
function classify(trackedIgnored, options = {}) {
  const skipPrefixes = options.skipPrefixes || SKIP_PREFIXES;
  const allowlist = options.allowlist || ALLOWLIST;
  const violations = [];
  for (const raw of trackedIgnored) {
    const file = raw.trim();
    if (!file) continue;
    if (skipPrefixes.some((prefix) => file.startsWith(prefix))) continue;
    if (Object.prototype.hasOwnProperty.call(allowlist, file)) continue;
    violations.push(file);
  }
  return violations;
}

function listTrackedIgnored(cwd = REPO_ROOT) {
  const out = execFileSync('git', ['ls-files', '-ci', '--exclude-standard'], {
    cwd,
    encoding: 'utf8',
  });
  return out.split('\n').filter(Boolean);
}

function main() {
  const tracked = listTrackedIgnored();
  const violations = classify(tracked);
  if (violations.length) {
    console.error('✗ tracked files matching .gitignore (generated artifacts must not be versioned):');
    for (const file of violations) console.error(`  ${file}`);
    console.error(
      '\nFix: `git rm --cached <path>` (keep the local copy if you need it).\n' +
        'If the file is deliberate, add it to ALLOWLIST in scripts/check-tracked-generated.cjs with a reason.'
    );
    process.exit(1);
  }
  console.log(
    `✓ tracked-generated gate: 0 violations (${tracked.length} tracked-ignored files under .planning/ excluded)`
  );
}

if (require.main === module) main();

module.exports = { classify, SKIP_PREFIXES };
