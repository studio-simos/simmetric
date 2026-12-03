#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri-frozen.cjs
 *
 * INVARIANT: the Tauri desktop build is frozen in v0.32. This guard is the
 * first command of BOTH `build.beforeBuildCommand` and
 * `build.beforeDevCommand` in `src-tauri/tauri.conf.json`, so `pnpm tauri`,
 * `pnpm tauri:dev` and `pnpm tauri:build` stop here instead of failing later
 * against `frontendDist: ../packages/frontend/dist`, a directory the Nitro
 * frontend build no longer produces.
 *
 * Fail-closed by design: this script reads NO environment variable and has NO
 * bypass flag. `main()` always returns a non-zero code, and every invocation
 * path (hook or direct) inherits it. Reactivating the desktop build is a code
 * change to `src-tauri/FROZEN.md`, this guard and the hooks — not a shell
 * variable.
 *
 * Plain-Node CJS pattern (see `scripts/version-check.cjs`): zero deps, paths
 * from `__dirname`, `main()` returns the exit code, and the thin
 * `if (require.main === module)` wrapper performs the exit so the self-test can
 * call `main()` without terminating the test process.
 *
 * Usage: node scripts/tauri-frozen.cjs
 * Exit 0 = never (the build is frozen) · Exit 1 = frozen, with the reason.
 */

const fs = require('node:fs');
const path = require('node:path');

const FREEZE_RECORD = path.resolve(__dirname, '..', 'src-tauri', 'FROZEN.md');
const STALE_FRONTEND_DIST = '../packages/frontend/dist';

function banner() {
  return [
    '✗ Tauri desktop build is FROZEN (v0.32) — refusing to continue.',
    '',
    '  Freeze record:  src-tauri/FROZEN.md',
    `  Stale target:   build.frontendDist = "${STALE_FRONTEND_DIST}"`,
    '                  Nitro writes packages/frontend/.output/; the dist/',
    '                  bundle that frontendDist points at is no longer produced.',
    '  Reason:         the desktop bundle is outside the v0.32 perimeter.',
    '',
    '  Reactivation conditions:',
    '    1. a static (or sidecar-compatible) frontend distribution exists again,',
    '       with a path Tauri can copy into the bundle;',
    '    2. a dedicated desktop phase re-points frontendDist and re-validates the',
    '       sidecar resources, the shell plugin allowlist and the CSP.',
    '',
    '  Run from the repository root: Tauri resolves the frontend directory to the',
    '  nearest package.json, and both hooks use the repo-root-relative',
    '  `scripts/tauri-frozen.cjs` path.',
    '',
    '  This guard is fail-closed: no environment variable and no flag bypass it.',
  ].join('\n');
}

/**
 * Print the freeze banner and return the exit code.
 * Always non-zero: a frozen build must never start.
 * @returns {number} 1 (frozen)
 */
function main() {
  const lines = [banner()];
  if (!fs.existsSync(FREEZE_RECORD)) {
    lines.push(`  (the freeze record is missing: ${FREEZE_RECORD})`);
  }
  console.error(lines.join('\n'));
  return 1;
}

module.exports = { main };

// CLI entrypoint — only runs when invoked directly, not when required by tests.
if (require.main === module) {
  process.exit(main());
}
