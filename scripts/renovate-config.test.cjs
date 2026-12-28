#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for `renovate.json` and `.github/workflows/renovate.yml`
 * (Phase 254, QUAL-02 / D-05…D-09).
 *
 * The Renovate configuration lands INERT: no bot run proves it. What keeps it
 * honest is this file — it parses the REAL config and reads the REAL workflow,
 * so a regression (the 3-day preset leaking back, automerge switched on, a
 * Tier-5 hold dropped, a moving action tag) turns the suite red instead of
 * surfacing as a surprise PR months later.
 *
 * Run by `scripts/run-script-selftests.cjs` (glob `scripts/*.test.cjs`, part of
 * `pnpm check:scripts`).
 *
 * Usage: node scripts/renovate-config.test.cjs
 * Exit 0 = every pinned decision holds · Exit 1 = at least one regressed.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const RENOVATE_JSON = path.join(REPO_ROOT, 'renovate.json');
const RENOVATE_YML = path.join(REPO_ROOT, '.github', 'workflows', 'renovate.yml');

function readConfig() {
  return JSON.parse(fs.readFileSync(RENOVATE_JSON, 'utf8'));
}

function readWorkflow() {
  return fs.readFileSync(RENOVATE_YML, 'utf8');
}

function npmRule(cfg) {
  return (cfg.packageRules || []).find(
    (rule) => Array.isArray(rule.matchDatasources) && rule.matchDatasources.includes('npm'),
  );
}

/**
 * Names in any GLOBAL `enabled: false` rule. A rule narrowed to a file
 * (`matchFileNames`) or to another scope must not count: a "global" hold that
 * moved into the server-scoped rule would otherwise still pass, which is what
 * happened when this helper ignored the narrowing matchers entirely.
 */
function disabledNames(cfg) {
  const names = new Set();
  for (const rule of cfg.packageRules || []) {
    const narrowed =
      rule.matchFileNames !== undefined ||
      rule.matchDatasources !== undefined ||
      rule.matchDepTypes !== undefined;
    if (rule.enabled === false && !narrowed && Array.isArray(rule.matchPackageNames)) {
      for (const name of rule.matchPackageNames) names.add(name);
    }
  }
  return names;
}

function collectNumbers(node, out = []) {
  if (Array.isArray(node)) {
    for (const value of node) collectNumbers(value, out);
  } else if (node && typeof node === 'object') {
    for (const value of Object.values(node)) collectNumbers(value, out);
  } else if (typeof node === 'number') {
    out.push(node);
  }
  return out;
}

const cfg = readConfig();
const workflow = readWorkflow();

// (a) release-age is a duration STRING (the schema type is ["string","null"]),
// and the pnpm integer never leaks into the Renovate file.
const npm = npmRule(cfg);
assert.ok(npm, 'no packageRules entry matches the npm datasource');
assert.strictEqual(npm.minimumReleaseAge, '1 day', 'npm release-age must be "1 day"');
assert.ok(
  !collectNumbers(cfg).includes(1440),
  'renovate.json must not use the integer 1440 — minimumReleaseAge is a duration string',
);
console.log('PASS (a) npm release-age is the string "1 day" and no integer 1440 appears');

// (b) strict internal checks: the branch is born only after the quarantine.
assert.strictEqual(npm.internalChecksFilter, 'strict', 'npm rule must set internalChecksFilter: strict');
console.log('PASS (b) npm rule sets internalChecksFilter: strict');

// (c) no automerge path — a human merges after the full CI gate.
assert.strictEqual(cfg.automerge, false, 'automerge must be false');
assert.strictEqual(cfg.platformAutomerge, false, 'platformAutomerge must be false');
console.log('PASS (c) automerge and platformAutomerge are both false');

