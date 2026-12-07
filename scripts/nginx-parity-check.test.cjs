#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/nginx-parity-check.cjs.
 *
 * (a) the real repository is green (the gate exits 0 and prints its OK line);
 * (b) a synthetic twin with one `location` removed from the static file FAILS,
 *     and the failure names the missing location — the negative case is
 *     asserted, not described;
 * (c) the upload-size runtime token and the static literal normalize to the
 *     same string;
 * (d) the app-base-path token and the static `/` literal normalize to the same
 *     string, quotes included — the root deployment and a `/next/` template
 *     share one comparable body.
 *
 * Fixtures live under `os.tmpdir()`, never under `.planning/` (gitignored).
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gate = path.join(__dirname, 'nginx-parity-check.cjs');
const { normalizeConfig, collectLocations, checkParity } = require(gate);

// (a) real-repo run
const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
assert.match(stdout, /nginx parity gate: OK/);
console.log('PASS (a) real-repo nginx pairs are in parity: ' + stdout.trim().split('\n').pop());

// (b) negative fixture: the same twin, minus /sw.js in the static file
const fixture = [
  'server {',
  '    listen 8080;',
  '    location /assets/ {',
  '        proxy_pass http://127.0.0.1:3000;',
  '        proxy_http_version 1.1;',
  '    }',
  '    location = /healthz {',
  '        proxy_pass http://127.0.0.1:3000;',
  '        proxy_http_version 1.1;',
  '        access_log off;',
  '    }',
  '    location / {',
  '        proxy_pass http://127.0.0.1:3000;',
  '        proxy_http_version 1.1;',
  '    }',
  '    location /sw.js {',
  '        proxy_pass http://127.0.0.1:3000;',
  '        proxy_http_version 1.1;',
  '    }',
  '}',
  '',
].join('\n');
const staticWithoutSwJs = fixture.replace(/ {4}location \/sw\.js \{\n(?:.*\n)*? {4}\}\n/, '');

const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nginx-parity-'));
try {
  const staticPath = path.join(fixtureDir, 'nginx.conf');
  const templatePath = path.join(fixtureDir, 'nginx.conf.template');
  fs.writeFileSync(staticPath, staticWithoutSwJs);
  fs.writeFileSync(templatePath, fixture);

  const failures = checkParity([{ name: 'fixture', staticPath, templatePath }]);
  assert(
    failures.some((failure) => failure.includes('/sw.js')),
    `expected a failure naming /sw.js, got:\n${failures.join('\n')}`
  );
  console.log('PASS (b) a location removed from the static twin fails and names /sw.js');
} finally {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
}

// (c) token normalization symmetry
assert.strictEqual(
  normalizeConfig('    client_max_body_size ${NGINX_MAX_UPLOAD_SIZE};\n'),
  normalizeConfig('    client_max_body_size 100m;\n')
);
console.log('PASS (c) ${NGINX_MAX_UPLOAD_SIZE} and 100m normalize identically');

// (d) app-base-path token symmetry (quotes included): the tokenized template
// block must normalize to exactly the static root block, so the location set
// stays `/sw.js` and the static ≡ template equality does not drift.
assert.strictEqual(
  normalizeConfig(
    '    location ${APP_BASE_PATH}sw.js {\n' +
      '        add_header Service-Worker-Allowed "${APP_BASE_PATH}" always;\n'
  ),
  normalizeConfig(
    '    location /sw.js {\n' +
      '        add_header Service-Worker-Allowed "/" always;\n'
  )
);
console.log('PASS (d) ${APP_BASE_PATH} and / normalize identically (quotes included)');

// (e) the REAL templates must keep the base token (WR-05): normalization is
// exactly what hides a template reverted to a hardcoded `/sw.js`, so pin the
// token in the shipped files themselves — a revert cannot stay green.
const repoRoot = path.resolve(__dirname, '..');
for (const template of [
  'docker/templates/nginx.conf.template',
  'docker/templates/nginx.coolify.conf.template',
]) {
  const source = fs.readFileSync(path.join(repoRoot, template), 'utf8');
  assert(
    source.includes('location ${APP_BASE_PATH}sw.js'),
    `${template} must keep the base-path token in the worker location`
  );
  assert(
    source.includes('Service-Worker-Allowed "${APP_BASE_PATH}"'),
    `${template} must keep the base-path token in Service-Worker-Allowed`
  );
}
console.log('PASS (e) both nginx templates keep the ${APP_BASE_PATH} worker token');

// Sanity: location collection is a sorted, deduplicated set (the preview vhost
// declares a second `location /`, which must collapse).
assert.deepStrictEqual(collectLocations('location / {\n}\nlocation /assets/ {\n}\nlocation / {\n}\n'), [
  '/',
  '/assets/',
]);

console.log('\nnginx parity self-test: OK');
