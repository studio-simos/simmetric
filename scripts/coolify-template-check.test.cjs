#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/coolify-template-check.cjs.
 *
 * A gate that never fails on the shape it forbids is not a gate. This suite is
 * Docker-free by design: it imports the gate's pure functions and proves the
 * detector rejects each forbidden mutation by name.
 *
 *  (a) positive control — the real template passes checkStructure;
 *  (b) negative fixtures — SEED_BOOTSTRAP_ADMIN, ALLOW_REGISTRATION, :latest,
 *      build:, admin123, the port-specific SERVICE_URL_FRONTEND_8080, a
 *      deleted top-level volume, HF_ALLOW_REMOTE_MODELS=true, a collector
 *      server-storage mount, and a Redis command without auth;
 *  (c) rendered invariants — a wrong SERVER_URL and a non-empty ports array;
 *  (d) normalizeEnvironment symmetry.
 *
 * The real `docker compose config` render is owned by the explicit
 * `compose-config` CI step, never spawned here. Fixtures are in memory; no
 * temp files and no `.planning/` writes.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const gate = path.join(__dirname, 'coolify-template-check.cjs');
const { checkStructure, checkRendered, normalizeEnvironment, TEMPLATE_REL } = require(gate);

const REPO_ROOT = path.resolve(__dirname, '..');
const template = fs.readFileSync(path.join(REPO_ROOT, TEMPLATE_REL), 'utf8');
const pkgVersion = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;

/**
 * Assert that a mutated template is rejected with a failure naming `token`.
 * A mutation that silently fails to apply is itself a test failure: the
 * token is then absent and this assertion fails loudly.
 */
function assertStructuralFailure(label, mutated, token) {
  const failures = checkStructure(mutated, { repoRoot: REPO_ROOT });
  assert(
    failures.some((failure) => failure.includes(token)),
    `${label}: expected a failure naming "${token}", got:\n${failures.join('\n') || '(none)'}`,
  );
  console.log(`PASS ${label}: rejected with a "${token}" reason`);
}

// (a) positive control — the Docker-free proof the real template is green.
const baseline = checkStructure(template, { repoRoot: REPO_ROOT });
assert.deepStrictEqual(
  baseline,
  [],
  `real template must pass checkStructure, got:\n${baseline.join('\n')}`,
);
console.log('PASS (a) real Coolify template passes checkStructure without Docker');

// (b) negative fixtures — one invariant broken at a time.
assertStructuralFailure(
  '(b1) SEED_BOOTSTRAP_ADMIN not false',
  template.replace('SEED_BOOTSTRAP_ADMIN=false', 'SEED_BOOTSTRAP_ADMIN=true'),
  'SEED_BOOTSTRAP_ADMIN',
);

assertStructuralFailure(
  '(b2) ALLOW_REGISTRATION not false',
  template.replace('ALLOW_REGISTRATION=false', 'ALLOW_REGISTRATION=true'),
  'ALLOW_REGISTRATION',
);

assertStructuralFailure(
  '(b3) frontend image on :latest',
  template.replace(
    `simmetric-chat-frontend-coolify:${pkgVersion}`,
    'simmetric-chat-frontend-coolify:latest',
  ),
  'latest',
);

assertStructuralFailure(
  '(b4) build: under the widget block',
  template.replace('  widget:\n', '  widget:\n    build: .\n'),
  'build:',
);

assertStructuralFailure(
  '(b5) admin123 in a comment',
  `${template}\n# admin123\n`,
  'admin123',
);

assertStructuralFailure(
  '(b6) port-specific SERVICE_URL_FRONTEND_8080',
  template.replace('SERVER_URL=${SERVICE_URL_FRONTEND}', 'SERVER_URL=${SERVICE_URL_FRONTEND_8080}'),
  'SERVICE_URL_FRONTEND_8080',
);

assertStructuralFailure(
  '(b7) missing top-level volume pgdata',
  template.replace('  pgdata:\n', ''),
  'pgdata',
);

assertStructuralFailure(
  '(b8) HF_ALLOW_REMOTE_MODELS=true',
  template.replace(
    '      - EMBEDDING_PROVIDER=local\n',
    '      - EMBEDDING_PROVIDER=local\n      - HF_ALLOW_REMOTE_MODELS=true\n',
  ),
  'HF_ALLOW_REMOTE_MODELS=true',
);

assertStructuralFailure(
  '(b9) collector mounts server-storage',
  template.replace(
    '      - xenova-cache:/app/.cache/xenova\n',
    '      - xenova-cache:/app/.cache/xenova\n      - server-storage:/app/server-storage\n',
  ),
  'server-storage:/app/server-storage',
);

assertStructuralFailure(
  '(b10) Redis command without auth',
  template.replace(' --requirepass "$${REDIS_PASSWORD:?REDIS_PASSWORD is required}"', ''),
  '--requirepass',
);

