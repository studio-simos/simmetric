#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/postgres-image-pin-check.cjs.
 *
 * Asserts, with exit codes 0/1:
 *   (a) a synthetic tree satisfying every rule produces zero failures;
 *   (b) the gate is green on the real repository;
 *   (c) one negative fixture per rule produces a failure naming both the rule
 *       and the broken artifact.
 *
 * Docker-free by contract: fixtures are temporary file trees and the only
 * child process is the real repository's Node gate. Auto-discovered by
 * scripts/run-script-selftests.cjs through the scripts/*.test.cjs name.
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gatePath = path.join(__dirname, 'postgres-image-pin-check.cjs');
const { checkPins, PATHS, CI_REL, IMAGE } = require(gatePath);

function deployFixture(volumeName) {
  return [
    'services:',
    '  postgres:',
    `    image: ${IMAGE}`,
    '    entrypoint:',
    '      - /bin/sh',
    '      - -c',
    '      - |',
    '        if [ -s "$$d/PG_VERSION" ]; then',
    '          echo "See docs/MIGRATION_SAFETY.md and docker-entrypoint.sh" >&2',
    '          exit 1',
    '        fi',
    '        exec /usr/local/bin/docker-entrypoint.sh postgres',
    '    volumes:',
    `      - ${volumeName}:/var/lib/postgresql`,
    '',
  ].join('\n');
}

const CI_CLEAN = [
  'jobs:',
  '  test-integration-server:',
  '    services:',
  '      postgres:',
  '        image: pgvector/pgvector:pg19',
  '  test-integration-collector:',
  '    services:',
  '      pgvector:',
  '        image: pgvector/pgvector:pg19',
  '  test-e2e:',
  '    services:',
  '      postgres:',
  '        image: pgvector/pgvector:pg19',
  '',
].join('\n');

function writeTree(rootDir) {
  for (const relPath of PATHS) {
    const full = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    const volumeName = relPath.endsWith('.infra.yml') ? 'pgdata-dev' : 'pgdata';
    fs.writeFileSync(full, deployFixture(volumeName));
  }
  const ciPath = path.join(rootDir, CI_REL);
  fs.mkdirSync(path.dirname(ciPath), { recursive: true });
  fs.writeFileSync(ciPath, CI_CLEAN);
}

const cleanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'postgres-image-pin-clean-'));
const copies = [];

function brokenCopy() {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'postgres-image-pin-copy-'));
  copies.push(copy);
  fs.cpSync(cleanRoot, copy, { recursive: true });
  return copy;
}

function overwrite(treeRoot, relPath, content) {
  fs.writeFileSync(path.join(treeRoot, relPath), content);
}

function expectFailure(label, treeRoot, rule, relPath) {
  const failures = checkPins(treeRoot);
  const hit = failures.find(
    (failure) => failure.startsWith(`[${rule}]`) && failure.includes(relPath),
  );
  assert.ok(
    hit,
    `${label}: expected [${rule}] naming ${relPath}, got:\n${failures.join('\n') || '(none)'}`,
  );
  console.log(`PASS ${label}`);
}

try {
  writeTree(cleanRoot);

  assert.strictEqual(PATHS.length, 4, 'the gate must cover four deploy files');
  const cleanFailures = checkPins(cleanRoot);
  assert.deepStrictEqual(
    cleanFailures,
    [],
    `clean tree must be green: ${cleanFailures.join(' | ')}`,
  );
  console.log('PASS clean-tree satisfies every parity rule');

  const realRun = execFileSync('node', [gatePath], { encoding: 'utf8' });
  assert.match(realRun, /POSTGRES_IMAGE_PIN_OK/, 'real run must print the green marker');
  console.log('PASS real-repo gate exits 0');

  let tree = brokenCopy();
  fs.rmSync(path.join(tree, PATHS[0]));
  expectFailure('negative-missing-deploy-file', tree, 'deploy-file', PATHS[0]);

  tree = brokenCopy();
  overwrite(
    tree,
    PATHS[0],
    `${fs.readFileSync(path.join(tree, PATHS[0]), 'utf8')}  standby:\n    image: ${IMAGE}\n`,
  );
  expectFailure('negative-deploy-image-count', tree, 'deploy-image-count', PATHS[0]);

  tree = brokenCopy();
  overwrite(
    tree,
    PATHS[0],
    fs.readFileSync(path.join(tree, PATHS[0]), 'utf8').replace(IMAGE, 'pgvector/pgvector:0.8.7-pg18'),
  );
  expectFailure('negative-deploy-image-pin', tree, 'deploy-image-pin', PATHS[0]);

  tree = brokenCopy();
  overwrite(
    tree,
    PATHS[0],
    fs.readFileSync(path.join(tree, PATHS[0]), 'utf8').replace(IMAGE, 'pgvector/pgvector:pg16'),
  );
  expectFailure('negative-deploy-pg16-major-tag', tree, 'deploy-forbidden-pg16', PATHS[0]);

  tree = brokenCopy();
  overwrite(
    tree,
    PATHS[0],
    fs.readFileSync(path.join(tree, PATHS[0]), 'utf8').replace(IMAGE, 'pgvector/pgvector:0.8.7-pg16'),
  );
  expectFailure('negative-deploy-pg16-exact-tag', tree, 'deploy-forbidden-pg16-pin', PATHS[0]);

  tree = brokenCopy();
  overwrite(
    tree,
    PATHS[0],
    fs
      .readFileSync(path.join(tree, PATHS[0]), 'utf8')
      .replace('pgdata:/var/lib/postgresql\n', 'pgdata:/var/lib/postgresql/data\n'),
  );
  expectFailure('negative-deploy-old-mount', tree, 'deploy-mount', PATHS[0]);

  tree = brokenCopy();
  overwrite(
    tree,
    PATHS[0],
    fs.readFileSync(path.join(tree, PATHS[0]), 'utf8').replaceAll('PG_VERSION', 'PGVERSION'),
  );
  expectFailure('negative-deploy-missing-preflight', tree, 'deploy-preflight', PATHS[0]);

  tree = brokenCopy();
  fs.rmSync(path.join(tree, CI_REL));
  expectFailure('negative-missing-ci-workflow', tree, 'ci-file', CI_REL);

  tree = brokenCopy();
  overwrite(tree, CI_REL, CI_CLEAN.replace('image: pgvector/pgvector:pg19', 'image: pgvector/pgvector:pg16'));
  expectFailure('negative-ci-pg16-service', tree, 'ci-forbidden-pg16', CI_REL);

  tree = brokenCopy();
  overwrite(tree, CI_REL, `${CI_CLEAN}# both majors\n`);
  expectFailure('negative-ci-two-majors-comment', tree, 'ci-single-major-comment', CI_REL);

  tree = brokenCopy();
  overwrite(tree, CI_REL, CI_CLEAN.replace('image: pgvector/pgvector:pg19', 'image: postgres:19'));
  expectFailure('negative-ci-only-two-pg19-services', tree, 'ci-image-count', CI_REL);
} finally {
  fs.rmSync(cleanRoot, { recursive: true, force: true });
  for (const copy of copies) fs.rmSync(copy, { recursive: true, force: true });
}

console.log('postgres image pin self-test: OK');
