#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri-windows-build.test.cjs
 *
 * Contract tests for the Windows desktop build surface (D-04, D-09; DESK-02):
 * the `tauri.windows.conf.json` overlay selects NSIS with the offline WebView2
 * installer and currentUser install mode, the base `tauri.conf.json` stays
 * Linux-only, and `src-tauri/src/platform.rs` exposes the target abstraction.
 * Zero dependencies, network free.
 *
 * Lives directly in scripts/ because scripts/run-script-selftests.cjs globs only
 * `scripts/*.test.cjs` (non-recursive).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const fixtures = [];

try {
  // ── Group 1: the Windows overlay selects NSIS + offline WebView2 ─────────
  {
    const windowsConfig = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'tauri.windows.conf.json'), 'utf8'),
    );
    const bundle = windowsConfig.bundle;
    assert.deepStrictEqual(bundle.targets, ['nsis']);
    assert.deepStrictEqual(bundle.windows.webviewInstallMode, {
      type: 'offlineInstaller',
      silent: true,
    });
    assert.strictEqual(bundle.windows.nsis.installMode, 'currentUser');
    assert.strictEqual(bundle.windows.bundleVCRuntime, true);
    assert.strictEqual(bundle.windows.minimumWebview2Version, null);
    assert.strictEqual(bundle.windows.signCommand, null);

    const resources = bundle.resources;
    assert.strictEqual(resources['runtime/MANIFEST.json'], 'MANIFEST.json');
    for (const [from, to] of Object.entries({
      'runtime/server': 'server',
      'runtime/collector': 'collector',
      'runtime/frontend': 'frontend',
      'runtime/pg': 'pg',
      'runtime/models': 'models',
      'runtime/assets/ocr/tessdata': 'server/assets/ocr/tessdata',
    })) {
      assert.strictEqual(resources[from], to, `resource ${from} must map to ${to}`);
    }
    console.log('PASS Windows overlay selects NSIS, offlineInstaller/currentUser and MANIFEST.json');
  }

  // ── Group 2: the base config stays Linux-only and has no updater ─────────
  {
    const base = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'),
    );
    assert.deepStrictEqual(base.bundle.targets, ['deb', 'appimage']);
    assert.strictEqual(base.bundle.createUpdaterArtifacts, false);
    assert.ok(base.bundle.externalBin.includes('binaries/simmetric-node'));
    assert.strictEqual(base.bundle.windows, undefined, 'base config must not carry Windows keys');
    console.log('PASS base config keeps targets deb/appimage, updater disabled and Linux externalBin');
  }

  // ── Group 3: platform.rs exposes the pure target abstraction ─────────────
  {
    const platform = fs.readFileSync(
      path.join(REPO_ROOT, 'src-tauri', 'src', 'platform.rs'),
      'utf8',
    );
    assert.ok(platform.includes('enum TargetOs'), 'platform.rs must define TargetOs');
    assert.ok(platform.includes('fn exe_name_for'), 'platform.rs must define exe_name_for');
    assert.ok(platform.includes('TargetOs::Windows'));
    assert.ok(platform.includes('TargetOs::Linux'));
    console.log('PASS platform.rs defines TargetOs and exe_name_for');
  }
} finally {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ntauri-windows-build self-test: OK');
