#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/ci-changes.cjs
 *
 * Fail-closed path filter for the CI `changes` job (DEBT-03).
 *
 * The previous inline shell body ran `git diff`/`git ls-tree` under GitHub's
 * default `bash -e`: ANY git error aborted the step, left every output empty,
 * and the consumers evaluated `if: needs.changes.outputs.<x> == 'true'` to
 * false — so an infrastructure error silently SKIPPED the costliest suites
 * instead of running them.
 *
 * This helper makes the failure mode widen the job set, never narrow it: on
 * any throw it returns every output true plus `failClosed: true`, so every
 * path-scoped job runs.
 *
 * Outputs are PER PLATFORM: `tauri_linux`, `tauri_windows`, `tauri_macos`
 * and `e2e`. The desktop surface is shared by default (packages/**, the root
 * lockfiles/configs, .github/workflows/**, and any unrecognised file under
 * src-tauri/ or scripts/tauri/) so a shared edit widens all three platforms.
 * Only an edit confined to one platform's own configuration or smoke harness
 * narrows the filter to that platform.
 *
 * An optional `scope` (the workflow_dispatch `ci_scope` input or, for
 * push/PR events, the CI_SCOPE repository variable) overrides the diff with
 * a desktop-only targeted run: `tauri-macos`, `tauri-windows`, `tauri-linux`
 * or `tauri-all` switch on only that subset and e2e stays off; the workflow
 * skips every non-desktop job while a narrowing scope is active. Empty or
 * `all` keeps the normal diff filter. Any other non-empty value is a typo and
 * fails closed to all three desktop platforms (never zero) — the same
 * widen-never-narrow rule as the git failure path.
 *
 * The decision is a pure function (`computeFilter`) so the fail-closed
 * behavior is pinned by `scripts/ci-changes-filter.test.cjs` with a throwing
 * `runGit`. Zero dependencies.
 *
 * Usage (CI): node scripts/ci-changes.cjs >> "$GITHUB_OUTPUT"
 *   Reads EVENT_NAME, BEFORE_SHA, PR_BASE_SHA, HEAD_SHA from the environment
 *   and writes exactly four `<name>=<bool>` lines to stdout.
 */

const { execFileSync } = require('node:child_process');

// Shared desktop inputs: a change here can alter every platform's bundle.
const SHARED_TAURI_RE =
  /^(packages\/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|turbo\.json$|\.github\/workflows\/)/;
// The desktop surface as a whole. Any file here that is not explicitly
// platform-only widens all three platforms (fail-closed default).
const TAURI_SURFACE_RE = /^(src-tauri\/|scripts\/tauri\/)/;
// Platform-only files: changing one of these affects only that platform's
// configuration overlay or smoke/gate harness. The base `tauri.conf.json` is
// shared (macOS and Windows overlays extend it) and stays on the default.
const TAURI_MACOS_ONLY_RE =
  /^(?:src-tauri\/tauri\.macos\.conf\.json|src-tauri\/Info\.plist|src-tauri\/Entitlements\.plist|scripts\/tauri\/sign-macos-resources\.cjs|scripts\/tauri\/smoke-desktop-macos\.cjs)$/;
const TAURI_WINDOWS_ONLY_RE =
  /^(?:src-tauri\/tauri\.windows\.conf\.json|scripts\/tauri\/smoke-desktop-windows\.cjs)$/;
const TAURI_LINUX_ONLY_RE = /^scripts\/tauri\/smoke-desktop\.cjs$/;
// The Playwright suite drives the frontend against the server and widget.
const E2E_RE =
  /^(packages\/(frontend|server|widget|shared)\/|e2e\/|playwright\.config\.|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.github\/workflows\/)/;

const ZERO_SHA_RE = /^0+$/;

const EMPTY_FILTER = {
  tauri_linux: false,
  tauri_windows: false,
  tauri_macos: false,
  e2e: false,
};

// Recognised CI_SCOPE values: each selects one desktop subset for a targeted
// run. Anything else non-empty is unknown and widens to all three platforms.
const SCOPES = {
  'tauri-linux': ['tauri_linux'],
  'tauri-windows': ['tauri_windows'],
  'tauri-macos': ['tauri_macos'],
  'tauri-all': ['tauri_linux', 'tauri_windows', 'tauri_macos'],
};

function widenAllTauri(result) {
  result.tauri_linux = true;
  result.tauri_windows = true;
  result.tauri_macos = true;
}

function scopedFilter(scope) {
  const result = { ...EMPTY_FILTER };
  const platforms = SCOPES[scope];
  if (!platforms) {
    console.error(`ci-changes: unknown CI_SCOPE "${scope}"; widening to all desktop platforms`);
    widenAllTauri(result);
    return result;
  }
  for (const key of platforms) result[key] = true;
  return result;
}

/**
 * Compute the path-scoped job filter.
 *
 * @param {object} input
 * @param {string} [input.eventName]  github.event_name
 * @param {string} [input.beforeSha]  github.event.before (push)
 * @param {string} [input.prBaseSha]  github.event.pull_request.base.sha (PR)
 * @param {string} [input.headSha]    github.sha
 * @param {(args: string[]) => string} input.runGit  executes git, returns stdout
 * @param {string} [input.scope]  CI_SCOPE repository variable (targeted run)
 * @returns {{ tauri_linux: boolean, tauri_windows: boolean, tauri_macos: boolean, e2e: boolean, failClosed?: boolean }}
 */
function computeFilter({ eventName, beforeSha, prBaseSha, headSha, runGit, scope = '' }) {
  const trimmedScope = String(scope || '').trim();
  if (trimmedScope && trimmedScope !== 'all') {
    // Explicit desktop-only scope: the chosen subset is the whole run; the
    // diff (and git) is not consulted.
    return scopedFilter(trimmedScope);
  }
  try {
    const base = eventName === 'pull_request' ? prBaseSha : beforeSha;
    let files;
    if (!base || ZERO_SHA_RE.test(base)) {
      // New branch, manual dispatch or a zeroed "before": fall back to the
      // full tree at HEAD, exactly like the old shell body.
      files = runGit(['ls-tree', '-r', '--name-only', headSha]);
    } else {
      files = runGit(['diff', '--name-only', base, headSha]);
    }
    const list = String(files)
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    const result = { ...EMPTY_FILTER };
    for (const file of list) {
      if (E2E_RE.test(file)) result.e2e = true;
      if (TAURI_MACOS_ONLY_RE.test(file)) {
        result.tauri_macos = true;
      } else if (TAURI_WINDOWS_ONLY_RE.test(file)) {
        result.tauri_windows = true;
      } else if (TAURI_LINUX_ONLY_RE.test(file)) {
        result.tauri_linux = true;
      } else if (SHARED_TAURI_RE.test(file) || TAURI_SURFACE_RE.test(file)) {
        // Shared desktop input or an unrecognised file under src-tauri/ or
        // scripts/tauri/: widen every platform rather than guess.
        widenAllTauri(result);
      }
    }
    return result;
  } catch {
    // Fail CLOSED: a git error can only widen the job set.
    return { ...EMPTY_FILTER, tauri_linux: true, tauri_windows: true, tauri_macos: true, e2e: true, failClosed: true };
  }
}

function main(env = process.env) {
  const result = computeFilter({
    eventName: env.EVENT_NAME,
    beforeSha: env.BEFORE_SHA,
    prBaseSha: env.PR_BASE_SHA,
    headSha: env.HEAD_SHA,
    scope: env.CI_SCOPE,
    runGit: (args) => execFileSync('git', args, { encoding: 'utf8' }),
  });
  // Only these four lines go to stdout: the step appends them to $GITHUB_OUTPUT.
  process.stdout.write(
    `tauri_linux=${result.tauri_linux}\n` +
      `tauri_windows=${result.tauri_windows}\n` +
      `tauri_macos=${result.tauri_macos}\n` +
      `e2e=${result.e2e}\n`
  );
  if (result.failClosed) {
    console.error(
      'ci-changes: fail-closed — a git invocation threw; tauri_linux, tauri_windows, tauri_macos and e2e outputs forced true.'
    );
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { computeFilter };
