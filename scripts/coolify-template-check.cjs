#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/coolify-template-check.cjs
 *
 * INVARIANT: templates/compose/simmetric-chat.yaml is the Coolify Service
 * template for the Community build. It must stay a valid, renderable Compose
 * file with exactly six services, pinned images, named volumes and Compose
 * healthchecks — and it must never regress to the deprecated all-in-one
 * patterns (`build:`, `:latest`, `admin123`, `docker.sock`, `ports:`,
 * interpolated crypto keys).
 *
 * The structural half is a line scanner (no YAML dependency). The rendered
 * half delegates the real validation to `docker compose config
 * --format json`, which resolves interpolations AND enforces the Compose
 * schema. A missing file or a missing Docker binary is a named failure,
 * never a silent skip.
 *
 * Usage: node scripts/coolify-template-check.cjs
 * Exit 0 = COOLIFY_TEMPLATE_OK · Exit 1 = one `path: reason` line per failure.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const TEMPLATE_REL = 'templates/compose/simmetric-chat.yaml';
const FIXTURE_REL = 'scripts/coolify-template.fixture.env';
const DEFAULT_EXPECTED_URL = 'https://chat.example.test';
const EXPECTED_SERVICES = ['collector', 'frontend', 'postgres', 'redis', 'server', 'widget'];
const SVG_REL = 'svgs/simmetric-chat.svg';

const AGPL_LINES = [
  '# Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)',
  '# SPDX-License-Identifier: AGPL-3.0-or-later',
];

const METADATA_LINES = [
  '# documentation: https://github.com/studio-simos/simmetric',
  '# slogan: Privacy-first AI chat workspace with hybrid RAG',
  '# category: ai',
  '# tags: ai,chat,rag,llm,self-hosted',
  '# logo: svgs/simmetric-chat.svg',
  '# port: 8080',
  '# amd_only: true',
];

// Patterns the Community template must never carry. `exclude_from_hc` is a
// real Coolify key but the Compose schema rejects it, so it cannot live here.
const FORBIDDEN_SUBSTRINGS = [
  'build:',
  ':latest',
  'admin123',
  'docker.sock',
  'ports:',
  'exclude_from_hc',
  'ENCRYPTION_KEY',
  'API_KEY_HMAC_SECRET',
  'NODE_PATH',
  '/opt/simmetric-',
  '@simmetric-chat/enterprise',
  '@simmetric-chat/saas',
  'HF_ALLOW_REMOTE_MODELS=true',
  'server-storage:/app/server-storage',
];

const PROJECT_IMAGE_REPO_BY_SERVICE = {
  frontend: 'simmetric-chat-frontend-coolify',
  server: 'simmetric-chat-server',
  collector: 'simmetric-chat-collector',
  widget: 'simmetric-chat-widget',
};

const EXPECTED_VOLUMES = [
  'collector-storage',
  'pgdata',
  'redis-data',
  'server-storage',
  'widget-storage',
  'xenova-cache',
];

/**
 * Read fixture env values (`KEY=VALUE` per line, `#` comments ignored).
 * @param {string} text
 * @returns {Record<string, string>}
 */
function parseEnvFile(text) {
  const values = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    values[line.slice(0, idx)] = line.slice(idx + 1);
  }
  return values;
}

/**
 * Render the template through Docker Compose with the fixture env.
 * Throws a named Error on a missing file, a missing Docker binary, a Compose
 * schema/interpolation failure, or invalid JSON.
 * @param {{ repoRoot?: string }} [options]
 * @returns {object} parsed `docker compose config --format json` output
 */