// (c2) the top-level flags alone are NOT enough: packageRules apply after the
// top-level config and after every preset's rules, so a preset automerge rule
// (config:best-practices -> config:recommended) would win. The repository-wide
// override must be the LAST packageRule — and it must actually cover scoped
// names: Renovate's own string-pattern table says `abc*` does NOT match
// `abc/def`, so a bare `*` misses @types/node, @prisma/client and
// actions/checkout. `**` and /regex/ are the forms that cross a slash.
const rules = cfg.packageRules || [];
assert.ok(rules.length > 0, 'renovate.json has no packageRules');
const catchAll = rules[rules.length - 1];
assert.ok(
  Array.isArray(catchAll.matchPackageNames) && catchAll.matchPackageNames.includes('*'),
  'the LAST packageRule must be the catch-all automerge disable',
);
const crossesSlash = (p) => p === '**' || (p.startsWith('/') && p.endsWith('/'));
assert.ok(
  catchAll.matchPackageNames.some(crossesSlash),
  'catch-all must include a pattern that crosses "/" ("**" or a /regex/) — bare "*" does not match scoped names',
);
assert.strictEqual(catchAll.automerge, false, 'catch-all packageRule must set automerge: false');
assert.strictEqual(catchAll.platformAutomerge, false, 'catch-all packageRule must set platformAutomerge: false');
for (const narrowing of ['matchFileNames', 'matchDatasources', 'matchDepTypes']) {
  assert.strictEqual(
    catchAll[narrowing],
    undefined,
    `catch-all must not be narrowed by ${narrowing} — a narrowed rule is not repository-wide`,
  );
}
console.log('PASS (c2) last packageRule is an unnarrowed catch-all automerge: false that crosses "/"');

// (d) ecosystems: Cargo and docker-compose are off (D-07).
assert.ok(cfg.cargo && cfg.cargo.enabled === false, 'cargo manager must be disabled');
assert.ok(
  cfg['docker-compose'] && cfg['docker-compose'].enabled === false,
  'docker-compose manager must be disabled',
);
console.log('PASS (d) cargo and docker-compose managers are disabled');

// (e) every globally-held Tier-5 name sits in an enabled:false rule.
const GLOBAL_HOLDS = [
  'typescript',
  'i18next',
  'react-i18next',
  'preact',
  'web-push',
  'pdf-parse',
  'officeparser',
  'nitro',
  '@tauri-apps/cli',
  '@prisma/client',
  '@tanstack/react-router',
];
const disabled = disabledNames(cfg);
const missingGlobal = GLOBAL_HOLDS.filter((name) => !disabled.has(name));
assert.deepStrictEqual(missingGlobal, [], `Tier-5 names missing from a disabled rule: ${missingGlobal.join(', ')}`);
console.log(`PASS (e) all ${GLOBAL_HOLDS.length} sampled global Tier-5 holds are disabled`);

// (f) the four server-only holds are scoped to the server manifest: the
// widget's ioredis and the collector's Milvus SDK must stay updatable.
const serverRule = (cfg.packageRules || []).find(
  (rule) =>
    rule.enabled === false &&
    Array.isArray(rule.matchPackageNames) &&
    rule.matchPackageNames.includes('ioredis') &&
    Array.isArray(rule.matchFileNames) &&
    rule.matchFileNames.includes('packages/server/package.json'),
);
assert.ok(serverRule, 'no server-scoped disabled rule for ioredis');
for (const name of ['ioredis', 'jsdom', 'undici', '@zilliz/milvus2-sdk-node']) {
  assert.ok(serverRule.matchPackageNames.includes(name), `server-scoped rule is missing ${name}`);
}
console.log('PASS (f) ioredis, jsdom, undici and @zilliz/milvus2-sdk-node are disabled only for packages/server');

// (g) the collector Dockerfile is excluded pending the owner's node:26 decision.
const collectorRule = (cfg.packageRules || []).find(
  (rule) => rule.enabled === false && Array.isArray(rule.matchFileNames) && rule.matchFileNames.includes('docker/Dockerfile.collector'),
);
assert.ok(collectorRule, 'docker/Dockerfile.collector is not excluded');
console.log('PASS (g) docker/Dockerfile.collector is excluded via matchFileNames');

