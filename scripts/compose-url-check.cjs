#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/compose-url-check.cjs
 *
 * INVARIANT (Phase 267, DEBT-04 / D-02): SERVER_URL is ONE public apex truth
 * in a web deployment, and `www.` is never an app origin — it is only the
 * Resend email link-tracking host. This gate pins the per-service posture of
 * the three shipped compose artifacts:
 *
 *   1. stock docker/docker-compose.yml — the `server` service carries NO
 *      SERVER_URL override (env_file supplies the operator's public apex);
 *      `collector` and `widget` keep the internal http://server:3000 because
 *      they call the API server-to-server inside the compose network.
 *   2. docker/docker-compose.coolify.yml — the `server` SERVER_URL resolves
 *      from `${APP_URL...}` (the operator's public origin); `collector` and
 *      `widget` keep the internal URL.
 *   3. templates/compose/simmetric-chat.yaml — the `server` SERVER_URL stays
 *      `${SERVICE_URL_FRONTEND}`; `collector` and `widget` keep the internal
 *      URL.
 *   4. no SERVER_URL assignment VALUE in any of the three files contains a
 *      `www.` host.
 *
 * Scope: compose files only. Free-form doc prose is NOT scanned — the docs
 * intentionally name www.simmetric.chat as the Resend host.
 *
 * Zero dependencies (no YAML library): a line scanner with the same shape as
 * scripts/coolify-template-check.cjs.
 *
 * Usage: node scripts/compose-url-check.cjs
 * Exit 0 = COMPOSE_URL_OK · Exit 1 = one `path: reason` line per failure.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

const STOCK_REL = 'docker/docker-compose.yml';
const COOLIFY_REL = 'docker/docker-compose.coolify.yml';
const TEMPLATE_REL = 'templates/compose/simmetric-chat.yaml';

const INTERNAL_SERVER_URL = 'http://server:3000';
const COOLIFY_PUBLIC_TOKEN = '${APP_URL';
const TEMPLATE_PUBLIC_TOKEN = '${SERVICE_URL_FRONTEND}';
const WWW_PATTERN = /www\./i;

/**
 * Split a compose text into service blocks without a YAML parser.
 * Only lines at exactly two-space indentation under `services:` start a block;
 * commented-out service blocks (prefixed with `#`) are ignored.
 * @param {string} text
 * @returns {Record<string, string>}
 */
function extractServiceBlocks(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks = {};
  let inServices = false;
  let current = null;

  for (const line of lines) {
    if (!inServices) {
      if (/^services:\s*$/.test(line)) inServices = true;
      continue;
    }
    // A top-level key (no leading spaces) ends the services section.
    if (/^[A-Za-z0-9_.-]+:/.test(line)) break;
    const key = line.match(/^  ([A-Za-z0-9_-]+):\s*$/);
    if (key) {
      current = key[1];
      blocks[current] = [];
      continue;
    }
    if (current) blocks[current].push(line);
  }

  const out = {};
  for (const [name, body] of Object.entries(blocks)) out[name] = body.join('\n');
  return out;
}

/**
 * Extract the `environment:` entries of a service block.
 * Handles the list form (`- KEY=VALUE`) the three artifacts use and the
 * mapping form (`KEY: VALUE`) for robustness.
 * @param {string} block
 * @returns {{ key: string, value: string }[]}
 */
function extractEnvironment(block) {
  const lines = block.replace(/\r\n/g, '\n').split('\n');
  const entries = [];
  let envIndent = -1;

  for (const line of lines) {
    if (envIndent === -1) {
      const match = line.match(/^(\s*)environment:\s*$/);
      if (match) envIndent = match[1].length;
      continue;
    }
    if (!line.trim()) continue;
    if (line.trim().startsWith('#')) continue;
    const indent = line.match(/^(\s*)/)[1].length;
    if (indent <= envIndent) break;

    let entry = line.trim();
    if (entry.startsWith('- ')) entry = entry.slice(2).trim();
    // Strip one pair of surrounding quotes so a quoted `- "KEY=VALUE"` yields
    // the same key as the unquoted form.
    if (entry.startsWith('"') || entry.startsWith("'")) entry = entry.slice(1);
    if (entry.endsWith('"') || entry.endsWith("'")) entry = entry.slice(0, -1);

    const eq = entry.indexOf('=');
    const colon = entry.indexOf(':');
    let key;
    let value;
    if (eq !== -1 && (colon === -1 || eq < colon)) {
      key = entry.slice(0, eq).trim();
      value = entry.slice(eq + 1).trim();
    } else if (colon !== -1) {
      key = entry.slice(0, colon).trim();
      value = entry.slice(colon + 1).trim();
    } else {
      continue;
    }
    entries.push({ key, value });
  }

  return entries;
}

/**
 * The SERVER_URL value of a service block, or null when absent.
 * @param {string} block
 * @returns {string|null}
 */
function findServerUrl(block) {
  const entry = extractEnvironment(block).find((item) => item.key === 'SERVER_URL');
  return entry ? entry.value : null;
}

/**
 * Assert internal collector/widget URLs and no www in a parsed service map.
 * @param {string} rel
 * @param {Record<string, string>} services
 * @returns {string[]} `path: reason` failures
 */
function checkTiersAndWww(rel, services) {
  const failures = [];

  for (const service of ['collector', 'widget']) {
    const block = services[service];
    if (block === undefined) {
      failures.push(rel + ': service "' + service + '" is missing');
      continue;
    }
    const value = findServerUrl(block);
    if (value !== INTERNAL_SERVER_URL) {
      failures.push(
        rel +
          ': service "' +
          service +
          '" SERVER_URL must be the internal "' +
          INTERNAL_SERVER_URL +
          '" — found ' +
          JSON.stringify(value),
      );
    }
  }

  for (const [service, block] of Object.entries(services)) {
    const value = findServerUrl(block);
    if (value !== null && WWW_PATTERN.test(value)) {
      failures.push(
        rel +
          ': service "' +
          service +
          '" SERVER_URL must never be a www. host — found ' +
          JSON.stringify(value),
      );
    }
  }

  return failures;
}

/**
 * Stock compose posture: no server override, internal collector/widget.
 * @param {string} text
 * @param {string} [rel]
 * @returns {string[]}
 */
function checkStockPosture(text, rel = STOCK_REL) {
  const services = extractServiceBlocks(text);
  const failures = [];

  const server = services.server;
  if (server === undefined) {
    failures.push(rel + ': service "server" is missing');
  } else {
    const value = findServerUrl(server);
    if (value !== null) {
      failures.push(
        rel +
          ': the stock server service must NOT override SERVER_URL (env_file supplies the public apex) — found ' +
          JSON.stringify(value),
      );
    }
  }

  return failures.concat(checkTiersAndWww(rel, services));
}

/**
 * Coolify compose posture: server resolves from APP_URL, internal collector/widget.
 * @param {string} text
 * @param {string} [rel]
 * @returns {string[]}
 */
function checkCoolifyPosture(text, rel = COOLIFY_REL) {
  const services = extractServiceBlocks(text);
  const failures = [];

  const server = services.server;
  if (server === undefined) {
    failures.push(rel + ': service "server" is missing');
  } else {
    const value = findServerUrl(server);
    if (value === null || !value.includes(COOLIFY_PUBLIC_TOKEN)) {
      failures.push(
        rel +
          ': server SERVER_URL must resolve from ' +
          COOLIFY_PUBLIC_TOKEN +
          '...} (the public origin) — found ' +
          JSON.stringify(value),
      );
    }
    if (value === INTERNAL_SERVER_URL) {
      failures.push(
        rel + ': server SERVER_URL must be the public origin, not the internal ' + INTERNAL_SERVER_URL,
      );
    }
  }

  return failures.concat(checkTiersAndWww(rel, services));
}

/**
 * Coolify service template posture: server consumes SERVICE_URL_FRONTEND,
 * internal collector/widget.
 * @param {string} text
 * @param {string} [rel]
 * @returns {string[]}
 */
function checkTemplatePosture(text, rel = TEMPLATE_REL) {
  const services = extractServiceBlocks(text);
  const failures = [];

  const server = services.server;
  if (server === undefined) {
    failures.push(rel + ': service "server" is missing');
  } else {
    const value = findServerUrl(server);
    if (value === null || !value.includes(TEMPLATE_PUBLIC_TOKEN)) {
      failures.push(
        rel +
          ': server SERVER_URL must stay ' +
          TEMPLATE_PUBLIC_TOKEN +
          ' — found ' +
          JSON.stringify(value),
      );
    }
  }

  return failures.concat(checkTiersAndWww(rel, services));
}

/**
 * Run every posture check against a map of file path → text.
 * @param {Record<string, string>} texts keyed by repo-relative path
 * @returns {string[]}
 */
function checkTexts(texts) {
  const failures = [];
  failures.push(...checkStockPosture(texts[STOCK_REL], STOCK_REL));
  failures.push(...checkCoolifyPosture(texts[COOLIFY_REL], COOLIFY_REL));
  failures.push(...checkTemplatePosture(texts[TEMPLATE_REL], TEMPLATE_REL));
  return failures;
}

function main() {
  const rels = [STOCK_REL, COOLIFY_REL, TEMPLATE_REL];
  const texts = {};
  for (const rel of rels) {
    try {
      texts[rel] = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    } catch (err) {
      console.error(rel + ': cannot read — ' + (err.code === 'ENOENT' ? 'missing file' : err.message));
      return 1;
    }
  }

  const failures = checkTexts(texts);
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    return 1;
  }

  console.log('COMPOSE_URL_OK');
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  extractServiceBlocks,
  extractEnvironment,
  findServerUrl,
  checkStockPosture,
  checkCoolifyPosture,
  checkTemplatePosture,
  checkTexts,
  main,
  REPO_ROOT,
  STOCK_REL,
  COOLIFY_REL,
  TEMPLATE_REL,
  INTERNAL_SERVER_URL,
};
