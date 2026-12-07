#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/nginx-parity-check.cjs
 *
 * INVARIANT: the template overwrites the static config at container boot
 * (`envsubst '$NGINX_MAX_UPLOAD_SIZE $APP_BASE_PATH' <
 * docker/templates/<file>.template > /etc/nginx/http.d/default.conf`), so the
 * static file and its template MUST describe the same topology. A location
 * added to one and not the other is silently discarded on the next
 * `docker compose up` — that is exactly the trap that kept /webstudio
 * answering with the SPA. This gate makes the pair drift-proof instead of
 * remembered.
 *
 * Checks, per variant (nginx.conf and nginx.coolify.conf):
 *   1. static ≡ template after dropping blank/comment lines and normalizing
 *      the upload-size and app-base-path tokens to their static literals
 *      (the base token `${APP_BASE_PATH}sw.js` normalizes to `/sw.js`);
 *   2. the `location` SET is identical between the pair, and (cross-variant)
 *      identical across the two variants — a SET comparison, sorted and
 *      deduplicated: the raw order differs (e.g. /webstudio) and the preview
 *      vhost adds a second `location /`;
 *   3. no `root`, `try_files` or `index` directive anywhere (nginx serves no
 *      static file since Phase 242);
 *   4. `/`, `/assets/`, `= /healthz` and `/sw.js` proxy to Nitro on
 *      127.0.0.1:3000, URI-preserving;
 *   5. `location = /healthz` sets `access_log off;`;
 *   6. `/assets/` adds no `Cache-Control` and no `expires` exists anywhere —
 *      Nitro already emits the single immutable header (MC-1).
 *
 * A missing file is a failure that names the path, never a pass.
 *
 * Zero dependencies. Runs in CI without install.
 *
 * Usage: node scripts/nginx-parity-check.cjs
 * Exit 0 = every invariant holds · Exit 1 = drift.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

const VARIANTS = [
  { name: 'nginx.conf', static: 'docker/nginx.conf', template: 'docker/templates/nginx.conf.template' },
  {
    name: 'nginx.coolify.conf',
    static: 'docker/nginx.coolify.conf',
    template: 'docker/templates/nginx.coolify.conf.template',
  },
];

const UPLOAD_TOKEN = '${NGINX_MAX_UPLOAD_SIZE}';
const UPLOAD_LITERAL = '100m';
const BASE_TOKEN = '${APP_BASE_PATH}';
const BASE_LITERAL = '/';
const NITRO_UPSTREAM = 'proxy_pass http://127.0.0.1:3000;';
const STATIC_SERVING_RE = /^\s*(root|try_files|index)\s/;
const EXPIRES_RE = /^\s*expires\s/;
const LOCATION_RE = /^\s*location\s+(.*?)\s*\{\s*$/;
const REQUIRED_NITRO_LOCATIONS = ['/', '/assets/', '= /healthz', '/sw.js'];

function defaultPairs() {
  return VARIANTS.map((variant) => ({
    name: variant.name,
    staticPath: path.join(REPO_ROOT, variant.static),
    templatePath: path.join(REPO_ROOT, variant.template),
  }));
}

/**
 * Drop blank lines and `#` comment lines, collapse trailing whitespace and
 * map the runtime upload-size token onto the static literal. The result is the
 * comparable body of an nginx fragment.
 */
function normalizeConfig(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'))
    .map((line) => line.split(UPLOAD_TOKEN).join(UPLOAD_LITERAL))
    .map((line) => line.split(BASE_TOKEN).join(BASE_LITERAL))
    .join('\n');
}

function countChar(line, char) {
  return line.split(char).length - 1;
}

/** Every `location <expr> { … }` block, in file order, with its body text. */
function extractLocationBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(LOCATION_RE);
    if (!match) continue;
    const body = [];
    let depth = 0;
    for (let j = i; j < lines.length; j++) {
      body.push(lines[j]);
      depth += countChar(lines[j], '{') - countChar(lines[j], '}');
      if (depth === 0) {
        i = j;
        break;
      }
    }
    blocks.push({ expr: match[1].trim(), body: body.join('\n') });
  }
  return blocks;
}

/** Sorted, deduplicated `location` match expressions — never an ordered list. */
function collectLocations(text) {
  return [...new Set(extractLocationBlocks(text).map((block) => block.expr))].sort();
}

function difference(from, minus) {
  return [...from].filter((item) => !minus.has(item));
}

function firstDifference(left, right) {
  const a = left.split('\n');
  const b = right.split('\n');
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max; i++) {
    if (a[i] !== b[i]) {
      return `line ${i + 1}: static ${JSON.stringify(a[i] ?? '<missing>')} vs template ${JSON.stringify(b[i] ?? '<missing>')}`;
    }
  }
  return 'no differing line (length mismatch)';
}

function readOrFail(pair, key, failures) {
  const file = key === 'static' ? pair.staticPath : pair.templatePath;
  if (!fs.existsSync(file)) {
    failures.push(
      `${pair.name}: ${key} file is missing (${file}) — a missing file is drift, never a pass`
    );
    return null;
  }
  return fs.readFileSync(file, 'utf8');
}

