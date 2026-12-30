#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/git-hooks-selftest.test.cjs
 *
 * Self-test for scripts/git-hooks/pre-commit and the hooks:install script.
 * Picked up automatically by run-script-selftests.cjs (*.test.cjs glob),
 * so it runs in CI via pnpm check:scripts.
 *
 * Pins the supply-chain invariant: the tracked hook file is the ONLY source
 * of hook code and hooks:install copies it into the per-clone untracked
 * .git/hooks/ — core.hooksPath is never pointed at a tracked directory
 * (a merged PR must not be able to alter auto-executing hook code).
 *
 * Assertions:
 *   1. scripts/git-hooks/pre-commit exists, enforces check-windows-ledger,
 *      and resolves the repo root via git (so the .git/hooks copy works);
 *   2. the hook files themselves never set core.hooksPath;
 *   3. package.json hooks:install copies both hooks into .git/hooks (exact
 *      contract);
 *   4. scripts/git-hooks/pre-push runs `pnpm check:push` (the `check` chain
 *      without `version:check`, which is red by design between a release bump
 *      and its tag) and resolves the repo root via git;
 *   5. NO script mentions hooksPath at all except with the resolved target
 *      exactly equal to .git/hooks — matched case-insensitively, accepting
 *      both `key value` and `key=value` git-config forms, and resolved
 *      against the repo root before comparison;
 *   6. no tracked directory named like a hooks dir (.githooks, .husky)
 *      exists at the repo root.
 *
 * Usage: node scripts/git-hooks-selftest.test.cjs
 * Exit 0 = passed · Exit 1 = failed.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const HOOK_PATH = path.join(REPO_ROOT, 'scripts', 'git-hooks', 'pre-commit');
const PUSH_HOOK_PATH = path.join(REPO_ROOT, 'scripts', 'git-hooks', 'pre-push');
const PKG_PATH = path.join(REPO_ROOT, 'package.json');
const GIT_HOOKS_ABS = path.join(REPO_ROOT, '.git', 'hooks');

let failures = 0;
function check(name, ok, detail) {
  if (ok) {
    console.log(`  ✓ ${name}`);
  } else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`);
  }
}

/** Every way git config can spell "set core.hooksPath": `key value` and `key=value`. */
function extractHooksPathTargets(text) {
  const targets = [];
  const re = /core\.hooksPath[=\s]+([^\s&|;"']+)/gi;
  let m;
  while ((m = re.exec(text)) !== null) targets.push(m[1]);
  return targets;
}

function main() {
  check('hook file exists at scripts/git-hooks/pre-commit', fs.existsSync(HOOK_PATH));
  const hook = fs.existsSync(HOOK_PATH) ? fs.readFileSync(HOOK_PATH, 'utf8') : '';
  check('hook enforces check-windows-ledger', hook.includes('check-windows-ledger.cjs'));
  check('hook resolves repo root via git (works from .git/hooks copy)', hook.includes('git rev-parse --show-toplevel'));
  check('hook file never sets hooksPath itself', extractHooksPathTargets(hook.replace(/^#.*$/gm, '')).length === 0);

  check('pre-push hook exists at scripts/git-hooks/pre-push', fs.existsSync(PUSH_HOOK_PATH));
  const pushHook = fs.existsSync(PUSH_HOOK_PATH) ? fs.readFileSync(PUSH_HOOK_PATH, 'utf8') : '';
  check('pre-push runs pnpm check:push', pushHook.includes('pnpm check:push'));
  check('pre-push resolves repo root via git (works from .git/hooks copy)',
    pushHook.includes('git rev-parse --show-toplevel'));
  check('pre-push never sets hooksPath itself', extractHooksPathTargets(pushHook.replace(/^#.*$/gm, '')).length === 0);
  check('pre-push skips remote ref deletions instead of failing on ls-tree 0000',
    /case "\$local_sha" in\s*\n\s*0{40}\) continue/.test(pushHook));

  const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));
  const install = pkg.scripts && pkg.scripts['hooks:install'];
  check('hooks:install copies both hooks into untracked .git/hooks',
    install === 'cp scripts/git-hooks/pre-commit scripts/git-hooks/pre-push .git/hooks/ && chmod +x .git/hooks/pre-commit .git/hooks/pre-push',
    `got: ${install}`);

  // hooksPath may appear ONLY with a target that resolves to exactly .git/hooks.
  const allScripts = Object.values(pkg.scripts || {}).join('\n');
  const badTargets = extractHooksPathTargets(allScripts)
    .filter((t) => path.resolve(REPO_ROOT, t) !== GIT_HOOKS_ABS);
  check('no script sets hooksPath to anything but .git/hooks (case-insensitive, key=value too)',
    badTargets.length === 0, `bad targets: ${badTargets.join(', ')}`);

  const trackedHookDirs = ['.githooks', '.husky']
    .filter((d) => fs.existsSync(path.join(REPO_ROOT, d)));
  check('no tracked hooks directory at repo root (.githooks/.husky)', trackedHookDirs.length === 0,
    `found: ${trackedHookDirs.join(', ')}`);

  if (failures > 0) {
    console.log(`${failures} check(s) failed`);
    process.exit(1);
  }
  console.log('git-hooks selftest: OK');
}

main();
