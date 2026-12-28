#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri-macos-build.test.cjs
 *
 * Contract tests for the macOS desktop build surface (D-03, D-04, D-05, D-06,
 * D-07, D-08; DESK-03): the `tauri.macos.conf.json` overlay selects dmg/app
 * with macOS 14+, hardened runtime, entitlements, infoPlist and null signing;
 * the base `tauri.conf.json` stays Linux-only; Info.plist narrows ATS to local
 * networking; Entitlements.plist carries only the three hardened-runtime keys;
 * Cargo.toml keeps keyring 4.2.0 on default features; platform.rs exposes
 * TargetOs::MacOs; and prepare-desktop exports the arch-aware macOS target
 * table, pins and manifest without universal binary construction.
 * Zero dependencies, network free.
 *
 * Lives directly in scripts/ because scripts/run-script-selftests.cjs globs only
 * `scripts/*.test.cjs` (non-recursive).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const tool = require('./tauri/prepare-desktop.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const fixtures = [];

/** Extract one top-level workflow job block (2-space job key -> next job key). */
function jobBlock(text, name) {
  const marker = `\n  ${name}:\n`;
  const start = text.indexOf(marker);
  if (start === -1) return null;
  const rest = text.slice(start + 1);
  const next = rest.search(/\n  [A-Za-z0-9_-]+:\n/);
  return next === -1 ? rest : rest.slice(0, next);
}

function plistKeys(xml) {
  return [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]);
}

