#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/check-cla.cjs
 *
 * Gate: a pull request must carry the CLA acceptance line defined in CLA.md.
 *
 * Why this exists: the dual-license model (AGPL community + proprietary
 * commercial plugin) requires the maintainer to hold relicensing rights over
 * every contribution. CONTRIBUTING.md tells contributors that submitting a PR
 * equals acceptance, and CLA.md asks for an explicit line in the first PR
 * description — but nothing in CI verified it. An unrecorded external
 * contribution cannot be relicensed commercially.
 *
 * Inputs are environment variables set by the workflow (never interpolated
 * into a shell command — untrusted PR text stays data):
 *   EVENT_NAME      github.event_name
 *   PR_AUTHOR       github.event.pull_request.user.login
 *   PR_BODY         github.event.pull_request.body
 *   PR_LABELS       labels joined with commas
 *   SKIP_CLA_ACTORS comma-separated maintainer/bot logins
 *
 * Override: the `cla-signed` label records an off-platform signature.
 *
 * Usage: node scripts/check-cla.cjs
 * Exit 0 = pass or not-a-PR; 1 = acceptance line missing.
 */

const ACCEPTANCE_LINE =
  'I have read and agree to the Simmetric Chat Contributor License Agreement (v1.0).';
const OVERRIDE_LABEL = 'cla-signed';

/** Normalize line endings and whitespace, one entry per non-empty line. */
function normalize(value) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}

/** True when the body carries the acceptance line as its own line. */
function hasAcceptance(body) {
  const target = ACCEPTANCE_LINE.toLowerCase();
  return normalize(body).some((line) => line.toLowerCase() === target);
}

function splitList(value) {
  return String(value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Pure decision (self-testable).
 * @returns {{status: 'pass'|'fail'|'skip', reason: string}}
 */
function decide({ eventName, author, body, labels, skipActors }) {
  if (eventName !== 'pull_request') {
    return { status: 'skip', reason: 'not a pull request (the CLA is checked at PR time)' };
  }
  const exempt = splitList(skipActors).map((actor) => actor.toLowerCase());
  if (author && exempt.includes(String(author).toLowerCase())) {
    return { status: 'skip', reason: `actor ${author} is exempt` };
  }
  if (splitList(labels).some((label) => label.toLowerCase() === OVERRIDE_LABEL)) {
    return { status: 'pass', reason: `label ${OVERRIDE_LABEL}` };
  }
  if (hasAcceptance(body)) {
    return { status: 'pass', reason: 'acceptance line present' };
  }
  return { status: 'fail', reason: 'acceptance line missing' };
}

function main() {
  const result = decide({
    eventName: process.env.EVENT_NAME,
    author: process.env.PR_AUTHOR,
    body: process.env.PR_BODY,
    labels: process.env.PR_LABELS,
    skipActors: process.env.SKIP_CLA_ACTORS,
  });

  if (result.status === 'fail') {
    console.error(`✗ CLA check: ${result.reason}`);
    console.error('   Add this line to the pull-request description (CLA.md § acceptance):');
    console.error(`   ${ACCEPTANCE_LINE}`);
    console.error(`   Maintainer override: add the "${OVERRIDE_LABEL}" label.`);
    process.exit(1);
  }

  console.log(`✓ CLA check: ${result.status} — ${result.reason}`);
}

module.exports = {
  ACCEPTANCE_LINE,
  hasAcceptance,
  decide,
};

if (require.main === module) main();
