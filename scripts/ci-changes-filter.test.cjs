#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/ci-changes.cjs (DEBT-03, T-267-07).
 *
 * (a) push happy path: a package file widens every tauri output and e2e;
 * (b) a docs-only diff widens nothing;
 * (c) pull_request uses the PR base SHA with `git diff`;
 * (d) an empty and an all-zero base fall back to `git ls-tree` at HEAD;
 * (e) a throwing runGit fails CLOSED to every output true + failClosed;
 * (f) per-platform narrowing: only a platform-only file narrows to one
 *     platform; shared or unrecognised desktop files widen all three;
 * (g) ci.yml wires every platform job to its own changes output.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const gate = path.join(__dirname, 'ci-changes.cjs');
const { computeFilter } = require(gate);

const ALL_TAURI = { tauri_linux: true, tauri_windows: true, tauri_macos: true };

function recorder(stdout, calls) {
  return (args) => {
    calls.push(args);
    return stdout;
  };
}

function filterFiles(files) {
  return computeFilter({
    eventName: 'push',
    beforeSha: 'aaaa',
    headSha: 'bbbb',
    runGit: () => files,
  });
}

// (a) push happy path: a packages/ path matches both the tauri outputs and e2e.
{
  const calls = [];
  const out = computeFilter({
    eventName: 'push',
    beforeSha: 'aaaa',
    headSha: 'bbbb',
    runGit: recorder('packages/frontend/src/main.tsx\n', calls),
  });
  assert.deepStrictEqual(out, { ...ALL_TAURI, e2e: true });
  assert.deepStrictEqual(calls, [['diff', '--name-only', 'aaaa', 'bbbb']]);
}
console.log('PASS (a) push happy path widens every tauri output and e2e');

// (b) docs-only diff widens neither.
{
  const out = filterFiles('docs/README.md\n.github/ISSUE_TEMPLATE.md\n');
  assert.deepStrictEqual(out, {
    tauri_linux: false,
    tauri_windows: false,
    tauri_macos: false,
    e2e: false,
  });
}
console.log('PASS (b) docs-only diff widens nothing');

// (b2) shared desktop inputs widen all three platforms but not e2e.
{
  for (const files of [
    'src-tauri/tauri.conf.json\n',
    'src-tauri/src/lib.rs\n',
    'src-tauri/Cargo.toml\n',
    'scripts/tauri/prepare-desktop.cjs\n',
    'scripts/tauri/verify-bundle.cjs\n',
    'src-tauri/some-new-file.txt\n',
    'scripts/tauri/some-new-helper.cjs\n',
  ]) {
    assert.deepStrictEqual(
      filterFiles(files),
      { ...ALL_TAURI, e2e: false },
      `${files.trim()} must widen every tauri platform (fail-closed)`,
    );
  }
  assert.deepStrictEqual(
    filterFiles('package.json\n'),
    { ...ALL_TAURI, e2e: true },
    'root package.json widens every tauri output and e2e',
  );
  assert.deepStrictEqual(
    filterFiles('.github/workflows/ci.yml\n'),
    { ...ALL_TAURI, e2e: true },
    'a workflow change widens every tauri output and e2e',
  );
}
console.log('PASS (b2) shared and unrecognised desktop paths widen all three platforms');

// (b3) platform-only files narrow to their own platform.
{
  const cases = [
    ['src-tauri/tauri.macos.conf.json', 'tauri_macos'],
    ['src-tauri/Info.plist', 'tauri_macos'],
    ['src-tauri/Entitlements.plist', 'tauri_macos'],
    ['scripts/tauri/sign-macos-resources.cjs', 'tauri_macos'],
    ['scripts/tauri/smoke-desktop-macos.cjs', 'tauri_macos'],
    ['src-tauri/tauri.windows.conf.json', 'tauri_windows'],
    ['scripts/tauri/smoke-desktop-windows.cjs', 'tauri_windows'],
    ['scripts/tauri/smoke-desktop.cjs', 'tauri_linux'],
  ];
  for (const [file, expected] of cases) {
    const out = filterFiles(`${file}\n`);
    const want = {
      tauri_linux: expected === 'tauri_linux',
      tauri_windows: expected === 'tauri_windows',
      tauri_macos: expected === 'tauri_macos',
      e2e: false,
    };
    assert.deepStrictEqual(out, want, `${file} must narrow to ${expected} only`);
  }
  // A mixed diff is the union: one macOS-only file + one shared file widens all.
  assert.deepStrictEqual(
    filterFiles('src-tauri/tauri.macos.conf.json\nsrc-tauri/src/lib.rs\n'),
    { ...ALL_TAURI, e2e: false },
  );
}
console.log('PASS (b3) platform-only files narrow to their platform; a shared file widens all');

