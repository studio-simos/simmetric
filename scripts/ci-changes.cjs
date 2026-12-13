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
 * default `bash -e`: ANY git error aborted the step, left both outputs empty,
 * and the consumers (`test-e2e`, `tauri-build`) evaluated
 * `if: needs.changes.outputs.<x> == 'true'` to false — so an infrastructure
 * error silently SKIPPED the costliest suites instead of running them.
 *
 * This helper makes the failure mode widen the job set, never narrow it: on
 * any throw it returns `{ tauri: true, e2e: true, failClosed: true }`, so both
 * path-scoped jobs run. The happy paths preserve the original tauri/e2e
 * regexes verbatim.
 *
 * The decision is a pure function (`computeFilter`) so the fail-closed
 * behavior is pinned by `scripts/ci-changes-filter.test.cjs` with a throwing
 * `runGit`. Zero dependencies.
 *
 * Usage (CI): node scripts/ci-changes.cjs >> "$GITHUB_OUTPUT"
 *   Reads EVENT_NAME, BEFORE_SHA, PR_BASE_SHA, HEAD_SHA from the environment
 *   and writes exactly `tauri=<bool>` and `e2e=<bool>` to stdout.
 */

const { execFileSync } = require('node:child_process');

// Verbatim from the former inline shell body.
// The desktop bundle carries packages/**, src-tauri/ and scripts/tauri/**.
const TAURI_RE =
  /^(src-tauri\/|scripts\/tauri\/|packages\/|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|turbo\.json$|\.github\/workflows\/)/;
// The Playwright suite drives the frontend against the server and widget.
const E2E_RE =
  /^(packages\/(frontend|server|widget|shared)\/|e2e\/|playwright\.config\.|package\.json$|pnpm-lock\.yaml$|pnpm-workspace\.yaml$|\.github\/workflows\/)/;

const ZERO_SHA_RE = /^0+$/;

/**
 * Compute the path-scoped job filter.
 *
 * @param {object} input
 * @param {string} [input.eventName]  github.event_name
 * @param {string} [input.beforeSha]  github.event.before (push)
 * @param {string} [input.prBaseSha]  github.event.pull_request.base.sha (PR)
 * @param {string} [input.headSha]    github.sha
 * @param {(args: string[]) => string} input.runGit  executes git, returns stdout
 * @returns {{ tauri: boolean, e2e: boolean, failClosed?: boolean }}
 */
function computeFilter({ eventName, beforeSha, prBaseSha, headSha, runGit }) {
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
    return {
      tauri: list.some((file) => TAURI_RE.test(file)),
      e2e: list.some((file) => E2E_RE.test(file)),
    };
  } catch {
    // Fail CLOSED: a git error can only widen the job set.
    return { tauri: true, e2e: true, failClosed: true };
  }
}

function main(env = process.env) {
  const result = computeFilter({
    eventName: env.EVENT_NAME,
    beforeSha: env.BEFORE_SHA,
    prBaseSha: env.PR_BASE_SHA,
    headSha: env.HEAD_SHA,
    runGit: (args) => execFileSync('git', args, { encoding: 'utf8' }),
  });
  // Only these two lines go to stdout: the step appends them to $GITHUB_OUTPUT.
  process.stdout.write(`tauri=${result.tauri}\ne2e=${result.e2e}\n`);
  if (result.failClosed) {
    console.error(
      'ci-changes: fail-closed — a git invocation threw; tauri and e2e output forced true.'
    );
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main();
}

module.exports = { computeFilter };
