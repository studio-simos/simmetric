#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/postgres-image-pin-check.cjs
 *
 * INVARIANT: the Coolify Service template, the standard and Coolify Compose
 * files, and the infra/dev Compose file all run the same exact PostgreSQL 19
 * image, mount their named volume at the PostgreSQL 18+ data root, and retain
 * the fail-closed PG_VERSION preflight. The server, collector and E2E CI jobs
 * likewise all run PostgreSQL 19; the old PostgreSQL 16 lane and two-majors
 * story must not return.
 *
 * Zero dependencies. Runs in CI without install.
 *
 * Usage: node scripts/postgres-image-pin-check.cjs
 * Exit 0 = POSTGRES_IMAGE_PIN_OK · Exit 1 = one failure line per drift.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const PATHS = [
  'templates/compose/simmetric-chat.yaml',
  'docker/docker-compose.coolify.yml',
  'docker/docker-compose.yml',
  'docker/docker-compose.infra.yml',
];
const CI_REL = '.github/workflows/ci.yml';
const IMAGE = 'pgvector/pgvector:0.8.7-pg19';

function read(rootDir, relPath) {
  try {
    return fs.readFileSync(path.join(rootDir, relPath), 'utf8');
  } catch {
    return null;
  }
}

function requireFile(rootDir, relPath, rule, failures) {
  const content = read(rootDir, relPath);
  if (content === null) failures.push(`[${rule}] missing file: ${relPath}`);
  return content;
}

function requireMatch(content, relPath, regex, rule, what, failures) {
  if (content !== null && !regex.test(content)) {
    failures.push(`[${rule}] ${relPath}: ${what}`);
  }
}

function requireAbsent(content, relPath, regex, rule, what, failures) {
  if (content !== null && regex.test(content)) {
    failures.push(`[${rule}] ${relPath}: ${what}`);
  }
}

function checkPins(rootDir = REPO_ROOT) {
  const failures = [];

  for (const relPath of PATHS) {
    const content = requireFile(rootDir, relPath, 'deploy-file', failures);
    if (content === null) continue;

    const images = content.match(/^\s+image:\s*pgvector\/pgvector:\S+\s*$/gm) || [];
    if (images.length !== 1) {
      failures.push(
        `[deploy-image-count] ${relPath}: expected exactly one pgvector image line, found ${images.length}`,
      );
    } else {
      const image = images[0].replace(/^\s+image:\s*/, '').trim();
      if (image !== IMAGE) {
        failures.push(`[deploy-image-pin] ${relPath}: expected ${IMAGE}, found ${image}`);
      }
    }

    requireMatch(
      content,
      relPath,
      /(^|\n)\s+- [A-Za-z0-9_.-]+:\/var\/lib\/postgresql\s*$/m,
      'deploy-mount',
      'named postgres volume must mount at /var/lib/postgresql',
      failures,
    );

    for (const [token, regex] of [
      ['PG_VERSION', /PG_VERSION/],
      ['docs/MIGRATION_SAFETY.md', /docs\/MIGRATION_SAFETY\.md/],
      ['docker-entrypoint.sh', /docker-entrypoint\.sh/],
      [
        'exec /usr/local/bin/docker-entrypoint.sh postgres',
        /exec \/usr\/local\/bin\/docker-entrypoint\.sh postgres/,
      ],
    ]) {
      requireMatch(
        content,
        relPath,
        regex,
        'deploy-preflight',
        `postgres preflight is missing ${JSON.stringify(token)}`,
        failures,
      );
    }

    requireAbsent(
      content,
      relPath,
      /pgvector\/pgvector:pg16/,
      'deploy-forbidden-pg16',
      'forbidden PostgreSQL 16 image pgvector/pgvector:pg16',
      failures,
    );
    requireAbsent(
      content,
      relPath,
      /pgvector\/pgvector:0\.8\.7-pg16/,
      'deploy-forbidden-pg16-pin',
      'forbidden PostgreSQL 16 image pgvector/pgvector:0.8.7-pg16',
      failures,
    );
  }

  const ci = requireFile(rootDir, CI_REL, 'ci-file', failures);
  requireAbsent(
    ci,
    CI_REL,
    /pgvector\/pgvector:pg16/,
    'ci-forbidden-pg16',
    'forbidden PostgreSQL 16 service image pgvector/pgvector:pg16',
    failures,
  );
  requireAbsent(
    ci,
    CI_REL,
    /both majors/,
    'ci-single-major-comment',
    'the two-majors comment is forbidden; PostgreSQL 19 is the single major',
    failures,
  );
  if (ci !== null) {
    const count = (ci.match(/image: pgvector\/pgvector:pg19/g) || []).length;
    if (count !== 3) {
      failures.push(
        `[ci-image-count] ${CI_REL}: expected exactly three PostgreSQL 19 service images, found ${count}`,
      );
    }
  }

  return failures;
}

function main() {
  const failures = checkPins(REPO_ROOT);
  if (failures.length > 0) {
    for (const failure of failures) console.error(failure);
    return 1;
  }
  console.log('POSTGRES_IMAGE_PIN_OK');
  return 0;
}

if (require.main === module) process.exit(main());

module.exports = { PATHS, CI_REL, IMAGE, checkPins };
