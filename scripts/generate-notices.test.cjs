#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/generate-notices.cjs --check normalizing the manual
 * "Redistributed binary components" section (WR-06). The script's own
 * `--self-test` mode runs without pnpm or git, so this stays host-independent.
 */

const assert = require('node:assert');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = path.join(__dirname, 'generate-notices.cjs');
const result = spawnSync(process.execPath, [script, '--self-test'], {
  encoding: 'utf8',
  timeout: 30_000,
});

assert.strictEqual(
  result.status,
  0,
  `generate-notices --self-test exited ${result.status}: ${result.stderr || result.stdout}`,
);
assert.ok(
  String(result.stdout).includes('generate-notices self-test: OK'),
  `missing OK marker: ${result.stdout}${result.stderr}`,
);

console.log('\ngenerate-notices self-test: OK');
