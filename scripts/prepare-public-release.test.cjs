#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/prepare-public-release.cjs — private-link sanitisation.
 *
 * 2026-12-03: the published snapshot kept `link:` deps to the private sibling
 * repos (root `@simmetric-chat/enterprise`, server `@simmetric-chat/saas`).
 * Neither target exists in the Docker build, so pnpm materialised a dangling
 * symlink and turbo's package traversal aborted:
 *   /app/packages/server/node_modules/@simmetric-chat/saas: No such file
 *   or directory (os error 2)
 * The assembler must strip them and the output gate must fail if any survive.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { sanitizePrivateLinks, findPrivateLinks } = require('./prepare-public-release.cjs');

function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const ROOT_PKG = JSON.stringify(
  {
    dependencies: {
      '@simmetric-chat/enterprise': 'link:../simmetric-enterprise',
      dotenv: '^18.0.10',
    },
  },
  null,
  2,
) + '\n';

const SERVER_PKG = JSON.stringify(
  {
    dependencies: {
      '@simmetric-chat/saas': 'link:../../../simmetric-saas',
      '@simmetric-chat/shared': 'workspace:*',
    },
    peerDependencies: { '@simmetric-chat/enterprise': '^1.0.0' },
    peerDependenciesMeta: { '@simmetric-chat/enterprise': { optional: true } },
  },
  null,
  2,
) + '\n';

const WORKSPACE = [
  'packages:',
  '  - "packages/*"',
  'overrides:',
  '  minimatch@10.2.6: 11.0.9',
  "  '@simmetric-chat/enterprise': link:../simmetric-enterprise",
  '  # Parte II SaaS plugin (private fork sibling) — resolved by saasLoader',
  "  '@simmetric-chat/saas': link:../simmetric-saas",
  '  nwsapi: 2.2.24',
  '',
].join('\n');

const LOCKFILE = [
  'overrides:',
  "  '@simmetric-chat/enterprise': link:../simmetric-enterprise",
  "  '@simmetric-chat/saas': link:../simmetric-saas",
  '  nwsapi: 2.2.24',
  'importers:',
  '',
  '  .:',
  '    dependencies:',
  "      '@simmetric-chat/enterprise':",
  '        specifier: link:../simmetric-enterprise',
  '        version: link:../simmetric-enterprise',
  '      dotenv:',
  '        specifier: ^18.0.10',
  '        version: 18.0.10',
  '  packages/server:',
  '    dependencies:',
  "      '@simmetric-chat/saas':",
  '        specifier: link:../../../simmetric-saas',
  '        version: link:../../../simmetric-saas',
  "      '@simmetric-chat/shared':",
  '        specifier: workspace:*',
  '        version: link:../shared',
  '',
].join('\n');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-pub-'));
try {
  write(root, 'package.json', ROOT_PKG);
  write(root, 'packages/server/package.json', SERVER_PKG);
  write(root, 'pnpm-workspace.yaml', WORKSPACE);
  write(root, 'pnpm-lock.yaml', LOCKFILE);

  assert.ok(findPrivateLinks(root).length > 0, 'fixture must start with private links');

  const removed = sanitizePrivateLinks(root);
  assert.ok(removed.length > 0, 'sanitizer must report its removals');
  assert.deepStrictEqual(findPrivateLinks(root), [], 'no private link may survive');

  const serverPkg = JSON.parse(fs.readFileSync(path.join(root, 'packages/server/package.json'), 'utf8'));
  assert.strictEqual(serverPkg.dependencies['@simmetric-chat/saas'], undefined, 'saas dep stripped');
  assert.strictEqual(serverPkg.dependencies['@simmetric-chat/shared'], 'workspace:*', 'workspace dep kept');
  assert.strictEqual(
    serverPkg.peerDependencies['@simmetric-chat/enterprise'],
    '^1.0.0',
    'optional enterprise peer seam stays declared',
  );

  const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.strictEqual(rootPkg.dependencies['@simmetric-chat/enterprise'], undefined, 'root enterprise dep stripped');
  assert.strictEqual(rootPkg.dependencies.dotenv, '^18.0.10', 'unrelated dep kept');

  const workspace = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
  assert.doesNotMatch(workspace, /simmetric-(saas|enterprise)/, 'workspace overrides stripped');
  assert.doesNotMatch(workspace, /Parte II/, 'orphan override comment stripped');
  assert.match(workspace, /minimatch@10\.2\.6/, 'unrelated override kept');

  const lockfile = fs.readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8');
  assert.doesNotMatch(lockfile, /simmetric-(saas|enterprise)/, 'lockfile entries stripped');
  assert.match(lockfile, /workspace:\*/, 'workspace specifier kept');

  assert.deepStrictEqual(sanitizePrivateLinks(root), [], 'sanitizer is idempotent');
  console.log('PASS private sibling links are stripped, gated and idempotent');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('\nprepare-public-release self-test: OK');
