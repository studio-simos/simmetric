#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/compose-url-check.cjs.
 *
 * A gate that never fails on the shape it forbids is not a gate. This suite is
 * Docker-free and in-memory: it imports the gate's pure validators and proves
 * each forbidden mutation is rejected by name.
 *
 *  (a) positive controls — synthetic stock/coolify/template fixtures pass, and
 *      the three real compose files pass checkTexts;
 *  (b) stock server SERVER_URL override fails;
 *  (c) missing collector internal URL fails;
 *  (d) a `www.` SERVER_URL value fails in a tier service;
 *  (e) coolify server that resolves to the internal URL fails;
 *  (f) the template server must keep SERVICE_URL_FRONTEND.
 *
 * The real render is owned by Docker Compose in CI, never spawned here.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const {
  checkStockPosture,
  checkCoolifyPosture,
  checkTemplatePosture,
  checkTexts,
  STOCK_REL,
  COOLIFY_REL,
  TEMPLATE_REL,
} = require('./compose-url-check.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

function assertFailure(label, failures, token) {
  assert(
    failures.some((failure) => failure.includes(token)),
    `${label}: expected a failure naming "${token}", got:\n${failures.join('\n') || '(none)'}`,
  );
  console.log(`PASS ${label}: rejected with a "${token}" reason`);
}

// ── Fixtures (2-space services, 4-space environment, 6-space entries) ──
const STOCK_OK = [
  'services:',
  '  server:',
  '    environment:',
  '      - NODE_ENV=production',
  '      - COLLECTOR_URL=http://collector:3210',
  '  collector:',
  '    environment:',
  '      - NODE_ENV=production',
  '      - SERVER_URL=http://server:3000',
  '  widget:',
  '    environment:',
  '      - NODE_ENV=production',
  '      - SERVER_URL=http://server:3000',
].join('\n');

const COOLIFY_OK = [
  'services:',
  '  server:',
  '    environment:',
  '      - NODE_ENV=production',
  '      - SERVER_URL=${APP_URL:?Set APP_URL to the public https:// origin}',
  '  collector:',
  '    environment:',
  '      - SERVER_URL=http://server:3000',
  '  widget:',
  '    environment:',
  '      - SERVER_URL=http://server:3000',
].join('\n');

const TEMPLATE_OK = [
  'services:',
  '  server:',
  '    environment:',
  '      - SERVER_URL=${SERVICE_URL_FRONTEND}',
  '  collector:',
  '    environment:',
  '      - SERVER_URL=http://server:3000',
  '  widget:',
  '    environment:',
  '      - SERVER_URL=http://server:3000',
].join('\n');

// (a) positive controls — the pure validators accept compliant fixtures.
assert.deepStrictEqual(checkStockPosture(STOCK_OK), [], 'compliant stock fixture must pass');
console.log('PASS (a1) a compliant stock compose fixture passes');
assert.deepStrictEqual(checkCoolifyPosture(COOLIFY_OK), [], 'compliant coolify fixture must pass');
console.log('PASS (a2) a compliant coolify compose fixture passes');
assert.deepStrictEqual(checkTemplatePosture(TEMPLATE_OK), [], 'compliant template fixture must pass');
console.log('PASS (a3) a compliant template fixture passes');

// (a4) the three real compose files pass checkTexts (Docker-free proof).
const realTexts = {};
for (const rel of [STOCK_REL, COOLIFY_REL, TEMPLATE_REL]) {
  realTexts[rel] = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}
const realFailures = checkTexts(realTexts);
assert.deepStrictEqual(realFailures, [], `real compose files must pass, got:\n${realFailures.join('\n')}`);
console.log('PASS (a4) the three real compose files pass checkTexts');

// (b) stock server override must fail.
const stockOverride = STOCK_OK.replace(
  '      - NODE_ENV=production\n',
  '      - NODE_ENV=production\n      - SERVER_URL=http://server:3000\n',
);
assertFailure('(b) stock server SERVER_URL override', checkStockPosture(stockOverride), 'must NOT override SERVER_URL');

// (c) a server that drops its public SERVER_URL while collector loses the internal one.
const stockMissingCollector = STOCK_OK.replace(
  '  collector:\n    environment:\n      - NODE_ENV=production\n      - SERVER_URL=http://server:3000\n',
  '  collector:\n    environment:\n      - NODE_ENV=production\n',
);
assertFailure(
  '(c) collector without the internal URL',
  checkStockPosture(stockMissingCollector),
  'collector',
);

// (d) a www host in a SERVER_URL value must fail.
const stockWww = STOCK_OK.replace(
  '      - SERVER_URL=http://server:3000\n  widget:',
  '      - SERVER_URL=https://www.simmetric.chat\n  widget:',
);
assertFailure('(d) www SERVER_URL value', checkStockPosture(stockWww), 'www.');

// (e) coolify server that resolves to the internal URL must fail.
const coolifyInternal = COOLIFY_OK.replace(
  'SERVER_URL=${APP_URL:?Set APP_URL to the public https:// origin}',
  'SERVER_URL=http://server:3000',
);
assertFailure('(e) coolify server on the internal URL', checkCoolifyPosture(coolifyInternal), 'internal');

// (f) the template server must keep SERVICE_URL_FRONTEND.
const templateDrift = TEMPLATE_OK.replace(
  '- SERVER_URL=${SERVICE_URL_FRONTEND}',
  '- SERVER_URL=${SERVICE_URL_FRONTEND_8080}',
);
assertFailure('(f) template server drift', checkTemplatePosture(templateDrift), 'SERVICE_URL_FRONTEND');

console.log('\ncompose url self-test: OK');
