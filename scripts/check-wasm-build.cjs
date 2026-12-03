#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/check-wasm-build.cjs
 *
 * Build-output gate for the wasm-core crate: after `pnpm wasm:build` the
 * wasm-pack output directory `packages/wasm-core/pkg/` must contain the
 * emitted JS glue, the .wasm binary, and the TypeScript declarations that
 * Task 3's same-origin loader and Task 4's parity test consume.
 *
 * Exits non-zero with `file not found` when any expected artifact is
 * missing (e.g. before the crate exists or before the first build).
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PKG_DIR = path.join(ROOT, 'packages', 'wasm-core', 'pkg');

const EXPECTED = [
  'simmetric_wasm_core.js',
  'simmetric_wasm_core_bg.wasm',
  'simmetric_wasm_core.d.ts',
];

let failed = false;
for (const name of EXPECTED) {
  const full = path.join(PKG_DIR, name);
  if (!fs.existsSync(full)) {
    console.error(`file not found: packages/wasm-core/pkg/${name}`);
    failed = true;
  }
}

if (failed) {
  console.error('Run `pnpm wasm:build` first to emit the wasm-pack output.');
  process.exit(1);
}

console.log(`wasm-core build output OK: ${EXPECTED.join(', ')} present.`);