try {
  // ── Group 1: the macOS overlay selects dmg/app with macOS 14+ ──────────
  {
    const macosConfig = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'tauri.macos.conf.json'), 'utf8'),
    );
    const bundle = macosConfig.bundle;
    assert.deepStrictEqual(bundle.targets, ['dmg', 'app']);
    assert.strictEqual(bundle.macOS.minimumSystemVersion, '14.0');
    assert.strictEqual(bundle.macOS.hardenedRuntime, true);
    assert.strictEqual(bundle.macOS.entitlements, './Entitlements.plist');
    assert.strictEqual(bundle.macOS.infoPlist, './Info.plist');
    assert.strictEqual(bundle.macOS.signingIdentity, null);

    const resources = bundle.resources;
    const expectedResources = {
      'runtime/server': 'server',
      'runtime/collector': 'collector',
      'runtime/frontend': 'frontend',
      'runtime/pg': 'pg',
      'runtime/models': 'models',
      'runtime/assets/ocr/tessdata': 'server/assets/ocr/tessdata',
      'runtime/MANIFEST.json': 'MANIFEST.json',
    };
    assert.deepStrictEqual(resources, expectedResources);
    console.log('PASS macOS overlay selects dmg/app, macOS 14.0, hardened runtime, entitlements and seven resources');
  }

  // ── Group 2: the base config stays Linux-only and has no updater ────────
  {
    const base = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'),
    );
    assert.deepStrictEqual(base.bundle.targets, ['deb', 'appimage']);
    assert.strictEqual(base.bundle.createUpdaterArtifacts, false);
    assert.ok(base.bundle.externalBin.includes('binaries/simmetric-node'));
    assert.strictEqual(base.bundle.macOS, undefined, 'base config must not carry macOS keys');
    assert.strictEqual(base.bundle.windows, undefined, 'base config must not carry Windows keys');
    console.log('PASS base config keeps targets deb/appimage, updater disabled and Linux externalBin');
  }

  // ── Group 3: Info.plist narrows ATS to local networking ─────────────────
  {
    const info = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'Info.plist'), 'utf8');
    assert.ok(info.includes('NSAppTransportSecurity'));
    assert.ok(info.includes('NSAllowsLocalNetworking'));
    assert.ok(!info.includes('NSAllowsArbitraryLoads'));
    assert.deepStrictEqual(plistKeys(info).sort(), [
      'NSAllowsLocalNetworking',
      'NSAppTransportSecurity',
    ]);
    console.log('PASS Info.plist carries only NSAppTransportSecurity.NSAllowsLocalNetworking');
  }

  // ── Group 4: Entitlements.plist carries exactly the three keys ──────────
  {
    const entitlements = fs.readFileSync(
      path.join(REPO_ROOT, 'src-tauri', 'Entitlements.plist'),
      'utf8',
    );
    assert.deepStrictEqual(plistKeys(entitlements).sort(), [
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
    ]);
    assert.strictEqual((entitlements.match(/<true\/>/g) || []).length, 3);
    console.log('PASS Entitlements.plist carries exactly the three hardened-runtime keys');
  }

  // ── Group 5: Cargo.toml keeps keyring 4.2.0 default and adds nothing ────
  {
    const cargo = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'Cargo.toml'), 'utf8');
    const section = (name) => {
      const marker = `[${name}]`;
      const start = cargo.indexOf(marker);
      assert.ok(start !== -1, `Cargo.toml must define ${marker}`);
      const rest = cargo.slice(start + marker.length);
      const next = rest.search(/\n\[[^\]]+\]\n/);
      return next === -1 ? rest : rest.slice(0, next);
    };

    const dependencies = section('dependencies');
    const dependencyKeys = [...dependencies.matchAll(/^([A-Za-z0-9_-]+)\s*=/gm)].map((m) => m[1]);
    assert.deepStrictEqual(
      dependencyKeys.sort(),
      [
        'dirs',
        'keyring',
        'libc',
        'rand',
        'serde',
        'serde_json',
        'tauri',
        'tauri-plugin-single-instance',
      ],
      'macOS support must not add any dependency beyond target-scoped windows-sys',
    );
    assert.ok(
      !/^windows-sys\s*=/m.test(dependencies),
      'windows-sys must be target-scoped, never a plain [dependencies] entry',
    );
    assert.match(
      dependencies,
      /^keyring = "4\.2\.0"\s*$/m,
      'keyring must stay 4.2.0 on its default features',
    );
    assert.ok(
      !cargo.includes('apple-native'),
      'keyring 4.2.0 has no apple-native feature and Cargo.toml must not reference it',
    );
    const targetBlocks = [...cargo.matchAll(/^\[target\.'([^']+)'\.dependencies\]$/gm)].map(
      (match) => match[1],
    );
    assert.deepStrictEqual(
      targetBlocks,
      ['cfg(windows)'],
      'only the existing target-scoped windows-sys block may exist',
    );
    console.log('PASS Cargo.toml keeps keyring 4.2.0 default, no apple-native and only target-scoped windows-sys');
  }

  // ── Group 6: platform.rs exposes TargetOs::MacOs ─────────────────────────
  {
    const platform = fs.readFileSync(
      path.join(REPO_ROOT, 'src-tauri', 'src', 'platform.rs'),
      'utf8',
    );
    assert.ok(platform.includes('enum TargetOs'), 'platform.rs must define TargetOs');
    assert.ok(platform.includes('TargetOs::MacOs'), 'platform.rs must expose TargetOs::MacOs');
    assert.ok(platform.includes('TargetOs::Linux'));
    assert.ok(platform.includes('TargetOs::Windows'));
    console.log('PASS platform.rs defines TargetOs with Linux, Windows and MacOs');
  }

  // ── Group 7: prepare-desktop macOS targets, pins and manifest ───────────
  {
    const arm = tool.TARGETS['macos-arm64'];
    const x64 = tool.TARGETS['macos-x64'];
    assert.ok(arm, 'TARGETS must define macos-arm64');
    assert.ok(x64, 'TARGETS must define macos-x64');

    assert.strictEqual(arm.os, 'macos');
    assert.strictEqual(arm.arch, 'arm64');
    assert.strictEqual(arm.targetTriple, 'aarch64-apple-darwin');
    assert.strictEqual(arm.nodeBinaryName, 'simmetric-node-aarch64-apple-darwin');
    assert.strictEqual(
      arm.node.sha256,
      'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
    );
    assert.strictEqual(arm.localRag, true);

    assert.strictEqual(x64.os, 'macos');
    assert.strictEqual(x64.arch, 'x64');
    assert.strictEqual(x64.targetTriple, 'x86_64-apple-darwin');
    assert.strictEqual(x64.nodeBinaryName, 'simmetric-node-x86_64-apple-darwin');
    assert.strictEqual(
      x64.node.sha256,
      '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
    );
    assert.strictEqual(x64.localRag, false);

    for (const target of [arm, x64]) {
      assert.deepStrictEqual(target.pgLayout, {
        root: 'runtime/pg',
        bin: 'bin',
        share: 'share/postgresql',
        lib: 'lib',
      });
    }

    const pins = Object.fromEntries(tool.MACOS_PINS.map((pin) => [pin.id, pin]));
    assert.strictEqual(
      pins['postgresql-19-macos'].sha256,
      '502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b',
    );
    assert.strictEqual(pins['postgresql-19-macos'].version, '19.0-3');
    assert.strictEqual(
      pins['pgvector-0.8.7-source'].sha256,
      'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
    );
    assert.strictEqual(pins['pgvector-0.8.7-source'].version, '0.8.7');

    const armManifest = tool.macosManifest(arm);
    assert.strictEqual(armManifest.os, 'macos');
    assert.strictEqual(armManifest.arch, 'arm64');
    assert.strictEqual(armManifest.targetTriple, 'aarch64-apple-darwin');
    assert.strictEqual(armManifest.localRag, true);
    assert.deepStrictEqual(armManifest.limitations, []);
    const armArtifacts = armManifest.artifacts.map((entry) => entry.artifact);
    assert.ok(armArtifacts.includes('onnxruntime-node-darwin-arm64'));
    assert.ok(armArtifacts.includes('lancedb-darwin-arm64'));

    const x64Manifest = tool.macosManifest(x64);
    assert.strictEqual(x64Manifest.arch, 'x64');
    assert.strictEqual(x64Manifest.targetTriple, 'x86_64-apple-darwin');
    assert.strictEqual(x64Manifest.localRag, false);
    assert.ok(Array.isArray(x64Manifest.limitations) && x64Manifest.limitations.length > 0);
    assert.ok(x64Manifest.limitations.includes('local-onnx-embeddings-unavailable'));
    assert.ok(x64Manifest.limitations.includes('local-lancedb-unavailable'));
    const x64Artifacts = x64Manifest.artifacts.map((entry) => entry.artifact);
    assert.ok(!x64Artifacts.some((name) => name.includes('onnxruntime') || name.includes('lancedb')));

    const prepareSource = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts', 'tauri', 'prepare-desktop.cjs'),
      'utf8',
    );
    assert.ok(prepareSource.includes("'-thin'"), 'prepare-desktop must thin Mach-O with lipo -thin');
    assert.ok(
      !/['"]-create['"]/.test(prepareSource) && !/lipo[^\n]*\s-create\b/.test(prepareSource),
      'prepare-desktop must never construct a universal binary with lipo -create',
    );
    assert.ok(
      !Object.keys(tool.TARGETS).some((id) => /universal/i.test(id)),
      'TARGETS must not define a universal macOS target',
    );
    console.log('PASS prepare-desktop exports macOS targets, exact pins and arch-aware manifest');
  }

  // ── Group 8: this test file names no signing secrets ────────────────────
  {
    const self = fs.readFileSync(__filename, 'utf8');
    const signingSecretNames = [
      ['APPLE_', 'CERTIFICATE'].join(''),
      ['APPLE_', 'CERTIFICATE', '_', 'PASSWORD'].join(''),
      ['APPLE_', 'SIGNING', '_', 'IDENTITY'].join(''),
      ['APPLE_', 'API', '_', 'KEY'].join(''),
      ['APPLE_', 'API', '_', 'ISSUER'].join(''),
      ['APPLE_', 'API', '_', 'KEY', '_', 'PATH'].join(''),
      ['APPLE_', 'ID'].join(''),
      ['APPLE_', 'PASSWORD'].join(''),
      ['APPLE_', 'TEAM', '_', 'ID'].join(''),
    ];
    for (const name of signingSecretNames) {
      assert.ok(
        !self.includes(name),
        `tauri-macos-build.test.cjs must not name the signing secret ${name}`,
      );
    }
    console.log('PASS macOS build test file carries no signing-secret names');
  }
} finally {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ntauri-macos-build self-test: OK');
