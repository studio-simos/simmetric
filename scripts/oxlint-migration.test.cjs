#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for the Phase 287.1 ESLint -> oxlint migration and the pnpm
 * default catalog (LINT-01, LINT-02, LINT-03, CAT-01).
 *
 * The migration replaced the ESLint toolchain with oxlint and centralized
 * dependency ranges in `pnpm-workspace.yaml`. This file pins both surfaces so
 * a regression — an ESLint package returning, a weakened rule split, a broken
 * catalog reference, a stale doc reference or a dropped Renovate rule — turns
 * the suite red instead of slipping back in.
 *
 * Run by `scripts/run-script-selftests.cjs` (glob `scripts/*.test.cjs`).
 *
 * Usage: node scripts/oxlint-migration.test.cjs
 * Exit 0 = every pinned surface holds · Exit 1 = at least one assertion failed.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { extractCatalogRanges } = require('./check-doc-facts.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

const MANIFESTS = [
  'package.json',
  'packages/shared/package.json',
  'packages/server/package.json',
  'packages/collector/package.json',
  'packages/widget/package.json',
  'packages/frontend/package.json',
];

const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

const REMOVED_PACKAGES = /^(?:eslint|@eslint\/js|typescript-eslint|eslint-plugin-.*)$/;
const ESLINT_TEXT = /eslint/i;

const REACT_COMPILER_ERROR_RULES = [
  'error-boundaries',
  'globals',
  'incompatible-library',
  'preserve-manual-memoization',
  'purity',
  'set-state-in-render',
  'use-memo',
  'unsupported-syntax',
];
const REACT_COMPILER_DEFERRED_RULES = [
  'set-state-in-effect',
  'static-components',
  'refs',
  'immutability',
];

let passed = 0;

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

function parseManifest(rel) {
  return JSON.parse(read(rel));
}

function specFor(pkg, name) {
  for (const field of DEP_FIELDS) {
    if (pkg[field] && Object.prototype.hasOwnProperty.call(pkg[field], name)) {
      return pkg[field][name];
    }
  }
  return undefined;
}

function parseCatalog() {
  const catalog = extractCatalogRanges(read('pnpm-workspace.yaml'));
  assert.ok(Object.keys(catalog).length > 0, 'pnpm-workspace.yaml has no top-level catalog: block');
  return catalog;
}

function findOverride(overrides, predicate, label) {
  const override = overrides.find(predicate);
  assert.ok(override, `missing .oxlintrc.json override: ${label}`);
  return override;
}

function hasFile(override, file) {
  return Array.isArray(override.files) && override.files.includes(file);
}

function pass(label, detail) {
  passed += 1;
  console.log(`PASS (${label}) ${detail}`);
}

// (a) The removed ESLint-era packages are gone from the six manifests, the
// lockfile, Renovate and knip. Both the pattern canary and the non-empty file
// reads keep the absence assertion non-vacuous.
for (const rel of MANIFESTS) {
  const pkg = parseManifest(rel);
  for (const field of DEP_FIELDS) {
    for (const name of Object.keys(pkg[field] || {})) {
      assert.ok(!REMOVED_PACKAGES.test(name), `${rel} ${field} still declares ${name}`);
    }
  }
}
assert.ok(REMOVED_PACKAGES.test('eslint-plugin-react-hooks'), 'removed-package pattern is vacuous');
for (const rel of ['pnpm-lock.yaml', 'renovate.json', 'knip.json']) {
  const text = read(rel);
  assert.ok(text.length > 0, `${rel} is empty`);
  assert.ok(!ESLINT_TEXT.test(text), `${rel} still references eslint`);
}
pass('a', 'no ESLint-era package in 6 manifests, pnpm-lock.yaml, renovate.json or knip.json');

// (b) oxlint is the one lint runner: catalog specifier in root, exact 1.99.0 in
// the catalog and resolved in the regenerated lockfile.
const rootPkg = parseManifest('package.json');
assert.strictEqual(
  rootPkg.devDependencies && rootPkg.devDependencies.oxlint,
  'catalog:',
  'root devDependencies.oxlint must be "catalog:"',
);
const catalog = parseCatalog();
assert.strictEqual(catalog.oxlint, '1.99.0', 'pnpm-workspace.yaml catalog must pin oxlint at exactly 1.99.0');
assert.ok(read('pnpm-lock.yaml').includes('oxlint@1.99.0'), 'pnpm-lock.yaml does not mention oxlint@1.99.0');
pass('b', 'oxlint catalog specifier in root, catalog pin 1.99.0, lockfile resolution present');

// (c) .oxlintrc.json is strict JSON with the parity-preserving split and every
// folded-in override (packages src, root tests, frontend src/env/tests).
assert.ok(fs.existsSync(path.join(REPO_ROOT, '.oxlintrc.json')), '.oxlintrc.json does not exist');
const oxlintrc = JSON.parse(read('.oxlintrc.json'));
assert.ok(Array.isArray(oxlintrc.plugins), '.oxlintrc.json plugins must be an array');
assert.ok(oxlintrc.plugins.includes('typescript'), '.oxlintrc.json plugins must include typescript');
assert.ok(oxlintrc.plugins.includes('react'), '.oxlintrc.json plugins must include react');
assert.strictEqual(
  oxlintrc.categories && oxlintrc.categories.correctness,
  'off',
  '.oxlintrc.json categories.correctness must be off',
);
assert.ok(oxlintrc.rules && typeof oxlintrc.rules === 'object', '.oxlintrc.json rules must be an object');
for (const rule of REACT_COMPILER_ERROR_RULES) {
  assert.strictEqual(
    oxlintrc.rules[`react/${rule}`],
    'error',
    `react/${rule} must be "error" in .oxlintrc.json`,
  );
}
for (const rule of REACT_COMPILER_DEFERRED_RULES) {
  assert.strictEqual(
    oxlintrc.rules[`react/${rule}`],
    'off',
    `react/${rule} must be the dated deferred "off" rule in .oxlintrc.json`,
  );
}

const overrides = Array.isArray(oxlintrc.overrides) ? oxlintrc.overrides : [];

const srcOverride = findOverride(
  overrides,
  (o) => hasFile(o, 'packages/*/src/**/*.ts') && hasFile(o, 'packages/*/src/**/*.tsx'),
  'packages/*/src custom rules',
);
const srcRules = srcOverride.rules || {};
assert.strictEqual(srcRules['no-useless-assignment'], 'off', 'packages/*/src no-useless-assignment must be off');
assert.deepStrictEqual(
  srcRules['no-empty'],
  ['error', { allowEmptyCatch: true }],
  'packages/*/src no-empty must allow empty catch',
);
assert.strictEqual(srcRules['no-control-regex'], 'off', 'packages/*/src no-control-regex must be off');
assert.strictEqual(srcRules['no-async-promise-executor'], 'warn', 'packages/*/src no-async-promise-executor must be warn');
assert.deepStrictEqual(
  srcRules['no-unused-vars'],
  ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
  'packages/*/src no-unused-vars options are missing',
);
assert.strictEqual(srcRules['typescript/no-explicit-any'], 'warn', 'packages/*/src no-explicit-any must be warn');
assert.strictEqual(srcRules['typescript/no-require-imports'], 'off', 'packages/*/src no-require-imports must be off');
assert.strictEqual(srcRules['typescript/no-namespace'], 'off', 'packages/*/src no-namespace must be off');
assert.strictEqual(
  srcRules['typescript/no-unsafe-function-type'],
  'warn',
  'packages/*/src no-unsafe-function-type must be warn',
);

const rootTestOverride = findOverride(
  overrides,
  (o) => hasFile(o, 'packages/*/src/**/__tests__/**/*.{ts,tsx}'),
  'root test override',
);
const rootTestRules = rootTestOverride.rules || {};
assert.strictEqual(
  rootTestRules['typescript/ban-ts-comment'],
  'off',
  'root test override must turn ban-ts-comment off',
);
for (const rule of [...REACT_COMPILER_ERROR_RULES, ...REACT_COMPILER_DEFERRED_RULES]) {
  assert.strictEqual(
    rootTestRules[`react/${rule}`],
    'off',
    `root test override must turn react/${rule} off`,
  );
}

const frontendSrcOverride = findOverride(
  overrides,
  (o) => hasFile(o, 'packages/frontend/src/**/*.{ts,tsx}'),
  'frontend src override',
);
assert.strictEqual(frontendSrcOverride.env && frontendSrcOverride.env.es2022, true, 'frontend src env.es2022 missing');
assert.strictEqual(frontendSrcOverride.env && frontendSrcOverride.env.browser, true, 'frontend src env.browser missing');
const restricted = (frontendSrcOverride.rules || {})['no-restricted-imports'];
assert.ok(Array.isArray(restricted) && restricted[0] === 'error', 'frontend no-restricted-imports must be error');
const restrictedPaths = (restricted[1] && restricted[1].paths) || [];
const serverOnly = restrictedPaths.find((entry) => entry && entry.name === 'server-only');
assert.ok(serverOnly, 'frontend no-restricted-imports must ban server-only');
assert.ok(
  typeof serverOnly.message === 'string' && serverOnly.message.trim().length > 0,
  'server-only ban must carry a message',
);
const onlyExport = (frontendSrcOverride.rules || {})['react/only-export-components'];
assert.ok(
  Array.isArray(onlyExport) &&
    onlyExport[0] === 'warn' &&
    onlyExport[1] &&
    onlyExport[1].allowConstantExport === true,
  'frontend react/only-export-components must be warn with allowConstantExport: true',
);

const frontendNodeOverride = findOverride(
  overrides,
  (o) => hasFile(o, 'packages/frontend/**/*.{js,mjs,cjs}'),
  'frontend node env override',
);
assert.strictEqual(frontendNodeOverride.env && frontendNodeOverride.env.node, true, 'frontend node env missing');

const frontendServiceworkerOverride = findOverride(
  overrides,
  (o) => hasFile(o, 'packages/frontend/public/**/*.js'),
  'frontend serviceworker env override',
);
assert.strictEqual(
  frontendServiceworkerOverride.env && frontendServiceworkerOverride.env.serviceworker,
  true,
  'frontend serviceworker env missing',
);

const frontendTestOverride = findOverride(
  overrides,
  (o) =>
    hasFile(o, 'packages/frontend/**/*.test.{ts,tsx}') && hasFile(o, 'packages/frontend/src/test/**/*.{ts,tsx}'),
  'frontend test override',
);
const frontendTestRules = frontendTestOverride.rules || {};
assert.strictEqual(
  frontendTestRules['typescript/ban-ts-comment'],
  'off',
  'frontend test override must turn ban-ts-comment off',
);
assert.strictEqual(
  frontendTestRules['react/only-export-components'],
  'off',
  'frontend test override must turn only-export-components off',
);
for (const rule of [...REACT_COMPILER_ERROR_RULES, ...REACT_COMPILER_DEFERRED_RULES]) {
  assert.strictEqual(
    frontendTestRules[`react/${rule}`],
    'off',
    `frontend test override must turn react/${rule} off`,
  );
}
const ignores = Array.isArray(oxlintrc.ignorePatterns) ? oxlintrc.ignorePatterns : [];
const cjsIdx = ignores.indexOf('**/*.cjs');
const negIdx = ignores.indexOf('!packages/frontend/**/*.cjs');
assert.ok(
  cjsIdx !== -1 && negIdx === cjsIdx + 1,
  'ignorePatterns must negate **/*.cjs for packages/frontend immediately after it',
);
const ignoresAfterNegation = ignores.slice(negIdx + 1);
assert.ok(
  ignoresAfterNegation.includes('**/dist/**') && ignoresAfterNegation.includes('**/node_modules/**'),
  'directory ignores **/dist/** and **/node_modules/** must follow the frontend .cjs negation',
);
pass('c', '.oxlintrc.json strict JSON, 8 error / 4 deferred React Compiler rules, all overrides present');

// (d) Both deleted ESLint config files are gone.
assert.strictEqual(
  fs.existsSync(path.join(REPO_ROOT, 'eslint.config.mjs')),
  false,
  'eslint.config.mjs must not exist',
);
assert.strictEqual(
  fs.existsSync(path.join(REPO_ROOT, 'packages/frontend/eslint.config.js')),
  false,
  'packages/frontend/eslint.config.js must not exist',
);
pass('d', 'eslint.config.mjs and packages/frontend/eslint.config.js are deleted');

// (e) Lint scripts point at oxlint with the previous targets; root stays turbo.
const EXPECTED_LINT_SCRIPTS = {
  'packages/shared/package.json': 'oxlint src/',
  'packages/server/package.json': 'oxlint src/',
  'packages/collector/package.json': 'oxlint src/',
  'packages/widget/package.json': 'oxlint src/',
  'packages/frontend/package.json': 'oxlint .',
};
for (const [rel, expected] of Object.entries(EXPECTED_LINT_SCRIPTS)) {
  const pkg = parseManifest(rel);
  assert.strictEqual(pkg.scripts && pkg.scripts.lint, expected, `${rel} lint script must be "${expected}"`);
}
assert.strictEqual(rootPkg.scripts && rootPkg.scripts.lint, 'turbo lint', 'root lint script must stay "turbo lint"');
pass('e', 'five package lint scripts use oxlint; root lint stays turbo lint');

// (f) Catalog consistency: 175 entries, every catalog: resolves, no named
// catalogs, no unused entries, literal exceptions and workspace/link seams kept.
const catalogNames = Object.keys(catalog);
assert.strictEqual(catalogNames.length, 175, `expected 175 catalog entries, got ${catalogNames.length}`);

const usedCatalog = new Set();
for (const rel of MANIFESTS) {
  const pkg = parseManifest(rel);
  for (const field of DEP_FIELDS) {
    for (const [name, spec] of Object.entries(pkg[field] || {})) {
      if (spec === 'catalog:') {
        assert.ok(
          Object.prototype.hasOwnProperty.call(catalog, name),
          `${rel} ${name} uses catalog: but no catalog entry resolves it`,
        );
        usedCatalog.add(name);
      } else if (typeof spec === 'string' && spec.startsWith('catalog:')) {
        assert.fail(`${rel} ${name} uses a named catalog specifier (${spec}); only catalog: is allowed`);
      }
    }
  }
}
const unusedCatalog = catalogNames.filter((name) => !usedCatalog.has(name));
assert.deepStrictEqual(unusedCatalog, [], `unused catalog entries: ${unusedCatalog.join(', ')}`);

const LITERAL_EXCEPTIONS = {
  'packages/frontend/package.json': {
    typescript: '7.1.2',
    vite: '8.4.4',
    jsdom: '^31.3.0',
  },
  'packages/widget/package.json': {
    ioredis: '^6.2.0',
    vite: '^8.4.4',
    i18next: 'catalog:',
  },
  'packages/server/package.json': {
    ioredis: '^5.11.1',
    jsdom: '^29.1.1',
    undici: '^7.30.2',
    '@zilliz/milvus2-sdk-node': '^2.6.17',
  },
  'packages/collector/package.json': {
    '@zilliz/milvus2-sdk-node': '^3.0.12',
  },
};
for (const [rel, expectations] of Object.entries(LITERAL_EXCEPTIONS)) {
  const pkg = parseManifest(rel);
  for (const [name, expected] of Object.entries(expectations)) {
    assert.strictEqual(
      specFor(pkg, name),
      expected,
      `${rel} ${name} must keep the literal specifier "${expected}"`,
    );
  }
}

for (const rel of MANIFESTS) {
  const pkg = parseManifest(rel);
  if (Object.prototype.hasOwnProperty.call(pkg.dependencies || {}, '@simmetric-chat/shared')) {
    assert.strictEqual(
      pkg.dependencies['@simmetric-chat/shared'],
      'workspace:*',
      `${rel} must keep the @simmetric-chat/shared workspace:* seam`,
    );
  }
}
const PRIVATE_LINK_SIBLINGS = [
  'link:../simmetric-enterprise',
  'link:../simmetric-saas',
];
const linkSpecs = Object.values(rootPkg.dependencies || {}).filter(
  (spec) => typeof spec === 'string' && spec.startsWith('link:'),
);
// The dev checkout carries both private sibling links; the published tree
// strips them (scripts/prepare-public-release.cjs). Assert membership rather
// than an exact dev-only count so this self-test holds in both trees.
for (const spec of linkSpecs) {
  assert.ok(
    PRIVATE_LINK_SIBLINGS.includes(spec),
    `root has an unexpected link: sibling seam: ${spec}`,
  );
}
assert.ok(linkSpecs.length <= PRIVATE_LINK_SIBLINGS.length, `too many link: sibling seams: found ${linkSpecs.length}`);
pass('f', '175-entry catalog resolves every catalog:, no unused entry, literal/workspace/link exceptions preserved');

// (g) Dated evidence, docs pointers and zero stale old-linter wording.
const evidence = read('docs/OXLINT_MIGRATION.md');
for (const token of [
  'Dated: 2026-12-28',
  'no-octal',
  'no-dupe-args',
  'set-state-in-effect',
  'static-components',
  'refs',
  'immutability',
  '1.99.0',
  '92',
  'catalog',
]) {
  assert.ok(evidence.includes(token), `docs/OXLINT_MIGRATION.md is missing "${token}"`);
}
assert.ok(read('docs/INDEX.md').includes('OXLINT_MIGRATION.md'), 'docs/INDEX.md does not link OXLINT_MIGRATION.md');
const repoBoundaries = read('docs/REPO_BOUNDARIES.md');
assert.ok(repoBoundaries.includes('.oxlintrc.json'), 'docs/REPO_BOUNDARIES.md does not list .oxlintrc.json');
assert.ok(
  !repoBoundaries.includes('eslint.config.mjs'),
  'docs/REPO_BOUNDARIES.md still lists eslint.config.mjs',
);
assert.ok(read('docs/CONFIGURATION.md').includes('.oxlintrc.json'), 'docs/CONFIGURATION.md does not mention .oxlintrc.json');
assert.ok(read('CLAUDE.md').includes('oxlint ONLY'), 'CLAUDE.md does not state the oxlint ONLY invariant');
assert.ok(read('AGENTS.md').includes('oxlint'), 'AGENTS.md does not mention oxlint');

const NO_ESLINT_FILES = [
  'CLAUDE.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'README.md',
  'docs/DEVELOPMENT.md',
  'docs/CONFIGURATION.md',
  'docs/REPO_BOUNDARIES.md',
  'docs/DEPENDENCIES.md',
  'docs/frontend/overview.md',
  'packages/frontend/AGENTS.md',
  'packages/frontend/README.md',
  'packages/shared/README.md',
  'packages/collector/README.md',
  'packages/server/README.md',
  'packages/widget/README.md',
  ...MANIFESTS,
  'renovate.json',
  'knip.json',
];
assert.ok(ESLINT_TEXT.test('eslint'), 'eslint absence pattern is vacuous');
for (const rel of NO_ESLINT_FILES) {
  const text = read(rel);
  assert.ok(text.length > 0, `${rel} is empty`);
  assert.ok(!ESLINT_TEXT.test(text), `${rel} still references eslint`);
}
pass('g', 'dated evidence, docs pointers and zero stale old-linter wording in 23 checked files');

// (h) Renovate: oxlint listed, no ESLint names, explicit pnpm.catalog rule.
const renovateRaw = read('renovate.json');
const renovate = JSON.parse(renovateRaw);
assert.ok(/oxlint/.test(renovateRaw), 'renovate.json does not mention oxlint');
assert.ok(!ESLINT_TEXT.test(renovateRaw), 'renovate.json still names ESLint packages');
const catalogRule = (renovate.packageRules || []).find(
  (rule) =>
    Array.isArray(rule.matchDepTypes) &&
    rule.matchDepTypes.some((depType) => typeof depType === 'string' && depType.includes('pnpm\\.catalog')) &&
    rule.rangeStrategy === 'replace',
);
assert.ok(catalogRule, 'renovate.json is missing the pnpm.catalog.* rangeStrategy: replace rule');
pass('h', 'renovate.json lists oxlint, drops ESLint names and keeps the pnpm.catalog replace rule');

// (i) English changelog entry under [Unreleased] (or the newest released
// section after `pnpm version:bump` renames it).
const changelog = read('CHANGELOG.md');
const unreleasedStart = changelog.indexOf('## [Unreleased]');
assert.ok(unreleasedStart !== -1, 'CHANGELOG.md has no [Unreleased] section');
const afterUnreleased = changelog.slice(unreleasedStart + '## [Unreleased]'.length);
const firstReleaseIdx = afterUnreleased.search(/^## \[/m);
assert.ok(firstReleaseIdx !== -1, 'CHANGELOG.md has no released section');
const unreleasedBody = afterUnreleased.slice(0, firstReleaseIdx);
const releasedRest = afterUnreleased.slice(firstReleaseIdx);
const secondHeaderIdx = releasedRest.slice(3).search(/^## \[/m);
const newestReleasedBody =
  secondHeaderIdx === -1 ? releasedRest : releasedRest.slice(0, secondHeaderIdx + 3);
const entryText = unreleasedBody + '\n' + newestReleasedBody;
assert.ok(/oxlint/i.test(entryText), 'CHANGELOG.md [Unreleased]/newest release does not mention oxlint');
assert.ok(/catalog/i.test(entryText), 'CHANGELOG.md [Unreleased]/newest release does not mention catalog');
pass('i', 'CHANGELOG.md [Unreleased]/newest release records the oxlint and catalog changes');

console.log(`\noxlint-migration self-test: ${passed} passed, 0 failed`);
