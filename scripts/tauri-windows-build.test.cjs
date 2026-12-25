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

function assertFiniteJobTimeout(block, name) {
  const match = block.match(/^ {4}timeout-minutes: (\d+)\s*$/m);
  assert.ok(match, `${name} must declare a job-level finite timeout-minutes`);
  assert.ok(Number(match[1]) > 0, `${name} timeout-minutes must be a positive integer`);
}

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

  // ── Group 4: Linux manifest entries carry the D-03 target identity ───────
  {
    const manifest = tool.linuxManifest();
    assert.strictEqual(manifest.os, 'linux');
    assert.strictEqual(manifest.arch, 'x64');
    assert.strictEqual(manifest.targetTriple, 'x86_64-unknown-linux-gnu');
    assert.strictEqual(manifest.artifacts.length, tool.PINS.length);
    assert.strictEqual(manifest.runtimeLibs.length, tool.RUNTIME_LIB_ARTIFACTS.length);
    for (const entry of [...manifest.artifacts, ...manifest.runtimeLibs, manifest.node]) {
      assert.strictEqual(entry.os, 'linux');
      assert.strictEqual(entry.arch, 'x64');
      assert.strictEqual(entry.targetTriple, 'x86_64-unknown-linux-gnu');
      assert.match(entry.sha256, /^[0-9a-f]{64}$/);
      assert.ok(entry.version, 'Linux manifest entry must carry version');
      assert.ok(entry.extractedTo, 'Linux manifest entry must carry extractedTo');
    }
    assert.strictEqual(manifest.node.version, tool.NODE_VERSION);
    assert.strictEqual(manifest.node.sha256, tool.NODE_SHA256);
    assert.strictEqual(manifest.node.extractedTo, `binaries/${tool.NODE_BIN_NAME}`);
    console.log('PASS Linux manifest entries carry os/arch/targetTriple with existing keys');
  }

  // ── Group 5: Windows manifest entries satisfy the D-03 schema ────────────
  {
    const target = tool.TARGETS['windows-x64'];
    const manifest = tool.windowsManifest(target, {
      pgvectorOutputs: [
        {
          artifact: 'pgvector-vector.dll',
          sha256: '1'.repeat(64),
          extractedTo: 'runtime/pg/lib/vector.dll',
        },
        {
          artifact: 'pgvector-vector.control',
          sha256: '2'.repeat(64),
          extractedTo: 'runtime/pg/share/extension/vector.control',
        },
        {
          artifact: 'pgvector-vector--0.8.7.sql',
          sha256: '3'.repeat(64),
          extractedTo: 'runtime/pg/share/extension/vector--0.8.7.sql',
        },
      ],
      vcDlls: [
        {
          file: 'vcruntime140.dll',
          version: '14.44.35211',
          sha256: '4'.repeat(64),
          extractedTo: 'runtime/pg/bin/vcruntime140.dll',
        },
        {
          file: 'vcruntime140_1.dll',
          version: '14.44.35211',
          sha256: '5'.repeat(64),
          extractedTo: 'runtime/pg/bin/vcruntime140_1.dll',
        },
        {
          file: 'msvcp140.dll',
          version: '14.44.35211',
          sha256: '6'.repeat(64),
          extractedTo: 'runtime/pg/bin/msvcp140.dll',
        },
      ],
      schemaEngine: 'runtime/server/prisma-engine/schema-engine-windows.exe',
      schemaEngineSha256: 'a'.repeat(64),
      rrfNode: 'runtime/server/native/rrf.node',
      rrfNodeSha256: 'b'.repeat(64),
    });
    assert.strictEqual(manifest.os, 'windows');
    assert.strictEqual(manifest.arch, 'x64');
    assert.strictEqual(manifest.targetTriple, 'x86_64-pc-windows-msvc');
    assert.strictEqual(manifest.node.version, target.node.version);
    assert.strictEqual(manifest.node.sha256, target.node.sha256);
    for (const entry of [...manifest.artifacts, manifest.node]) {
      for (const key of ['os', 'arch', 'targetTriple', 'version', 'sha256', 'extractedTo']) {
        assert.ok(
          entry[key] !== undefined && entry[key] !== '',
          `${entry.artifact || 'node'} is missing the D-03 field ${key}`,
        );
      }
      assert.strictEqual(entry.os, 'windows');
      assert.strictEqual(entry.arch, 'x64');
      assert.strictEqual(entry.targetTriple, 'x86_64-pc-windows-msvc');
      assert.match(entry.sha256, /^[0-9a-f]{64}$/);
    }
    const byArtifact = Object.fromEntries(
      manifest.artifacts.map((entry) => [entry.artifact, entry]),
    );
    assert.strictEqual(byArtifact.node.sha256, target.node.sha256);
    assert.strictEqual(
      byArtifact['postgresql-19-windows'].sha256,
      'f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80',
    );
    assert.strictEqual(
      byArtifact['pgvector-0.8.7-source'].sha256,
      'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
    );
    for (const artifact of [
      'pgvector-vector.dll',
      'pgvector-vector.control',
      'pgvector-vector--0.8.7.sql',
      ...tool.VC_RUNTIME_DLLS.map((dll) => `vc-runtime-${dll}`),
      'prisma-schema-engine-windows',
      'native-rrf-node',
    ]) {
      assert.ok(byArtifact[artifact], `Windows manifest is missing ${artifact}`);
    }
    assert.ok(
      byArtifact['prisma-schema-engine-windows'].extractedTo.includes('schema-engine-windows.exe'),
    );
    assert.ok(byArtifact['native-rrf-node'].extractedTo.includes('rrf.node'));
    console.log('PASS Windows manifest entries carry all six D-03 fields for every artifact');
  }

  // ── Group 6: ci.yml Windows build + fresh-runner smoke jobs (D-12) ───────
  {
    const ci = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const build = jobBlock(ci, 'tauri-build-windows');
    const smoke = jobBlock(ci, 'tauri-smoke-windows');
    assert.ok(build, 'ci.yml must define the tauri-build-windows job');
    assert.ok(smoke, 'ci.yml must define the tauri-smoke-windows job');

    assertFiniteJobTimeout(build, 'tauri-build-windows');
    assertFiniteJobTimeout(smoke, 'tauri-smoke-windows');
    for (const [name, block] of [['tauri-build-windows', build], ['tauri-smoke-windows', smoke]]) {
      assert.match(block, /^ {4}runs-on: windows-latest\s*$/m, `${name} must run on windows-latest`);
      assert.ok(
        block.includes("if: needs.changes.outputs.tauri == 'true'"),
        `${name} must be path-filtered by changes.tauri`,
      );
    }

    assert.ok(
      build.includes('cargo test --manifest-path src-tauri/Cargo.toml'),
      'tauri-build-windows must run cargo test',
    );
    assert.ok(
      build.includes('node scripts/tauri/prepare-desktop.cjs --target windows-x64'),
      'tauri-build-windows must stage the Windows x64 payload',
    );
    assert.match(
      build,
      /pnpm tauri build[\s\S]*?--bundles nsis/,
      'tauri-build-windows must build the NSIS bundle',
    );
    assert.ok(
      build.includes('node scripts/tauri/verify-bundle.cjs --platform windows'),
      'tauri-build-windows must gate the installer with verify-bundle --platform windows',
    );
    assert.ok(
      build.includes('name: tauri-windows-bundles'),
      'tauri-build-windows must upload the tauri-windows-bundles artifact',
    );
    assert.ok(
      /if-no-files-found:\s*error/.test(build),
      'tauri-build-windows artifact upload must fail when the installer is missing',
    );
    assert.match(
      build,
      /Assert the installer carries the package version[\s\S]*?package\.json/,
      'tauri-build-windows must assert the installer carries the package version',
    );
    assert.match(
      build,
      /sha256sum[\s\S]*SHA256SUMS/,
      'tauri-build-windows must stage SHA256SUMS next to the installer',
    );

    assert.match(
      smoke,
      /needs:.*tauri-build-windows/,
      'tauri-smoke-windows must depend on tauri-build-windows',
    );
    assert.ok(
      smoke.includes('actions/download-artifact@'),
      'tauri-smoke-windows must download the built artifact on a fresh runner',
    );
    assert.ok(
      smoke.includes('name: tauri-windows-bundles') && /path: dist/.test(smoke),
      'tauri-smoke-windows must download tauri-windows-bundles into dist',
    );
    assert.ok(
      smoke.includes('node scripts/tauri/smoke-desktop-windows.cjs --bundle-dir dist'),
      'tauri-smoke-windows must run the Windows smoke harness',
    );

    for (const forbidden of [
      'WINDOWS_CERTIFICATE_THUMBPRINT',
      'WINDOWS_CERTIFICATE_PASSWORD',
      'WINDOWS_SIGN_COMMAND',
    ]) {
      assert.ok(
        !ci.includes(forbidden),
        `ci.yml must not reference the signing variable ${forbidden}`,
      );
    }
    assert.ok(
      !/secrets\.[A-Za-z0-9_]*WINDOWS/i.test(ci),
      'ci.yml must not reference any Windows signing secret expression',
    );

    const knip = fs.readFileSync(path.join(REPO_ROOT, 'knip.json'), 'utf8');
    assert.ok(
      knip.includes('"scripts/tauri/smoke-desktop-windows.cjs"'),
      'knip.json must list scripts/tauri/smoke-desktop-windows.cjs as a per-file entry',
    );
    console.log('PASS ci.yml defines the Windows build/smoke jobs, invariants and knip entry');
  }
} finally {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ntauri-windows-build self-test: OK');