function renderTemplate(options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const templatePath = path.join(repoRoot, TEMPLATE_REL);
  const fixturePath = path.join(repoRoot, FIXTURE_REL);

  if (!fs.existsSync(templatePath)) {
    throw new Error(TEMPLATE_REL + ': missing template file');
  }
  if (!fs.existsSync(fixturePath)) {
    throw new Error(FIXTURE_REL + ': missing fixture env file');
  }

  const result = spawnSync(
    'docker',
    ['compose', '--env-file', fixturePath, '-f', templatePath, 'config', '--format', 'json'],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );

  if (result.error) {
    if (result.error.code === 'ENOENT') {
      throw new Error('docker: docker binary not found on PATH');
    }
    throw new Error('docker: ' + result.error.message);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || '').trim().split('\n')[0] || 'exit ' + result.status;
    throw new Error(TEMPLATE_REL + ': docker compose config failed — ' + detail);
  }

  try {
    return JSON.parse(result.stdout);
  } catch (err) {
    throw new Error(TEMPLATE_REL + ': docker compose config produced invalid JSON — ' + err.message);
  }
}

/**
 * Normalize a Compose service `environment` into a plain object.
 * `docker compose config --format json` usually returns an object, but a
 * `KEY=VALUE` array is also accepted so the check is stable across Compose
 * versions and hand-written fixtures.
 * @param {object|string[]|null|undefined} environment
 * @returns {Record<string, string|null>}
 */
function normalizeEnvironment(environment) {
  if (!environment) return {};
  if (Array.isArray(environment)) {
    const out = {};
    for (const entry of environment) {
      if (typeof entry !== 'string') continue;
      const idx = entry.indexOf('=');
      if (idx === -1) {
        out[entry] = null;
      } else {
        out[entry.slice(0, idx)] = entry.slice(idx + 1);
      }
    }
    return out;
  }
  return environment;
}

/**
 * Split the raw template into service blocks without a YAML parser.
 * Returns `{ <serviceName>: "<block text>" }` in file order.
 * @param {string} templateText
 * @returns {Record<string, string>}
 */