function checkFileDirectives(pair, key, normalized, failures) {
  for (const line of normalized.split('\n')) {
    if (STATIC_SERVING_RE.test(line)) {
      failures.push(`${pair.name}: ${key} still declares a static-serving directive: ${line.trim()}`);
    }
    if (EXPIRES_RE.test(line)) {
      failures.push(`${pair.name}: ${key} still declares: ${line.trim()} (Nitro owns the cache header)`);
    }
  }

  const blocks = extractLocationBlocks(normalized);

  for (const expr of REQUIRED_NITRO_LOCATIONS) {
    const matching = blocks.filter((block) => block.expr === expr);
    if (matching.length === 0) {
      failures.push(`${pair.name}: ${key} has no \`location ${expr}\` block`);
    } else if (!matching.some((block) => block.body.includes(NITRO_UPSTREAM))) {
      failures.push(`${pair.name}: ${key} \`location ${expr}\` does not contain ${NITRO_UPSTREAM}`);
    }
  }

  const healthz = blocks.find((block) => block.expr === '= /healthz');
  if (healthz && !/^\s*access_log\s+off;/m.test(healthz.body)) {
    failures.push(`${pair.name}: ${key} \`location = /healthz\` must set \`access_log off;\``);
  }

  const assets = blocks.find((block) => block.expr === '/assets/');
  if (assets && /add_header\s+Cache-Control/i.test(assets.body)) {
    failures.push(
      `${pair.name}: ${key} \`location /assets/\` adds Cache-Control — Nitro's single immutable header is the only one`
    );
  }

  for (const mapName of ['$http_upgrade $connection_upgrade', '$http_x_forwarded_proto $forwarded_proto']) {
    const count = normalized.split(`map ${mapName}`).length - 1;
    if (count > 1) {
      failures.push(`${pair.name}: ${key} defines \`map ${mapName}\` ${count} times (duplicate map is fatal)`);
    }
  }
}

/**
 * Run every invariant over the given static/template pairs. Returns an array of
 * human-readable failure strings (empty = green). `pairs` defaults to the four
 * files of this repository; the self-test passes a synthetic twin under
 * `os.tmpdir()` to prove the negative case.
 */
function checkParity(pairs = defaultPairs()) {
  const failures = [];
  const perPair = [];

  for (const pair of pairs) {
    const staticRaw = readOrFail(pair, 'static', failures);
    const templateRaw = readOrFail(pair, 'template', failures);
    if (staticRaw === null || templateRaw === null) continue;

    const staticNormalized = normalizeConfig(staticRaw);
    const templateNormalized = normalizeConfig(templateRaw);

    if (staticNormalized !== templateNormalized) {
      failures.push(
        `${pair.name}: static and template drift after normalization — ${firstDifference(staticNormalized, templateNormalized)}`
      );
    }

    const staticLocations = new Set(collectLocations(staticNormalized));
    const templateLocations = new Set(collectLocations(templateNormalized));
    const onlyStatic = difference(staticLocations, templateLocations);
    const onlyTemplate = difference(templateLocations, staticLocations);
    if (onlyStatic.length || onlyTemplate.length) {
      failures.push(
        `${pair.name}: location set drift — static only: [${onlyStatic.join(', ')}]; template only: [${onlyTemplate.join(', ')}]`
      );
    }

    checkFileDirectives(pair, 'static', staticNormalized, failures);
    checkFileDirectives(pair, 'template', templateNormalized, failures);

    perPair.push({ name: pair.name, locations: staticLocations });
  }

  // Cross-variant: both variants must declare the same location inventory.
  for (let i = 1; i < perPair.length; i++) {
    const reference = perPair[0];
    const other = perPair[i];
    const missing = difference(reference.locations, other.locations);
    const extra = difference(other.locations, reference.locations);
    if (missing.length || extra.length) {
      failures.push(
        `${reference.name} vs ${other.name}: cross-variant location drift — only in ${reference.name}: [${missing.join(', ')}]; only in ${other.name}: [${extra.join(', ')}]`
      );
    }
  }

  return failures;
}

function main() {
  const failures = checkParity();

  if (failures.length) {
    console.error(`✗ nginx parity gate — ${failures.length} drift(s):`);
    for (const failure of failures) console.error(`  ${failure}`);
    console.error('\nFix the fragment (or its template); both must describe one topology.');
    process.exit(1);
  }

  const variants = defaultPairs();
  for (const variant of variants) {
    console.log(`✓ ${variant.name}: static ≡ template after normalization`);
  }
  const locations = collectLocations(normalizeConfig(fs.readFileSync(variants[0].staticPath, 'utf8')));
  console.log(`✓ location set identical across variants (${locations.length}): ${locations.join(' | ')}`);
  console.log(`✓ no root/try_files/index directive in any of the ${variants.length * 2} files`);
  console.log(`✓ ${NITRO_UPSTREAM} in /, /assets/, = /healthz, /sw.js`);
  console.log('✓ /assets/ adds no Cache-Control and no expires directive exists');
  console.log('nginx parity gate: OK');
}

if (require.main === module) main();

module.exports = { normalizeConfig, collectLocations, checkParity };