// (h) the caret convention restored in Phase 253 survives :pinDevDependencies.
const devRule = (cfg.packageRules || []).find(
  (rule) => Array.isArray(rule.matchDepTypes) && rule.matchDepTypes.includes('devDependencies') && rule.rangeStrategy === 'replace',
);
assert.ok(devRule, 'no devDependencies rangeStrategy: replace rule — :pinDevDependencies would win');
console.log('PASS (h) devDependencies use rangeStrategy: replace');

// (h2) pnpm catalog entries get depType `pnpm.catalog.<name>`, which is
// outside devDependencies; keep the caret convention explicit with a
// rangeStrategy: replace rule (CAT-01).
const catalogRule = (cfg.packageRules || []).find(
  (rule) =>
    Array.isArray(rule.matchDepTypes) &&
    rule.matchDepTypes.includes('/^pnpm\\.catalog\\./') &&
    rule.rangeStrategy === 'replace',
);
assert.ok(catalogRule, 'no pnpm.catalog.* rangeStrategy: replace rule — catalog carets could be pinned');
console.log('PASS (h2) pnpm.catalog.* entries use rangeStrategy: replace');

// (i) the birth window and its timezone.
assert.ok(Array.isArray(cfg.schedule) && cfg.schedule.includes('* 8-11 * * 1'), 'schedule must include "* 8-11 * * 1"');
assert.strictEqual(cfg.timezone, 'Europe/Rome', 'timezone must be Europe/Rome');
console.log('PASS (i) schedule is "* 8-11 * * 1" in Europe/Rome');

// (j) the workflow: SHA-pinned actions, secret-only token, read-only permissions.
assert.match(
  workflow,
  /^\s*-\s+uses:\s+actions\/checkout@[0-9a-f]{40}\b/m,
  'actions/checkout is not pinned to a 40-char SHA',
);
assert.match(
  workflow,
  /^\s*-\s+uses:\s+renovatebot\/github-action@[0-9a-f]{40}\b/m,
  'renovatebot/github-action is not pinned to a 40-char SHA',
);
assert.match(workflow, /\$\{\{\s*secrets\.RENOVATE_TOKEN\s*\}\}/, 'token is not read from secrets.RENOVATE_TOKEN');
assert.match(workflow, /permissions:\s*\n\s*contents:\s*read\b/, 'workflow permissions are not contents: read');
assert.match(workflow, /cron:\s*'0 7 \* \* 1'/, "cron is not '0 7 * * 1'");
console.log('PASS (j) workflow is SHA-pinned, reads secrets.RENOVATE_TOKEN, contents: read, cron 0 7 * * 1');

// (j2) workflow_dispatch runs the workflow file from the SELECTED BRANCH, so
// the in-file `if:` is only defense in depth. The enforcement point is the
// protected `renovate` environment (server-side deployment-branch policy), and
// the token must be an ENVIRONMENT secret there.
assert.match(
  workflow,
  /^\s*if:\s*github\.ref\s*==\s*'refs\/heads\/main'\s*$/m,
  'renovate job lost the defense-in-depth ref guard',
);
assert.match(
  workflow,
  /^\s*environment:\s*renovate\s*$/m,
  'renovate job is not bound to the protected `renovate` environment (the real security boundary)',
);
console.log('PASS (j2) renovate job is bound to the protected environment and keeps the ref guard');

// (j3) the job must name the repository it runs on. The action forwards
// `RENOVATE_*` env vars; `repositories` is globalOnly with no default and
// `autodiscover` is off, so without this the job is green and opens no PR.
assert.match(
  workflow,
  /^\s*RENOVATE_REPOSITORIES:\s*\$\{\{\s*github\.repository\s*\}\}\s*$/m,
  'renovate job does not set RENOVATE_REPOSITORIES — it would run against zero repositories',
);
console.log('PASS (j3) renovate job targets this repository explicitly');

// (k) no credential-shaped literal, ever.
assert.ok(
  !/(gh[pousr]_|github_pat_)/.test(workflow),
  'workflow contains a PAT-shaped literal',
);
console.log('PASS (k) workflow contains no PAT-shaped literal');

console.log('\nrenovate-config self-test: 15 passed, 0 failed');