function extractServiceBlocks(templateText) {
  const lines = templateText.replace(/\r\n/g, '\n').split('\n');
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
 * Top-level keys of a mapping section (e.g. `volumes:`), without a YAML parser.
 * @param {string} templateText
 * @param {string} sectionName
 * @returns {string[]}
 */
function extractTopLevelKeys(templateText, sectionName) {
  const lines = templateText.replace(/\r\n/g, '\n').split('\n');
  const keys = [];
  let inSection = false;
  const header = new RegExp('^' + sectionName + ':\\s*$');

  for (const line of lines) {
    if (!inSection) {
      if (header.test(line)) inSection = true;
      continue;
    }
    if (/^[A-Za-z0-9_.-]+:/.test(line)) break;
    const key = line.match(/^  ([A-Za-z0-9_.-]+):/);
    if (key) keys.push(key[1]);
  }
  return keys;
}

/**
 * The `image:` value of a service block, or null.
 * @param {string} block
 * @returns {string|null}
 */
function findImage(block) {
  const match = block.match(/^\s+image:\s*(\S+)\s*$/m);
  return match ? match[1] : null;
}

/**
 * Structural invariants over the raw template text.
 * @param {string} templateText
 * @param {{ repoRoot?: string }} [options]
 * @returns {string[]} `path: reason` failures
 */
function checkStructure(templateText, options = {}) {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const text = templateText.replace(/\r\n/g, '\n');
  const failures = [];

  // 1. AGPL header + Coolify metadata.
  for (const line of AGPL_LINES) {
    if (!text.includes(line)) {
      failures.push(TEMPLATE_REL + ': missing AGPL header line "' + line + '"');
    }
  }
  for (const line of METADATA_LINES) {
    if (!text.includes(line)) {
      failures.push(TEMPLATE_REL + ': missing Coolify metadata "' + line + '"');
    }
  }

  // 2. Exactly the six service names.
  const services = extractServiceBlocks(text);
  const names = Object.keys(services).sort();
  const expectedNames = EXPECTED_SERVICES.slice().sort();
  if (JSON.stringify(names) !== JSON.stringify(expectedNames)) {
    failures.push(
      TEMPLATE_REL +
        ': services must be exactly ' +
        expectedNames.join(', ') +
        ' — found ' +
        (names.join(', ') || '(none)'),
    );
  }

  // 3. Package version is the single source of truth for the image pin.
  let pkgVersion = null;
  try {
    pkgVersion = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
  } catch (err) {
    failures.push(
      'package.json: cannot read version — ' + (err.code === 'ENOENT' ? 'missing file' : err.message),
    );
  }

  // 4. Project images: expected repo per service, concrete semver, equal pin.
  const projectImages = [];
  for (const [name, body] of Object.entries(services)) {
    const image = findImage(body);
    if (!image) {
      failures.push(TEMPLATE_REL + ': service "' + name + '" has no image:');
      continue;
    }
    const match = image.match(/^ghcr\.io\/studio-simos\/(simmetric-chat-[a-z-]+):(.+)$/);
    if (match) projectImages.push({ name, repo: match[1], tag: match[2] });
  }
  for (const [service, repo] of Object.entries(PROJECT_IMAGE_REPO_BY_SERVICE)) {
    const found = projectImages.find((entry) => entry.name === service);
    if (!found) {
      failures.push(TEMPLATE_REL + ': service "' + service + '" must use ghcr.io/studio-simos/' + repo + ':VERSION');
      continue;
    }
    if (found.repo !== repo) {
      failures.push(
        TEMPLATE_REL + ': service "' + service + '" uses ' + found.repo + ' — expected ' + repo,
      );
    }
    if (!/^\d+\.\d+\.\d+$/.test(found.tag)) {
      failures.push(
        TEMPLATE_REL + ': service "' + service + '" image tag "' + found.tag + '" is not a concrete semver',
      );
    }
    if (pkgVersion && found.tag !== pkgVersion) {
      failures.push(
        TEMPLATE_REL +
          ': service "' +
          service +
          '" image tag ' +
          found.tag +
          ' does not match package.json version ' +
          pkgVersion,
      );
    }
  }

  // 5. Pinned infrastructure images.
  const postgresImage = services.postgres ? findImage(services.postgres) : null;
  if (postgresImage !== 'pgvector/pgvector:0.8.7-pg19') {
    failures.push(
      TEMPLATE_REL +
        ': postgres image must be pgvector/pgvector:0.8.7-pg19 — found ' +
        JSON.stringify(postgresImage),
    );
  }
  // 5b. PostgreSQL 18+ mounts the named volume at /var/lib/postgresql.
  if (services.postgres && !/(^|\n)\s+- pgdata:\/var\/lib\/postgresql\s*$/m.test(services.postgres)) {
    failures.push(TEMPLATE_REL + ': postgres volume must mount pgdata:/var/lib/postgresql');
  }
  // 5c. The inline preflight must reject old data before the stock entrypoint.
  if (services.postgres) {
    for (const needle of ['PG_VERSION', 'docs/MIGRATION_SAFETY.md', 'docker-entrypoint.sh']) {
      if (!services.postgres.includes(needle)) {
        failures.push(TEMPLATE_REL + ': postgres preflight is missing "' + needle + '"');
      }
    }
  }
  const redisImage = services.redis ? findImage(services.redis) : null;
  if (redisImage !== 'redis:7.4.12-alpine') {
    failures.push(
      TEMPLATE_REL + ': redis image must be redis:7.4.12-alpine — found ' + JSON.stringify(redisImage),
    );
  }

  // 6. Forbidden patterns anywhere in the template.
  for (const needle of FORBIDDEN_SUBSTRINGS) {
    if (text.includes(needle)) {
      failures.push(TEMPLATE_REL + ': forbidden pattern "' + needle + '"');
    }
  }

  // 7. Load-bearing env per service.
  const requiredEnv = {
    server: [
      'NODE_ENV=production',
      'SEED_BOOTSTRAP_ADMIN=false',
      'ALLOW_REGISTRATION=false',
      'SERVER_URL=${SERVICE_URL_FRONTEND}',
      'ALLOWED_ORIGINS=${SERVICE_URL_FRONTEND}',
    ],
    frontend: ['SERVICE_FQDN_FRONTEND_8080', 'SSR_API_ORIGIN=http://server:3000'],
    collector: [
      'SERVER_URL=http://server:3000',
      'XENOVA_CACHE_DIR=/app/.cache/xenova',
    ],
    widget: ['SERVER_URL=http://server:3000'],
  };
  for (const [service, needles] of Object.entries(requiredEnv)) {
    if (!services[service]) continue; // already reported by the set comparison
    for (const needle of needles) {
      if (!services[service].includes(needle)) {
        failures.push(TEMPLATE_REL + ': service "' + service + '" is missing "' + needle + '"');
      }
    }
  }
  // 7b. Redis requires a password and every client uses the same magic var.
  for (const needle of [
    'REDIS_URL=redis://:${SERVICE_PASSWORD_REDIS}@redis:6379',
    'REDIS_PASSWORD=${SERVICE_PASSWORD_REDIS:?',
    'docker-entrypoint.sh redis-server',
    '--requirepass "$${REDIS_PASSWORD:?REDIS_PASSWORD is required}"',
    'REDISCLI_AUTH=$${REDIS_PASSWORD:?REDIS_PASSWORD is required}',
  ]) {
    if (!text.includes(needle)) {
      failures.push(TEMPLATE_REL + ': missing Redis auth "' + needle + '"');
    }
  }

  for (const needle of [
    'SERVER_URL=${SERVICE_URL_FRONTEND_8080}',
    'ALLOWED_ORIGINS=${SERVICE_URL_FRONTEND_8080}',
  ]) {
    if (text.includes(needle)) {
      failures.push(TEMPLATE_REL + ': forbidden public URL form "' + needle + '"');
    }
  }

  // 8. Six top-level volumes, and a healthcheck on every service.
  const volumes = extractTopLevelKeys(text, 'volumes').sort();
  if (JSON.stringify(volumes) !== JSON.stringify(EXPECTED_VOLUMES)) {
    failures.push(
      TEMPLATE_REL +
        ': top-level volumes must be exactly ' +
        EXPECTED_VOLUMES.slice().sort().join(', ') +
        ' — found ' +
        (volumes.join(', ') || '(none)'),
    );
  }
  for (const name of expectedNames) {
    if (services[name] && !/(^|\n)\s+healthcheck:/.test(services[name])) {
      failures.push(TEMPLATE_REL + ': service "' + name + '" has no healthcheck');
    }
  }

  // 9. The logo must exist and carry the AGPL header.
  const svgPath = path.join(repoRoot, SVG_REL);
  if (!fs.existsSync(svgPath)) {
    failures.push(SVG_REL + ': missing file');
  } else if (!fs.readFileSync(svgPath, 'utf8').includes('SPDX-License-Identifier: AGPL-3.0-or-later')) {
    failures.push(SVG_REL + ': missing SPDX-License-Identifier: AGPL-3.0-or-later');
  }

  return failures;
}

/**
 * Invariants over the rendered Compose JSON.
 * @param {object} renderedJson
 * @param {{ expectedUrl?: string }} [options]
 * @returns {string[]} `path: reason` failures
 */
function checkRendered(renderedJson, options = {}) {
  const expectedUrl = options.expectedUrl || DEFAULT_EXPECTED_URL;
  const failures = [];
  const services = renderedJson && renderedJson.services ? renderedJson.services : {};

  const names = Object.keys(services).sort();
  const expectedNames = EXPECTED_SERVICES.slice().sort();
  if (JSON.stringify(names) !== JSON.stringify(expectedNames)) {
    failures.push(
      'services: expected exactly ' + expectedNames.join(', ') + ' — found ' + (names.join(', ') || '(none)'),
    );
  }

  const serverEnv = normalizeEnvironment(services.server && services.server.environment);
  const serverExpectations = {
    NODE_ENV: 'production',
    SEED_BOOTSTRAP_ADMIN: 'false',
    ALLOW_REGISTRATION: 'false',
    SERVER_URL: expectedUrl,
    ALLOWED_ORIGINS: expectedUrl,
  };
  for (const [key, expected] of Object.entries(serverExpectations)) {
    if (serverEnv[key] !== expected) {
      failures.push(
        'services.server.environment.' +
          key +
          ': expected ' +
          JSON.stringify(expected) +
          ' — found ' +
          JSON.stringify(serverEnv[key]),
      );
    }
  }

  const frontendEnv = normalizeEnvironment(services.frontend && services.frontend.environment);
  if (frontendEnv.SSR_API_ORIGIN !== 'http://server:3000') {
    failures.push(
      'services.frontend.environment.SSR_API_ORIGIN: expected "http://server:3000" — found ' +
        JSON.stringify(frontendEnv.SSR_API_ORIGIN),
    );
  }

  for (const service of ['collector', 'widget']) {
    const env = normalizeEnvironment(services[service] && services[service].environment);
    if (env.SERVER_URL !== 'http://server:3000') {
      failures.push(
        'services.' +
          service +
          '.environment.SERVER_URL: expected "http://server:3000" — found ' +
          JSON.stringify(env.SERVER_URL),
      );
    }
  }

  const redisEnv = normalizeEnvironment(services.redis && services.redis.environment);
  if (!redisEnv.REDIS_PASSWORD) {
    failures.push(
      'services.redis.environment.REDIS_PASSWORD: expected a non-empty generated password',
    );
  }
  const redisCommand = JSON.stringify((services.redis && services.redis.command) || []);
  if (!redisCommand.includes('docker-entrypoint.sh')) {
    failures.push(
      'services.redis.command: expected the image entrypoint (privilege drop) — found ' +
        redisCommand,
    );
  }

  for (const name of expectedNames) {
    const service = services[name];
    if (!service) continue;
    if (!service.healthcheck) {
      failures.push('services.' + name + '.healthcheck: missing');
    }
    if (Array.isArray(service.ports) && service.ports.length > 0) {
      failures.push('services.' + name + '.ports: host port bindings are forbidden — found ' + JSON.stringify(service.ports));
    }
  }

  const volumes = renderedJson && renderedJson.volumes ? Object.keys(renderedJson.volumes).sort() : [];
  const expectedVolumes = EXPECTED_VOLUMES.slice().sort();
  if (JSON.stringify(volumes) !== JSON.stringify(expectedVolumes)) {
    failures.push(
      'volumes: expected exactly ' +
        expectedVolumes.join(', ') +
        ' — found ' +
        (volumes.join(', ') || '(none)'),
    );
  }

  return failures;
}

function main() {
  const templatePath = path.join(REPO_ROOT, TEMPLATE_REL);
  let templateText;
  try {
    templateText = fs.readFileSync(templatePath, 'utf8');
  } catch (err) {
    console.error(
      TEMPLATE_REL + ': cannot read template — ' + (err.code === 'ENOENT' ? 'missing file' : err.message),
    );
    return 1;
  }

  const structural = checkStructure(templateText, { repoRoot: REPO_ROOT });
  if (structural.length > 0) {
    for (const failure of structural) console.error(failure);
    return 1;
  }

  let expectedUrl = DEFAULT_EXPECTED_URL;
  try {
    const fixture = parseEnvFile(fs.readFileSync(path.join(REPO_ROOT, FIXTURE_REL), 'utf8'));
    if (fixture.SERVICE_URL_FRONTEND) expectedUrl = fixture.SERVICE_URL_FRONTEND;
  } catch {
    // renderTemplate reports the missing fixture with its own named failure.
  }

  let rendered;
  try {
    rendered = renderTemplate({ repoRoot: REPO_ROOT });
  } catch (err) {
    console.error(err.message);
    return 1;
  }

  const renderedFailures = checkRendered(rendered, { expectedUrl });
  if (renderedFailures.length > 0) {
    for (const failure of renderedFailures) console.error(failure);
    return 1;
  }

  console.log('COOLIFY_TEMPLATE_OK');
  return 0;
}

if (require.main === module) {
  process.exit(main());
}

module.exports = {
  checkStructure,
  checkRendered,
  normalizeEnvironment,
  renderTemplate,
  parseEnvFile,
  main,
  REPO_ROOT,
  TEMPLATE_REL,
};
