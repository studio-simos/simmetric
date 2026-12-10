#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/prepare-public-release.cjs.
 *
 * 2026-12-03: the published snapshot kept `link:` deps to the private sibling
 * repos (root `@simmetric-chat/enterprise`, server `@simmetric-chat/saas`).
 * Neither target exists in the Docker build, so pnpm materialised a dangling
 * symlink and turbo's package traversal aborted:
 *   /app/packages/server/node_modules/@simmetric-chat/saas: No such file
 *   or directory (os error 2)
 * The assembler must strip them and the output gate must fail if any survive.
 *
 * The pure helpers below are also the single source of the per-commit rules
 * used by scripts/replay-public-history.cjs, so they are asserted directly.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  sanitizePrivateLinks,
  findPrivateLinks,
  selectTrackedPaths,
  sanitizeGitignoreContent,
  sanitizeManifestContent,
  isExcluded,
  runGates,
  PRIVATE_LINK_PACKAGES,
  EXCLUDE,
  MUST_BE_ABSENT,
  MUST_BE_PRESENT,
} = require('./prepare-public-release.cjs');

// The private sibling names come from the exported contract, so this test file
// carries no private-specifier literals of its own.
const ENTERPRISE = PRIVATE_LINK_PACKAGES.find((name) => name.includes('enterprise'));
const SAAS = PRIVATE_LINK_PACKAGES.find((name) => name.includes('saas'));
assert.ok(ENTERPRISE && SAAS, 'PRIVATE_LINK_PACKAGES must export the two private siblings');

function write(root, rel, content) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const ROOT_PKG = JSON.stringify(
  {
    dependencies: {
      [ENTERPRISE]: 'link:../simmetric-enterprise',
      dotenv: '^18.0.10',
    },
  },
  null,
  2,
) + '\n';

const SERVER_PKG = JSON.stringify(
  {
    dependencies: {
      [SAAS]: 'link:../../../simmetric-saas',
      '@simmetric-chat/shared': 'workspace:*',
    },
    peerDependencies: { [ENTERPRISE]: '^1.0.0' },
    peerDependenciesMeta: { [ENTERPRISE]: { optional: true } },
  },
  null,
  2,
) + '\n';

const WORKSPACE = [
  'packages:',
  '  - "packages/*"',
  'overrides:',
  '  minimatch@10.2.6: 11.0.9',
  `  '${ENTERPRISE}': link:../simmetric-enterprise`,
  '  # Parte II SaaS plugin (private fork sibling) — resolved by saasLoader',
  `  '${SAAS}': link:../simmetric-saas`,
  '  nwsapi: 2.2.24',
  '',
].join('\n');

const LOCKFILE = [
  'overrides:',
  `  '${ENTERPRISE}': link:../simmetric-enterprise`,
  `  '${SAAS}': link:../simmetric-saas`,
  '  nwsapi: 2.2.24',
  'importers:',
  '',
  '  .:',
  '    dependencies:',
  `      '${ENTERPRISE}':`,
  '        specifier: link:../simmetric-enterprise',
  '        version: link:../simmetric-enterprise',
  '      dotenv:',
  '        specifier: ^18.0.10',
  '        version: 18.0.10',
  '  packages/server:',
  '    dependencies:',
  `      '${SAAS}':`,
  '        specifier: link:../../../simmetric-saas',
  '        version: link:../../../simmetric-saas',
  "      '@simmetric-chat/shared':",
  '        specifier: workspace:*',
  '        version: link:../shared',
  '',
].join('\n');

// ── Working-tree sanitisation round-trip (the original regression pin) ──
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
  assert.strictEqual(serverPkg.dependencies[SAAS], undefined, 'saas dep stripped');
  assert.strictEqual(serverPkg.dependencies['@simmetric-chat/shared'], 'workspace:*', 'workspace dep kept');
  assert.strictEqual(
    serverPkg.peerDependencies[ENTERPRISE],
    '^1.0.0',
    'optional enterprise peer seam stays declared',
  );

  const rootPkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.strictEqual(rootPkg.dependencies[ENTERPRISE], undefined, 'root enterprise dep stripped');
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

// ── selectTrackedPaths: the replay's per-commit path filter ──
{
  const input = [
    'src/index.ts',
    '.planning/private.md',
    '.claude/x',
    'graphify-out/g.json',
    'src-tauri/src/lib.rs',
    'src-tauri/Cargo.lock',
    'src-tauri/target/x',
    'src-tauri/binaries/x',
    'src-tauri/runtime/x',
    'storage/x',
    'dist/x',
    '.env.local',
    '.env.example',
    'packages/server/.env.test',
    'README.md',
  ];
  const { kept, skipped } = selectTrackedPaths(input);
  assert.deepStrictEqual(
    kept,
    [
      'src/index.ts',
      'src-tauri/src/lib.rs',
      'src-tauri/Cargo.lock',
      '.env.example',
      'packages/server/.env.test',
      'README.md',
    ],
    'kept paths stay in input order, with the desktop source and tracked env templates',
  );
  assert.deepStrictEqual(
    skipped,
    [
      '.planning/private.md',
      '.claude/x',
      'graphify-out/g.json',
      'src-tauri/target/x',
      'src-tauri/binaries/x',
      'src-tauri/runtime/x',
      'storage/x',
      'dist/x',
      '.env.local',
    ],
    'excluded generated trees and untracked env paths are reported',
  );
  console.log('PASS selectTrackedPaths keeps the publication filters in one place');
}

