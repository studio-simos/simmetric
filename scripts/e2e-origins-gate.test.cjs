#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/e2e-origins-gate.cjs (Phase 243, plan 243-10 Task 2).
 *
 * The gate is the detector, so a broken detector must break the check that
 * notices it. Four probative arms, each with a real run rather than a
 * description:
 *
 *   (a) the real repository is green (the gate exits 0 and prints its OK line);
 *   (b) a commented URL is NOT flagged while the same URL in executable code IS
 *       — the comment stripper is string-aware (`http://` is not a comment);
 *   (c) a spec without the shared-origins import fails, one with it passes;
 *   (d) an executable `setItem("language", …)` fails while `simmetric-language`
 *       passes (UI-SPEC C-4).
 *
 * Fixtures live under `os.tmpdir()`, never under `.planning/` (gitignored).
 */

const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gate = path.join(__dirname, 'e2e-origins-gate.cjs');
// Static require so knip traces the helper exports; `gate` stays the absolute
// path for the child spawn below.
const { stripComments, findOrigins, findLegacyLanguage, checkTree } = require('./e2e-origins-gate.cjs');

const IMPORT = 'import { FRONTEND_ORIGIN } from "./lib/endpoints";\n';

function withFixtureTree(files, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-origins-'));
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(root, 'e2e', name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
    return fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

// (a) real-repo run
const stdout = execFileSync('node', [gate], { encoding: 'utf8' });
assert.match(stdout, /e2e origins gate: OK/);
console.log('PASS (a) real-repo E2E tree is free of loopback/legacy-key drift');

// (b) comments are not code; the same literal in code is
const commented = [
  IMPORT,
  '// documented doctrine: http://localhost:5173 is the preview origin',
  '/* block comment: 127.0.0.1:3000 and localhost:3211 are documented */',
  'export const untouched = 1;',
  '',
].join('\n');
assert.deepStrictEqual(findOrigins(stripComments(commented)), []);
const executable = `${IMPORT}export const url = "http://localhost:5173";\n`;
const executableFindings = findOrigins(stripComments(executable));
assert.strictEqual(executableFindings.length, 1);
assert.strictEqual(executableFindings[0].literal, 'localhost:5173');
console.log('PASS (b) a commented URL is ignored while the same URL in code is flagged');

withFixtureTree(
  {
    'commented.spec.ts': commented,
    'executable.spec.ts': executable,
  },
  (root) => {
    const result = checkTree(root);
    assert.deepStrictEqual(
      result.origins.map((finding) => `${finding.file}:${finding.line}`),
      ['e2e/executable.spec.ts:2'],
    );
    assert.deepStrictEqual(result.imports, []);
    console.log('PASS (b2) file-level scan flags only the executable literal');
  },
);

// (c) every spec must import the shared origins module
withFixtureTree({ 'noimport.spec.ts': 'export const x = 1;\n' }, (root) => {
  const result = checkTree(root);
  assert.deepStrictEqual(result.imports, [{ file: 'e2e/noimport.spec.ts' }]);
  console.log('PASS (c) a spec without the shared-origins import fails');
});
withFixtureTree({ 'withimport.spec.ts': IMPORT }, (root) => {
  assert.deepStrictEqual(checkTree(root).imports, []);
  console.log('PASS (c2) a spec importing ./lib/endpoints passes (extensionless form)');
});

// (d) legacy `language` fails; `simmetric-language` passes
withFixtureTree(
  { 'legacy.spec.ts': `${IMPORT}localStorage.setItem("language", "en");\n` },
  (root) => {
    const result = checkTree(root);
    assert.strictEqual(result.legacy.length, 1);
    assert.strictEqual(result.legacy[0].line, 2);
    console.log('PASS (d) an executable legacy "language" seed fails');
  },
);
withFixtureTree(
  {
    'shipped.spec.ts': [
      IMPORT,
      'localStorage.setItem("simmetric-language", "en");',
      'localStorage.setItem(`simmetric-language`, "en");',
      '',
    ].join('\n'),
  },
  (root) => {
    assert.deepStrictEqual(checkTree(root).legacy, []);
    console.log('PASS (d2) simmetric-language (quoted and template forms) passes');
  },
);

// Sanity: the bare-identifier form is still the legacy key.
assert.strictEqual(findLegacyLanguage('setItem(language, "en");').length, 1);
assert.strictEqual(findLegacyLanguage('setItem(simmetric-language, "en");').length, 0);

console.log('\ne2e origins self-test: OK');
