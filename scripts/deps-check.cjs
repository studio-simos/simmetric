#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/deps-check.cjs
 *
 * Offline-first orchestrator for the two licence gates that previously ran
 * only in CI (Phase 254, QUAL-01, D-01..D-04):
 *
 *   1. per-dependency licence policy  (scripts/license-policy-check.cjs)
 *   2. notices / SPDX drift           (scripts/generate-notices.cjs --check)
 *
 * The default mode never touches the network. `--audit` is the ONLY network
 * arm: it runs `pnpm audit --prod --audit-level=high --json` and is
 * deliberately NOT part of `pnpm check`.
 *
 * The audit arm trusts the OUTPUT, not the exit code (D-03): a registry outage
 * can leave the command with no advisory data while still printing something,
 * so only a parsable report carrying integer `high`/`critical` counts is a
 * verdict. `--ignore-registry-errors` is NOT passed — with it pnpm exits 0 on
 * a registry failure, removing the exit code as a second, independent signal.
 * A non-zero exit that yields no high/critical count is red as well: two
 * independent signals must agree that the tree is clean.
 *
 * Zero dependencies (`node:path`, `node:child_process` only).
 *
 * Usage: node scripts/deps-check.cjs          (offline; both local licence gates)
 *        node scripts/deps-check.cjs --audit  (network; `pnpm audit --prod`)
 * Exit 0 = every gate passed · Exit 1 = at least one gate failed, or the
 * environment cannot produce a trustworthy answer (shallow clone, registry
 * unreachable).
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');

const GATES = [
  {
    label: 'license policy',
    script: path.join(__dirname, 'license-policy-check.cjs'),
    args: [],
    rerun: 'node scripts/license-policy-check.cjs',
  },
  {
    label: 'notices drift',
    script: path.join(__dirname, 'generate-notices.cjs'),
    args: ['--check'],
    rerun: 'node scripts/generate-notices.cjs --check',
  },
];

/** Parse `git rev-parse --is-shallow-repository` output into a boolean. */
function isShallowClone(stdoutText) {
  return String(stdoutText).trim() === 'true';
}

/**
 * Parse `pnpm audit --json` output.
 * Returns `{ ok: true, vulnerabilities }` only when the output is valid JSON
 * carrying `metadata.vulnerabilities` WITH integer `high` and `critical`
 * counts. Anything else is red, never a clean audit:
 *  - unparseable JSON / no metadata        -> 'registry-unreachable'
 *  - metadata present but the two counts we
 *    gate on are absent or not integers    -> 'malformed-report'
 */
function parseAudit(stdoutText) {
  let parsed;
  try {
    parsed = JSON.parse(String(stdoutText));
  } catch {
    return { ok: false, reason: 'registry-unreachable' };
  }
  const vulnerabilities = parsed && parsed.metadata && parsed.metadata.vulnerabilities;
  if (!vulnerabilities || typeof vulnerabilities !== 'object') {
    return { ok: false, reason: 'registry-unreachable' };
  }
  const isCount = (value) => Number.isInteger(value) && value >= 0;
  if (!isCount(vulnerabilities.high) || !isCount(vulnerabilities.critical)) {
    return { ok: false, reason: 'malformed-report' };
  }
  return { ok: true, vulnerabilities };
}

/** Aggregate the per-gate booleans into a single pass/fail decision. */
function summarize(results) {
  return Array.isArray(results) && results.length > 0 && results.every(Boolean);
}

function runGate(gate) {
  const result = spawnSync(process.execPath, [gate.script, ...gate.args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  return {
    gate,
    passed: result.status === 0,
    output: `${result.stdout || ''}${result.stderr || ''}`,
  };
}

function runOffline() {
  const shallow = spawnSync('git', ['rev-parse', '--is-shallow-repository'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (shallow.error || shallow.status !== 0) {
    console.error(
      'deps:check: could not determine clone depth (git rev-parse --is-shallow-repository failed).'
    );
    const why = `${shallow.stderr || ''}`.trim();
    if (why) console.error(why);
    process.exit(1);
  }
  if (isShallowClone(shallow.stdout)) {
    console.error(
      'deps:check: this is a shallow clone (git rev-parse --is-shallow-repository = true). ' +
        'generate-notices.cjs needs full history — run: git fetch --unshallow'
    );
    process.exit(1);
  }

  const results = [];
  GATES.forEach((gate, index) => {
    const outcome = runGate(gate);
    results.push(outcome.passed);
    const status = outcome.passed ? 'PASS' : 'FAIL';
    const line = `[${index + 1}/${GATES.length}] ${gate.label}: ${status}`;
    if (outcome.passed) {
      console.log(line);
    } else {
      console.error(line);
      if (outcome.output.trim()) console.error(outcome.output.trimEnd());
      console.error(`  rerun: ${gate.rerun}`);
    }
  });

  if (!summarize(results)) {
    const failed = results.filter((passed) => !passed).length;
    console.error(`\ndeps:check: FAIL (${failed}/${GATES.length} gates failed)`);
    process.exit(1);
  }
  console.log(`\ndeps:check: PASS (${GATES.length}/${GATES.length} offline gates)`);
}

function runAudit() {
  const result = spawnSync(
    'pnpm',
    ['audit', '--prod', '--audit-level=high', '--json'],
    { cwd: ROOT, encoding: 'utf8' }
  );
  const stdout = result.stdout || '';
  const stderr = result.stderr || '';
  const parsed = parseAudit(stdout);
  if (!parsed.ok) {
    if (parsed.reason === 'malformed-report') {
      console.error(
        'deps:check:audit: malformed audit report — metadata.vulnerabilities is missing integer high/critical counts; this is NOT a clean audit.'
      );
    } else {
      console.error('deps:check:audit: registry unreachable — this is NOT a clean audit.');
    }
    if (stdout.trim()) console.error(stdout.trimEnd());
    if (stderr.trim()) console.error(stderr.trimEnd());
    process.exit(1);
  }
  const { high = 0, critical = 0 } = parsed.vulnerabilities;
  // Second, independent signal: the exit code. A zero-exit with counts is the
  // only shape that may pass; a non-zero (or failed spawn) that still claims
  // zero high/critical means pnpm could not complete the audit.
  if (!result.error && result.status !== 0 && high === 0 && critical === 0) {
    console.error(
      `deps:check:audit: pnpm audit exited ${result.status} while reporting no high/critical advisory — this is NOT a clean audit.`
    );
    if (stdout.trim()) console.error(stdout.trimEnd());
    if (stderr.trim()) console.error(stderr.trimEnd());
    process.exit(1);
  }
  if (result.error) {
    console.error(`deps:check:audit: could not run pnpm audit — ${result.error.message}`);
    process.exit(1);
  }
  if (high === 0 && critical === 0) {
    console.log('audit: 0 advisory high/critical in production');
    return;
  }
  console.error(`audit: ${high} high / ${critical} critical in production`);
  process.exit(1);
}

function main() {
  if (process.argv.includes('--audit')) {
    runAudit();
    return;
  }
  runOffline();
}

if (require.main === module) main();

module.exports = { isShallowClone, parseAudit, summarize };
