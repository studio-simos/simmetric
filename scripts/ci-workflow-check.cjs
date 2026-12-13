#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/ci-workflow-check.cjs
 *
 * Structural gate for `.github/workflows/ci.yml` (DEBT-03, T-267-07/T-267-08).
 *
 * Two invariants that no unit test of the helper can see, because they are
 * properties of the WORKFLOW, not of the filter:
 *
 *   1. Every top-level CI job declares a FINITE `timeout-minutes` at the job
 *      level (a hung job must not burn a runner for the 6-hour default).
 *   2. The `changes` job invokes the tested fail-closed helper
 *      (`node scripts/ci-changes.cjs`) and contains no inline shell filter body
 *      and no boolean-true error-suppression fallback.
 *
 * Zero dependencies, line-scan parser. The self-test
 * (`scripts/ci-workflow-check.test.cjs`) runs it on the real file plus
 * fixtures for each failure mode.
 *
 * Usage: node scripts/ci-workflow-check.cjs [path]
 * Exit 0 = every job time-bounded and the changes job wired · Exit 1 = violation.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_WORKFLOW = path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml');

// A top-level job key is indented exactly two spaces under `jobs:`.
const JOB_KEY_RE = /^ {2}([A-Za-z0-9_-]+):\s*$/;
// A job-level property is indented exactly four spaces.
const JOB_TIMEOUT_RE = /^ {4}timeout-minutes:\s*(\d+)\s*$/;
const HELPER_RE = /node\s+scripts\/ci-changes\.cjs/;

/**
 * Split the `jobs:` block into top-level job blocks by line.
 * @returns {Array<{name: string, lines: string[]}>|null}
 */
function splitJobs(text) {
  const lines = text.split('\n');
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/.test(line));
  if (jobsStart === -1) return null;

  const jobs = [];
  let current = null;
  for (let i = jobsStart + 1; i < lines.length; i += 1) {
    const line = lines[i];
    // A new top-level key (no leading space, not a comment) ends `jobs:`.
    if (/^\S/.test(line) && !/^#/.test(line)) break;
    const match = line.match(JOB_KEY_RE);
    if (match) {
      current = { name: match[1], lines: [] };
      jobs.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return jobs;
}

/**
 * Validate the workflow text.
 * @returns {{ errors: string[], jobs: Array<{name: string, lines: string[]}> }}
 */
function checkWorkflow(text) {
  const errors = [];
  const jobs = splitJobs(text);
  if (!jobs || jobs.length === 0) {
    return { errors: ['no top-level jobs parsed under `jobs:` — workflow format changed?'], jobs: [] };
  }

  for (const job of jobs) {
    const timeoutLine = job.lines.find((line) => JOB_TIMEOUT_RE.test(line));
    if (!timeoutLine) {
      errors.push(`${job.name}: no finite \`timeout-minutes\` at the job level`);
      continue;
    }
    const value = Number(timeoutLine.match(JOB_TIMEOUT_RE)[1]);
    if (!Number.isFinite(value) || value <= 0) {
      errors.push(`${job.name}: \`timeout-minutes\` is not a positive integer (${timeoutLine.trim()})`);
    }
  }

  const changes = jobs.find((job) => job.name === 'changes');
  if (!changes) {
    errors.push('missing the `changes` job');
  } else {
    if (!changes.lines.some((line) => HELPER_RE.test(line))) {
      errors.push('changes: does not invoke `node scripts/ci-changes.cjs`');
    }
    const suppression = changes.lines.find((line) => /\|\|\s*(true|:)(\s|$)/.test(line) || /;\s*true\s*$/.test(line));
    if (suppression) {
      errors.push(`changes: boolean-true error-suppression fallback present (${suppression.trim()})`);
    }
    if (changes.lines.some((line) => /base="\$BEFORE_SHA"/.test(line))) {
      errors.push('changes: still contains the inline shell filter body');
    }
  }

  return { errors, jobs };
}

function main() {
  const explicitPath = process.argv[2];
  const workflowPath = explicitPath ? path.resolve(explicitPath) : DEFAULT_WORKFLOW;
  if (!fs.existsSync(workflowPath)) {
    console.error(`✗ ${path.relative(REPO_ROOT, workflowPath)}: workflow not found`);
    return 1;
  }
  const text = fs.readFileSync(workflowPath, 'utf8');
  const { errors, jobs } = checkWorkflow(text);
  if (errors.length) {
    console.error(`✗ ${path.relative(REPO_ROOT, workflowPath)} — ${errors.length} violation(s):`);
    for (const error of errors) console.error(`  ${error}`);
    return 1;
  }
  console.log(
    `✓ ci workflow: ${jobs.length} jobs, every one time-bounded; changes job invokes the fail-closed helper`
  );
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = { checkWorkflow, splitJobs };
