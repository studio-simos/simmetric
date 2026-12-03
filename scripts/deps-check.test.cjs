#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/deps-check.cjs (run by run-script-selftests.cjs).
 * Pure-function cases only: synthetic inputs, no live tree, no spawned gates.
 *
 * (a) the shallow-clone guard reads git's `true`/`false`;
 * (b) a clean audit JSON body parses with its vulnerability counts;
 * (c) the measured registry-failure text is a registry failure, not clean;
 * (d) a non-zero critical count is still a parsed audit (the caller decides);
 * (e) valid JSON without `metadata.vulnerabilities` is a registry failure;
 * (f) `summarize` aggregates per-gate booleans both ways.
 * (g) the two gated counts must be integers: an absent or wrong-typed
 *     `high`/`critical` is a malformed report, never a silent zero.
 */

const assert = require('node:assert');

const { isShallowClone, parseAudit, summarize } = require('./deps-check.cjs');

// (a) shallow-clone guard
assert.strictEqual(isShallowClone('true\n'), true);
assert.strictEqual(isShallowClone('false\n'), false);
console.log('PASS (a) shallow-clone guard reads git output');

// (b) clean audit body
const clean = JSON.stringify({
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 } },
});
const cleanResult = parseAudit(clean);
assert.strictEqual(cleanResult.ok, true);
assert.deepStrictEqual(cleanResult.vulnerabilities, {
  info: 0,
  low: 0,
  moderate: 0,
  high: 0,
  critical: 0,
});
console.log('PASS (b) clean audit JSON parses with its counts');

// (c) measured registry-failure text (not JSON)
const registryFailure = parseAudit(
  'Failed to request the audit endpoint: request to https://registry.npmjs.org/-/npm/v1/security/advisories/bulk failed'
);
assert.strictEqual(registryFailure.ok, false);
assert.strictEqual(registryFailure.reason, 'registry-unreachable');
console.log('PASS (c) registry-failure text is not a clean audit');

// (d) non-zero critical still parses (the exit decision lives in the caller)
const critical = parseAudit(
  JSON.stringify({
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 1 } },
  })
);
assert.strictEqual(critical.ok, true);
assert.strictEqual(critical.vulnerabilities.critical, 1);
console.log('PASS (d) non-zero critical count still parses');

// (e) valid JSON without metadata.vulnerabilities is a registry failure
const missing = parseAudit(JSON.stringify({ advisories: {}, foo: 1 }));
assert.strictEqual(missing.ok, false);
assert.strictEqual(missing.reason, 'registry-unreachable');
console.log('PASS (e) JSON without vulnerabilities is not a clean audit');

// (f) aggregation
assert.strictEqual(summarize([true, true]), true);
assert.strictEqual(summarize([true, false]), false);
console.log('PASS (f) summarize aggregates both ways');

// (g) fail closed on a partial / wrongly-typed report: without integer counts
// for the two severities the gate acts on, "no high/critical" is unknowable.
const partial = parseAudit(
  JSON.stringify({ metadata: { vulnerabilities: { moderate: 3 } } })
);
assert.strictEqual(partial.ok, false);
assert.strictEqual(partial.reason, 'malformed-report');

const wrongType = parseAudit(
  JSON.stringify({ metadata: { vulnerabilities: { high: '0', critical: 0 } } })
);
assert.strictEqual(wrongType.ok, false);
assert.strictEqual(wrongType.reason, 'malformed-report');
console.log('PASS (g) absent or wrong-typed high/critical is a malformed report');

console.log('\ndeps-check self-test: OK');