assertStructuralFailure(
  '(b11) old postgres image tag',
  template.replace('pgvector/pgvector:0.8.7-pg19', 'pgvector/pgvector:0.8.7-pg16'),
  'pg16',
);

assertStructuralFailure(
  '(b12) old postgres mount path',
  template.replace('pgdata:/var/lib/postgresql\n', 'pgdata:/var/lib/postgresql/data\n'),
  'pgdata:/var/lib/postgresql',
);

assertStructuralFailure(
  '(b13) missing PG_VERSION preflight token',
  template.replaceAll('PG_VERSION', 'PGVERSION'),
  'PG_VERSION',
);

assertStructuralFailure(
  '(b14) missing stock entrypoint preflight token',
  template.replace('docker-entrypoint.sh', ''),
  'docker-entrypoint.sh',
);

// (c) rendered invariants — synthetic render, no Docker.
const EXPECTED_URL = 'https://chat.example.test';

function renderedFixture() {
  const healthy = { test: ['CMD', 'true'] };
  return {
    services: {
      collector: {
        environment: { SERVER_URL: 'http://server:3000' },
        healthcheck: healthy,
      },
      frontend: {
        environment: { SSR_API_ORIGIN: 'http://server:3000' },
        healthcheck: healthy,
      },
      postgres: { environment: {}, healthcheck: healthy },
      redis: {
        environment: { REDIS_PASSWORD: 'fixture-redis-password' },
        command: ['sh', '-c', 'exec docker-entrypoint.sh redis-server'],
        healthcheck: healthy,
      },
      server: {
        environment: {
          NODE_ENV: 'production',
          SEED_BOOTSTRAP_ADMIN: 'false',
          ALLOW_REGISTRATION: 'false',
          SERVER_URL: EXPECTED_URL,
          ALLOWED_ORIGINS: EXPECTED_URL,
        },
        healthcheck: healthy,
      },
      widget: {
        environment: { SERVER_URL: 'http://server:3000' },
        healthcheck: healthy,
      },
    },
    volumes: {
      'collector-storage': {},
      pgdata: {},
      'redis-data': {},
      'server-storage': {},
      'widget-storage': {},
      'xenova-cache': {},
    },
  };
}

const renderedBaseline = checkRendered(renderedFixture(), { expectedUrl: EXPECTED_URL });
assert.deepStrictEqual(
  renderedBaseline,
  [],
  `synthetic render must pass checkRendered, got:\n${renderedBaseline.join('\n')}`,
);
console.log('PASS (c0) a synthetic valid render passes checkRendered');

const wrongUrl = renderedFixture();
wrongUrl.services.server.environment.SERVER_URL = 'https://wrong.example';
const wrongUrlFailures = checkRendered(wrongUrl, { expectedUrl: EXPECTED_URL });
assert(
  wrongUrlFailures.some((failure) => failure.includes('SERVER_URL')),
  `expected a SERVER_URL failure, got:\n${wrongUrlFailures.join('\n') || '(none)'}`,
);
console.log('PASS (c1) checkRendered rejects a wrong SERVER_URL');

const openPort = renderedFixture();
openPort.services.postgres.ports = ['5432:5432'];
const openPortFailures = checkRendered(openPort, { expectedUrl: EXPECTED_URL });
assert(
  openPortFailures.some((failure) => failure.includes('ports')),
  `expected a ports failure, got:\n${openPortFailures.join('\n') || '(none)'}`,
);
console.log('PASS (c2) checkRendered rejects a non-empty ports array');

const redisNoEntrypoint = renderedFixture();
redisNoEntrypoint.services.redis.command = ['sh', '-c', 'exec redis-server'];
const redisNoEntrypointFailures = checkRendered(redisNoEntrypoint, { expectedUrl: EXPECTED_URL });
assert(
  redisNoEntrypointFailures.some((failure) => failure.includes('image entrypoint')),
  `expected an image-entrypoint failure, got:\n${redisNoEntrypointFailures.join('\n') || '(none)'}`,
);
console.log('PASS (c3) checkRendered rejects a Redis command without the image entrypoint');

const redisNoPassword = renderedFixture();
redisNoPassword.services.redis.environment = {};
const redisNoPasswordFailures = checkRendered(redisNoPassword, { expectedUrl: EXPECTED_URL });
assert(
  redisNoPasswordFailures.some((failure) => failure.includes('REDIS_PASSWORD')),
  `expected a REDIS_PASSWORD failure, got:\n${redisNoPasswordFailures.join('\n') || '(none)'}`,
);
console.log('PASS (c4) checkRendered rejects a Redis render without a password');

// (d) normalizeEnvironment symmetry.
assert.deepStrictEqual(normalizeEnvironment(['A=1']), { A: '1' });
const objectEnv = { A: '1' };
assert.strictEqual(normalizeEnvironment(objectEnv), objectEnv);
console.log('PASS (d) normalizeEnvironment maps arrays and passes objects through');

console.log('\ncoolify template self-test: OK');