// (c) pull_request resolves the base from PR_BASE_SHA.
{
  const calls = [];
  const out = computeFilter({
    eventName: 'pull_request',
    beforeSha: 'ignored-before',
    prBaseSha: 'prbase',
    headSha: 'prhead',
    runGit: recorder('e2e/login.spec.ts\n', calls),
  });
  assert.deepStrictEqual(out, {
    tauri_linux: false,
    tauri_windows: false,
    tauri_macos: false,
    e2e: true,
  });
  assert.deepStrictEqual(calls, [['diff', '--name-only', 'prbase', 'prhead']]);
}
console.log('PASS (c) pull_request uses the PR base SHA');

// (d) an empty and an all-zero base fall back to ls-tree at HEAD.
{
  const zero = '0000000000000000000000000000000000000000';
  for (const base of ['', zero]) {
    const calls = [];
    const out = computeFilter({
      eventName: 'push',
      beforeSha: base,
      headSha: 'headsha',
      runGit: recorder('packages/server/src/index.ts\n', calls),
    });
    assert.deepStrictEqual(out, { ...ALL_TAURI, e2e: true });
    assert.deepStrictEqual(calls, [['ls-tree', '-r', '--name-only', 'headsha']]);
  }
}
console.log('PASS (d) empty and zero base fall back to ls-tree');

// (e) a throwing runGit fails CLOSED.
{
  const out = computeFilter({
    eventName: 'push',
    beforeSha: 'aaaa',
    headSha: 'bbbb',
    runGit: () => {
      throw new Error('git exploded');
    },
  });
  assert.deepStrictEqual(out, { ...ALL_TAURI, e2e: true, failClosed: true });
}
console.log('PASS (e) a throwing runGit fails closed to every output true');

// (f) ci.yml wires the changes outputs and each platform job to its own gate.
{
  const ci = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  const changesBlock = ci.slice(ci.indexOf('\n  changes:\n'));
  const outputsBlock = changesBlock.slice(
    changesBlock.indexOf('    outputs:'),
    changesBlock.indexOf('    steps:'),
  );
  for (const name of ['tauri_linux', 'tauri_windows', 'tauri_macos', 'e2e']) {
    assert.ok(
      outputsBlock.includes(`${name}: \${{ steps.filter.outputs.${name} }}`),
      `changes job must declare the ${name} output`,
    );
  }
  const expectations = [
    ['tauri-build', 'tauri_linux'],
    ['tauri-build-windows', 'tauri_windows'],
    ['tauri-smoke-windows', 'tauri_windows'],
    ['tauri-build-macos', 'tauri_macos'],
    ['tauri-smoke-macos', 'tauri_macos'],
  ];
  const jobBlock = (name) => {
    const start = ci.indexOf(`\n  ${name}:\n`);
    assert.ok(start !== -1, `ci.yml must define the ${name} job`);
    const rest = ci.slice(start + 1);
    const next = rest.search(/\n  [A-Za-z0-9_-]+:\n/);
    return next === -1 ? rest : rest.slice(0, next);
  };
  for (const [job, output] of expectations) {
    assert.ok(
      jobBlock(job).includes(`if: needs.changes.outputs.${output} == 'true'`),
      `${job} must be gated by changes.${output}`,
    );
  }
  // The desktop-only scope switch: workflow_dispatch `ci_scope` overrides the
  // CI_SCOPE repository variable for one run; the helper receives the
  // effective value and every non-desktop job is gated off while it narrows.
  assert.ok(
    changesBlock.includes(
      'CI_SCOPE: ${{ github.event_name == \'workflow_dispatch\' && inputs.ci_scope || vars.CI_SCOPE }}',
    ),
    'changes job must forward the effective scope (dispatch input over variable) to the helper',
  );
  assert.ok(
    ci.includes('workflow_dispatch:\n    inputs:\n') &&
      ci.includes('      ci_scope:') &&
      ci.includes('        type: choice'),
    'workflow_dispatch must expose the one-shot ci_scope choice input',
  );
  const fullCi =
    "(github.event_name == 'workflow_dispatch' && (inputs.ci_scope == 'all' || inputs.ci_scope == '')) || " +
    "(github.event_name != 'workflow_dispatch' && (vars.CI_SCOPE == '' || vars.CI_SCOPE == 'all'))";
  for (const job of [
    'test-unit',
    'test-integration-server',
    'test-integration-collector',
    'test-airgap',
    'migration-safety-check',
    'license-policy-check',
    'audit-prod',
    'repo-boundary-check',
    'compose-config',
    'build',
    'security',
  ]) {
    assert.ok(
      jobBlock(job).includes(`if: ${fullCi}`),
      `${job} must be gated off while a narrowing scope is active`,
    );
  }
  assert.ok(
    jobBlock('test-e2e').includes(`if: (${fullCi}) && needs.changes.outputs.e2e == 'true'`),
    'test-e2e must combine the scope gate with its e2e output',
  );
  assert.ok(
    jobBlock('cla-check').includes(`if: (${fullCi}) && github.event_name == 'pull_request'`),
    'cla-check must combine the scope gate with its PR-only condition',
  );
  for (const job of ['lint-and-typecheck', 'tauri-build', 'tauri-build-windows', 'tauri-build-macos']) {
    assert.ok(
      !jobBlock(job).includes('vars.CI_SCOPE') && !jobBlock(job).includes('inputs.ci_scope'),
      `${job} must stay ungated by the scope switch (prerequisite or changes-output driven)`,
    );
  }
}
console.log('PASS (f) ci.yml wires each platform job to its own changes output and scope switch');