// ── sanitizeGitignoreContent: the published copy never names private paths ──
{
  const gi = [
    'node_modules/',
    'license-tools/',
    'license-tools',
    '.planning',
    '.planning/graphs/',
    'dist/',
    '',
  ].join('\n');
  const cleaned = sanitizeGitignoreContent(gi);
  assert.strictEqual(cleaned, ['node_modules/', 'dist/', ''].join('\n'), 'private lines are dropped');
  assert.strictEqual(sanitizeGitignoreContent(cleaned), cleaned, 'idempotent');
  console.log('PASS sanitizeGitignoreContent removes license-tools/.planning lines');
}

// ── sanitizeManifestContent: manifests, workspace/lockfile and no-ops ──
{
  const server = sanitizeManifestContent('packages/server/package.json', SERVER_PKG);
  assert.deepStrictEqual(server.removed, [SAAS], 'only the private link dependency is removed');
  const parsed = JSON.parse(server.text);
  assert.strictEqual(parsed.dependencies[SAAS], undefined, 'private dependency stripped');
  assert.strictEqual(parsed.dependencies['@simmetric-chat/shared'], 'workspace:*', 'workspace dep kept');
  assert.strictEqual(parsed.peerDependencies[ENTERPRISE], '^1.0.0', 'optional enterprise peer kept');
  assert.deepStrictEqual(
    sanitizeManifestContent('packages/server/package.json', server.text),
    { text: server.text, removed: [] },
    'an already-clean manifest is not rewritten',
  );

  const rootManifest = sanitizeManifestContent('package.json', ROOT_PKG);
  assert.deepStrictEqual(rootManifest.removed, [ENTERPRISE], 'root private link removed');

  const untouched = 'export const x = 1;\n';
  assert.deepStrictEqual(
    sanitizeManifestContent('src/index.ts', untouched),
    { text: untouched, removed: [] },
    'non-manifest paths are a no-op',
  );

  const ws = sanitizeManifestContent('pnpm-workspace.yaml', WORKSPACE);
  assert.deepStrictEqual(ws.removed, ['private link entries'], 'workspace override reported');
  assert.doesNotMatch(ws.text, /simmetric-(saas|enterprise)/, 'workspace private links stripped');
  assert.match(ws.text, /minimatch@10\.2\.6/, 'unrelated override kept');
  assert.deepStrictEqual(
    sanitizeManifestContent('pnpm-workspace.yaml', ws.text),
    { text: ws.text, removed: [] },
    'workspace sanitisation is idempotent',
  );

  const lf = sanitizeManifestContent('pnpm-lock.yaml', LOCKFILE);
  assert.deepStrictEqual(lf.removed, ['private link entries'], 'lockfile entries reported');
  assert.doesNotMatch(lf.text, /simmetric-(saas|enterprise)/, 'lockfile private links stripped');
  assert.match(lf.text, /workspace:\*/, 'workspace specifier kept');
  assert.deepStrictEqual(
    sanitizeManifestContent('pnpm-lock.yaml', lf.text),
    { text: lf.text, removed: [] },
    'lockfile sanitisation is idempotent',
  );
  console.log('PASS sanitizeManifestContent single-sources the manifest/workspace/lockfile rules');
}

// ── TAURI-05: the desktop source ships, the generated trees stay out ──
{
  assert.ok(!EXCLUDE.includes('src-tauri/'), 'the whole src-tauri tree is no longer excluded');
  assert.ok(!MUST_BE_ABSENT.includes('src-tauri'), 'the whole src-tauri tree is no longer asserted absent');
  assert.strictEqual(isExcluded('src-tauri/src/lib.rs'), false, 'desktop source is published');
  assert.ok(isExcluded('src-tauri/target/x'), 'cargo target tree is excluded');
  assert.ok(isExcluded('src-tauri/binaries/x'), 'downloaded binaries are excluded');
  assert.ok(isExcluded('src-tauri/runtime/x'), 'staged runtime tree is excluded');
  for (const f of ['src-tauri/Cargo.toml', 'src-tauri/Cargo.lock', 'src-tauri/src/lib.rs']) {
    assert.ok(MUST_BE_PRESENT.includes(f), `${f} must be asserted present`);
  }

  // Behavioural check: run the real output gates on a fixture tree.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-src-tauri-'));
  try {
    for (const f of MUST_BE_PRESENT) write(root, f, 'fixture\n');
    assert.deepStrictEqual(
      runGates(root),
      [],
      'a tree with the desktop source and no generated tree passes the gates',
    );
    fs.rmSync(path.join(root, 'src-tauri/Cargo.lock'));
    assert.ok(
      runGates(root).some((f) => f.includes('src-tauri/Cargo.lock')),
      'an over-excluded Cargo.lock fails loudly',
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  console.log('PASS src-tauri source ships while the generated trees stay out');
}

// ── Phase 266: the WordPress static self-test stays out of the public tree ──
{
  const WP_TEST = 'scripts/wordpress-plugin-static.test.cjs';
  assert.ok(EXCLUDE.includes(WP_TEST), 'the WP static test is excluded from publication');
  assert.ok(isExcluded(WP_TEST), 'the exclusion is enforced by isExcluded');
  assert.ok(!MUST_BE_PRESENT.includes(WP_TEST), 'the file is not required in the output tree');
  const { kept, skipped } = selectTrackedPaths([WP_TEST, 'scripts/other.test.cjs']);
  assert.deepStrictEqual(skipped, [WP_TEST], 'the WP static test is skipped by selectTrackedPaths');
  assert.deepStrictEqual(kept, ['scripts/other.test.cjs'], 'other script self-tests stay published');
  console.log('PASS the WordPress static self-test is excluded from the published tree');
}

console.log('\nprepare-public-release self-test: OK');