// (g) CI_SCOPE overrides the diff with a desktop-only targeted run.
{
  const gitThatThrows = () => {
    throw new Error('git must not be consulted when CI_SCOPE is set');
  };
  for (const [scope, expected] of [
    ['tauri-macos', { tauri_linux: false, tauri_windows: false, tauri_macos: true, e2e: false }],
    ['tauri-windows', { tauri_linux: false, tauri_windows: true, tauri_macos: false, e2e: false }],
    ['tauri-linux', { tauri_linux: true, tauri_windows: false, tauri_macos: false, e2e: false }],
    ['tauri-all', { ...ALL_TAURI, e2e: false }],
    [' tauri-macos ', { tauri_linux: false, tauri_windows: false, tauri_macos: true, e2e: false }],
  ]) {
    assert.deepStrictEqual(
      computeFilter({
        eventName: 'push',
        beforeSha: 'aaaa',
        headSha: 'bbbb',
        scope,
        runGit: gitThatThrows,
      }),
      expected,
      `scope ${scope} must select only its desktop subset without consulting git`,
    );
  }
  const originalError = console.error;
  console.error = () => {};
  let unknown;
  try {
    unknown = computeFilter({
      eventName: 'push',
      beforeSha: 'aaaa',
      headSha: 'bbbb',
      scope: 'macos',
      runGit: gitThatThrows,
    });
  } finally {
    console.error = originalError;
  }
  assert.deepStrictEqual(
    unknown,
    { ...ALL_TAURI, e2e: false },
    'an unknown CI_SCOPE must fail closed to all three desktop platforms',
  );
  assert.deepStrictEqual(
    computeFilter({
      eventName: 'push',
      beforeSha: 'aaaa',
      headSha: 'bbbb',
      scope: '',
      runGit: () => 'src-tauri/tauri.macos.conf.json\n',
    }),
    { tauri_linux: false, tauri_windows: false, tauri_macos: true, e2e: false },
    'an empty CI_SCOPE keeps the normal diff filter',
  );
  // `all` (the dispatch input default) also keeps the normal diff filter.
  const calls = [];
  assert.deepStrictEqual(
    computeFilter({
      eventName: 'workflow_dispatch',
      headSha: 'headsha',
      scope: 'all',
      runGit: recorder('packages/frontend/src/main.tsx\n', calls),
    }),
    { ...ALL_TAURI, e2e: true },
    'scope all must run the normal diff filter',
  );
  assert.deepStrictEqual(calls, [['ls-tree', '-r', '--name-only', 'headsha']]);
}
console.log('PASS (g) the scope switch narrows to the chosen desktop subset and fails closed on typos');

console.log('\nci-changes-filter self-test: OK');
