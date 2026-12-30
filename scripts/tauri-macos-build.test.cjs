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
const { spawnSync } = require('node:child_process');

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

function plistKeys(xml) {
  return [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]);
}

/** Build a signing-secret env name at runtime so this file never names one literally. */
function appleSecret(...parts) {
  return ['APPLE', ...parts].join('_');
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
    const lancedbArtifact = armManifest.artifacts.find(
      (entry) => entry.artifact === 'lancedb-darwin-arm64',
    );
    assert.strictEqual(
      lancedbArtifact.extractedTo,
      'collector/node_modules/@lancedb/lancedb-darwin-arm64/package.json',
      'lancedb is a collector dependency; its platform package stages under collector/node_modules',
    );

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
    const wasmBuildRs = fs.readFileSync(
      path.join(REPO_ROOT, 'packages', 'wasm-core-node', 'build.rs'),
      'utf8',
    );
    assert.ok(
      wasmBuildRs.includes('cargo:rustc-cdylib-link-arg=-Wl,-install_name,@rpath/rrf.node'),
      'wasm-core-node build.rs must pin the macOS dylib install name so LC_ID_DYLIB carries no runner path',
    );
    assert.ok(
      wasmBuildRs.includes('CARGO_CFG_TARGET_OS') && wasmBuildRs.includes('"macos"'),
      'the install_name link arg must be scoped to the macOS target',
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

  // ── Group 9: ci.yml macOS build matrix and fresh-runner smoke jobs ──────
  {
    const ci = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const build = jobBlock(ci, 'tauri-build-macos');
    const smoke = jobBlock(ci, 'tauri-smoke-macos');
    assert.ok(build, 'ci.yml must define the tauri-build-macos job');
    assert.ok(smoke, 'ci.yml must define the tauri-smoke-macos job');
    assert.ok(!ci.includes('macos-13'), 'ci.yml must never use the retired macos-13 runner');

    for (const [name, block] of [
      ['tauri-build-macos', build],
      ['tauri-smoke-macos', smoke],
    ]) {
      assertFiniteJobTimeout(block, name);
      assert.match(
        block,
        /^ {4}runs-on: \$\{\{ matrix\.runner \}\}$/m,
        `${name} must run on the arch matrix runner`,
      );
      assert.ok(
        block.includes("if: needs.changes.outputs.tauri_macos == 'true'"),
        `${name} must be path-filtered by changes.tauri_macos`,
      );
      assert.match(block, /arch: arm64\n\s+runner: macos-latest/, `${name} must map arm64 to macos-latest`);
      assert.ok(
        !/arch: x64/.test(block),
        `${name} must not build macos-x64 (parked: CI is macOS arm64 only)`,
      );
    }

    assert.match(
      build,
      /needs:.*lint-and-typecheck.*changes/,
      'tauri-build-macos must need lint-and-typecheck and changes',
    );
    assert.ok(
      build.includes("MACOSX_DEPLOYMENT_TARGET: '14.0'"),
      'tauri-build-macos must set MACOSX_DEPLOYMENT_TARGET 14.0',
    );
    assert.ok(
      build.includes('--remap-path-prefix=/Users/runner=/build'),
      'tauri-build-macos must remap /Users/runner build paths',
    );
    assert.ok(
      build.includes('node scripts/tauri/prepare-desktop.cjs --target macos-${{ matrix.arch }}'),
      'tauri-build-macos must stage the macOS payload per arch',
    );
    assert.ok(
      build.indexOf('prepare-desktop.cjs --target macos-${{ matrix.arch }}') <
        build.indexOf('cargo test --manifest-path src-tauri/Cargo.toml'),
      'tauri-build-macos must stage the payload before cargo test',
    );
    assert.ok(
      build.includes('cargo test --manifest-path src-tauri/Cargo.toml'),
      'tauri-build-macos must run cargo test natively',
    );
    const dmgScript = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts', 'tauri', 'build-macos-dmg.sh'),
      'utf8',
    );
    assert.ok(
      build.includes('bash scripts/tauri/build-macos-dmg.sh'),
      'tauri-build-macos must build dmg and app through build-macos-dmg.sh',
    );
    assert.match(
      dmgScript,
      /pnpm tauri build[\s\S]*?--bundles dmg,app/,
      'build-macos-dmg.sh must run pnpm tauri build --bundles dmg,app',
    );
    assert.match(
      dmgScript,
      /hdiutil: detach: timeout\|drive not detached/,
      'build-macos-dmg.sh must retry only the transient hdiutil detach timeout',
    );
    assert.ok(
      dmgScript.includes('PIPESTATUS') && dmgScript.includes('grep -qE'),
      'build-macos-dmg.sh must keep the pnpm exit status and guard the retry',
    );
    assert.ok(
      build.includes('node scripts/tauri/verify-bundle.cjs --platform macos --arch ${{ matrix.arch }}'),
      'tauri-build-macos must gate the bundle with verify-bundle --platform macos --arch',
    );
    assert.ok(
      build.includes('src-tauri/target/release/bundle/dmg/UNSIGNED.txt'),
      'tauri-build-macos must write UNSIGNED.txt beside the dmg before verify-bundle',
    );
    assert.match(
      build,
      /Assert the app and dmg carry the package version[\s\S]*?package\.json/,
      'tauri-build-macos must assert the app/dmg carries the package version',
    );
    assert.ok(
      build.includes('name: tauri-macos-bundles-${{ matrix.arch }}'),
      'tauri-build-macos must upload tauri-macos-bundles-<arch>',
    );
    assert.ok(
      /if-no-files-found:\s*error/.test(build),
      'tauri-build-macos artifact upload must fail when the dmg is missing',
    );
    assert.match(
      build,
      /sha256sum[\s\S]*SHA256SUMS/,
      'tauri-build-macos must stage SHA256SUMS next to the dmg',
    );

    assert.match(
      smoke,
      /needs:.*tauri-build-macos/,
      'tauri-smoke-macos must depend on tauri-build-macos',
    );
    assert.ok(
      smoke.includes('actions/download-artifact@'),
      'tauri-smoke-macos must download the artifact on a fresh runner',
    );
    assert.ok(
      smoke.includes('name: tauri-macos-bundles-${{ matrix.arch }}') && /path: dist/.test(smoke),
      'tauri-smoke-macos must download tauri-macos-bundles-<arch> into dist',
    );
    assert.ok(
      smoke.includes(
        'node scripts/tauri/smoke-desktop-macos.cjs --bundle-dir dist --arch ${{ matrix.arch }}',
      ),
      'tauri-smoke-macos must run the macOS smoke harness against the downloaded arch',
    );

    assert.ok(!ci.includes('APPLE_'), 'ci.yml must not reference any APPLE_ signing variable');
    assert.ok(
      !/secrets\.[A-Za-z0-9_]*APPLE/i.test(ci),
      'ci.yml must not reference any Apple signing secret expression',
    );
    console.log(
      'PASS ci.yml defines the macOS build matrix and fresh-runner smoke jobs with no Apple secrets',
    );
  }

  // ── Group 10: release.yml macOS protected signing job ───────────────────
  {
    const release = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
      'utf8',
    );
    const ci = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const dmgScript = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts', 'tauri', 'build-macos-dmg.sh'),
      'utf8',
    );
    const mac = jobBlock(release, 'tauri-bundles-macos');
    assert.ok(mac, 'release.yml must define the tauri-bundles-macos job');
    assertFiniteJobTimeout(mac, 'tauri-bundles-macos');
    assert.match(
      mac,
      /^ {4}environment: macos-signing$/m,
      'tauri-bundles-macos must use the protected macos-signing environment',
    );
    assert.match(
      mac,
      /^ {4}permissions:\n {6}contents: read$/m,
      'tauri-bundles-macos must declare read-only contents permission',
    );
    assert.match(
      mac,
      /^ {4}needs:.*github-release.*audit-prod/m,
      'tauri-bundles-macos must need github-release and audit-prod',
    );
    assert.match(
      mac,
      /^ {4}runs-on: \$\{\{ matrix\.runner \}\}$/m,
      'tauri-bundles-macos must run on the arch matrix runner',
    );
    assert.match(mac, /arch: arm64\n\s+runner: macos-latest/);
    assert.ok(
      !/arch: x64/.test(mac),
      'tauri-bundles-macos must not build macos-x64 (parked: release is macOS arm64 only)',
    );
    assert.ok(mac.includes("MACOSX_DEPLOYMENT_TARGET: '14.0'"));
    assert.ok(mac.includes('--remap-path-prefix=/Users/runner=/build'));
    assert.ok(
      mac.includes('node scripts/tauri/prepare-desktop.cjs --target macos-${{ matrix.arch }}'),
      'tauri-bundles-macos must stage the macOS payload per arch',
    );
    assert.ok(
      mac.includes('bash scripts/tauri/build-macos-dmg.sh'),
      'tauri-bundles-macos must build dmg and app through build-macos-dmg.sh',
    );
    assert.match(
      dmgScript,
      /pnpm tauri build[\s\S]*?--bundles dmg,app/,
      'build-macos-dmg.sh must run pnpm tauri build --bundles dmg,app',
    );

    const secretNames = [
      appleSecret('CERTIFICATE'),
      appleSecret('CERTIFICATE', 'PASSWORD'),
      appleSecret('SIGNING', 'IDENTITY'),
      appleSecret('API', 'KEY'),
      appleSecret('API', 'ISSUER'),
      appleSecret('API', 'KEY', 'PATH'),
      appleSecret('ID'),
      appleSecret('PASSWORD'),
      appleSecret('TEAM', 'ID'),
    ];
    const jobHeader = mac.slice(0, mac.indexOf('    steps:'));
    assert.ok(
      !jobHeader.includes('secrets.'),
      'Apple secrets must be mapped only in the build step, never at job level',
    );
    for (const name of secretNames) {
      const expr = `secrets.${name}`;
      assert.ok(
        mac.includes(expr),
        `release.yml must map ${expr} inside tauri-bundles-macos`,
      );
      const total = release.split(expr).length - 1;
      const inside = mac.split(expr).length - 1;
      assert.strictEqual(
        total,
        inside,
        `${expr} must appear ONLY inside the tauri-bundles-macos job`,
      );
      assert.ok(!ci.includes(name), `ci.yml must not reference ${name}`);
    }
    const credentialNames = [
      appleSecret('API', 'KEY'),
      appleSecret('API', 'ISSUER'),
      appleSecret('API', 'KEY', 'PATH'),
      appleSecret('ID'),
      appleSecret('PASSWORD'),
      appleSecret('TEAM', 'ID'),
    ];
    for (const name of credentialNames) {
      assert.ok(mac.includes(name), `the signing condition must consider ${name}`);
    }
    assert.match(mac, /signing=signed/, 'conditional signing state must record signed');
    assert.match(mac, /signing=unsigned/, 'conditional signing state must record unsigned');
    const unsetPattern = new RegExp(
      `for var in ${appleSecret('CERTIFICATE')} ${appleSecret('CERTIFICATE', 'PASSWORD')} ${appleSecret('SIGNING', 'IDENTITY')}[\\s\\S]*?unset "\\$var"`,
    );
    assert.match(
      mac,
      unsetPattern,
      'tauri-bundles-macos must unset empty APPLE_* vars so tauri-cli never attempts a PKCS#12 import on the unsigned path',
    );

    const signIdx = mac.indexOf('node scripts/tauri/sign-macos-resources.cjs');
    const buildIdx = mac.indexOf('scripts/tauri/build-macos-dmg.sh');
    assert.ok(signIdx !== -1, 'tauri-bundles-macos must invoke sign-macos-resources.cjs');
    assert.ok(signIdx < buildIdx, 'sign-macos-resources.cjs must run BEFORE build-macos-dmg.sh');
    assert.match(
      mac,
      /sign-macos-resources\.cjs[\s\S]*?--entitlements src-tauri\/Entitlements\.plist[\s\S]*?--runtime src-tauri\/runtime/,
      'the signer must run with the entitlements plist and runtime dir',
    );

    assert.match(
      mac,
      /if \[ "\$SIGNING" != "signed" \][\s\S]*?src-tauri\/target\/release\/bundle\/dmg\/UNSIGNED\.txt[\s\S]*?node scripts\/tauri\/verify-bundle\.cjs --platform macos --arch \$\{\{ matrix\.arch \}\}/,
      'unsigned builds must write UNSIGNED.txt into bundle/dmg before verify-bundle',
    );
    assert.ok(
      mac.includes('dist/UNSIGNED-macos-${{ matrix.arch }}.txt'),
      'unsigned macOS builds must stage UNSIGNED-macos-<arch>.txt',
    );
    assert.ok(
      mac.includes('node scripts/tauri/verify-bundle.cjs --platform macos --arch ${{ matrix.arch }}'),
      'tauri-bundles-macos must gate the bundle with verify-bundle --platform macos --arch',
    );
    assert.match(
      mac,
      /Assert the app and dmg carry the release version[\s\S]*?needs\.github-release\.outputs\.version/,
      'tauri-bundles-macos must assert the release version from needs.github-release',
    );
    assert.ok(
      mac.includes('name: tauri-macos-bundles-${{ matrix.arch }}'),
      'tauri-bundles-macos must upload tauri-macos-bundles-<arch>',
    );
    assert.ok(
      /if-no-files-found:\s*error/.test(mac),
      'tauri-bundles-macos artifact upload must fail when the dmg is missing',
    );
    console.log(
      'PASS release.yml adds the protected macOS signing job, inside-out signer and unsigned labelling',
    );
  }

  // ── Group 11: publish carries both macOS artifacts, labels and dmg checksums
  {
    const release = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
      'utf8',
    );
    const publish = jobBlock(release, 'tauri-bundles-publish');
    assert.ok(publish, 'release.yml must define the tauri-bundles-publish job');
    assertFiniteJobTimeout(publish, 'tauri-bundles-publish');
    assert.match(
      publish,
      /needs:.*tauri-bundles-macos/m,
      'tauri-bundles-publish must need tauri-bundles-macos',
    );
    assert.match(
      publish,
      /needs:.*tauri-bundles-windows/m,
      'tauri-bundles-publish must keep needing tauri-bundles-windows',
    );
    assert.ok(
      publish.includes('name: tauri-macos-bundles-arm64') && /path: dist-macos-arm64/.test(publish),
      'tauri-bundles-publish must download the arm64 macOS artifact into dist-macos-arm64',
    );
    assert.ok(
      !publish.includes('tauri-macos-bundles-x64') && !publish.includes('dist-macos-x64'),
      'tauri-bundles-publish must not expect the parked x64 macOS artifact',
    );
    assert.ok(
      publish.includes('cat dist-windows/UNSIGNED.txt'),
      'tauri-bundles-publish must carry the Windows UNSIGNED label',
    );
    assert.ok(
      publish.includes("'# Windows'") && /printf '# macOS %s\\n'/.test(publish),
      'tauri-bundles-publish must merge unsigned labels under platform headings',
    );
    assert.ok(
      !publish.includes('cp dist-windows/UNSIGNED.txt dist/'),
      'the Windows UNSIGNED.txt must not be copied over dist/UNSIGNED.txt',
    );
    assert.ok(
      publish.indexOf('# Windows') < publish.indexOf('# macOS'),
      'the merged UNSIGNED.txt must be deterministic (Windows then macOS sections)',
    );
    assert.ok(
      publish.includes('cat "dist-macos-${arch}/UNSIGNED-macos-${arch}.txt"'),
      'tauri-bundles-publish must read each macOS arch label',
    );
    assert.match(
      publish,
      /sha256sum \*\.deb \*\.AppImage \*\.exe \*\.dmg > SHA256SUMS/,
      'tauri-bundles-publish checksums must include *.dmg',
    );
    assert.match(
      publish,
      /gh release upload[^\n]*dist\/\*\.dmg[^\n]*SHA256SUMS/,
      'tauri-bundles-publish must upload dist/*.dmg with SHA256SUMS',
    );
    assert.ok(
      publish.split('dist/*.dmg').length - 1 >= 2,
      'both signed and unsigned upload branches must include dist/*.dmg',
    );
    console.log(
      'PASS tauri-bundles-publish downloads the arm64 macOS artifact, merges labels and publishes dmgs',
    );
  }

  // ── Group 12: knip entries and signer export/order/fail-closed contracts ─
  {
    const knip = fs.readFileSync(path.join(REPO_ROOT, 'knip.json'), 'utf8');
    assert.ok(
      knip.includes('"scripts/tauri/smoke-desktop-macos.cjs"'),
      'knip.json must list scripts/tauri/smoke-desktop-macos.cjs as a per-file entry',
    );
    assert.ok(
      knip.includes('"scripts/tauri/sign-macos-resources.cjs"'),
      'knip.json must list scripts/tauri/sign-macos-resources.cjs as a per-file entry',
    );

    const signer = require('./tauri/sign-macos-resources.cjs');
    for (const name of ['parseArgs', 'collectMachO', 'signPlan', 'runSigning', 'main']) {
      assert.strictEqual(
        typeof signer[name],
        'function',
        `sign-macos-resources.cjs must export ${name}`,
      );
    }

    const plan = signer.signPlan([
      { file: '/r/pg/bin/postgres', kind: 'executable' },
      { file: '/r/server/native/rrf.node', kind: 'library' },
      { file: '/r/pg/bin/initdb', kind: 'executable' },
      { file: '/r/pg/lib/libpq.5.dylib', kind: 'library' },
    ]);
    assert.deepStrictEqual(
      plan.map((entry) => entry.file),
      [
        '/r/pg/lib/libpq.5.dylib',
        '/r/server/native/rrf.node',
        '/r/pg/bin/initdb',
        '/r/pg/bin/postgres',
      ],
      'signPlan must order libraries first then executables, each sorted by path',
    );

    const calls = [];
    const runner = (command, args) => {
      calls.push({ command, args });
      return { status: 0, stdout: '', stderr: '' };
    };
    assert.strictEqual(
      signer.runSigning(plan, {
        identity: 'Developer ID Application: Test (TEAMID)',
        entitlements: 'src-tauri/Entitlements.plist',
        run: runner,
      }),
      0,
      'runSigning must return 0 on success',
    );
    assert.strictEqual(calls.length, 4, 'expected four codesign invocations');
    for (const call of calls) {
      assert.strictEqual(call.command, 'codesign');
      assert.ok(call.args.includes('--force'), 'codesign must pass --force');
      assert.ok(
        call.args.includes('--options') && call.args.includes('runtime'),
        'codesign must pass hardened runtime',
      );
      assert.ok(call.args.includes('--timestamp'), 'codesign must pass --timestamp');
      assert.ok(
        call.args.includes('--sign') &&
          call.args.includes('Developer ID Application: Test (TEAMID)'),
        'codesign must pass the signing identity',
      );
    }
    for (const call of calls.slice(0, 2)) {
      assert.ok(
        !call.args.includes('--entitlements'),
        'library kind must be signed without entitlements',
      );
    }
    for (const call of calls.slice(2)) {
      assert.ok(
        call.args.includes('--entitlements') &&
          call.args.includes('src-tauri/Entitlements.plist'),
        'executable kind must be signed with entitlements',
      );
    }
    assert.throws(
      () =>
        signer.runSigning(plan, {
          identity: 'Developer ID Application: Test (TEAMID)',
          entitlements: 'src-tauri/Entitlements.plist',
          run: () => ({ status: 1, stdout: '', stderr: 'unsigned' }),
        }),
      /codesign exited 1 for \/r\/pg\/lib\/libpq\.5\.dylib/,
      'a non-zero codesign run must fail closed naming the file',
    );
    assert.throws(
      () =>
        signer.runSigning(plan, {
          identity: 'Developer ID Application: Test (TEAMID)',
          entitlements: 'src-tauri/Entitlements.plist',
          run: () => ({ error: new Error('codesign not found') }),
        }),
      /codesign failed for \/r\/pg\/lib\/libpq\.5\.dylib/,
      'a codesign spawn error must fail closed naming the file',
    );

    const selfTestResult = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'tauri', 'sign-macos-resources.cjs'), '--self-test'],
      { encoding: 'utf8', timeout: 60_000 },
    );
    assert.strictEqual(
      selfTestResult.status,
      0,
      `sign-macos-resources --self-test exited ${selfTestResult.status}: ${selfTestResult.stderr}`,
    );
    assert.ok(
      String(selfTestResult.stdout).includes('sign-macos-resources self-test: OK'),
      'sign-macos-resources --self-test did not print its OK line',
    );
    assert.ok(
      !/FAIL|AssertionError/.test(`${selfTestResult.stdout}${selfTestResult.stderr}`),
      'sign-macos-resources --self-test reported a failure',
    );
    console.log(
      'PASS knip lists the macOS scripts and the signer signs libraries first with fail-closed errors',
    );
  }

  // ── Group 13: desktop documentation matrix and dated PENDING evidence ──
  {
    const desktop = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TAURI_DESKTOP.md'), 'utf8');
    const spike = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TAURI_SPIKE.md'), 'utf8');
    const readme = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
    const architecture = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ARCHITECTURE.md'), 'utf8');
    const index = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'INDEX.md'), 'utf8');

    assert.ok(
      !desktop.includes('remains in Phase 285'),
      'TAURI_DESKTOP.md must not carry the stale "remains in Phase 285" claim',
    );
    assert.ok(
      !desktop.includes('macOS belongs to Phase 285'),
      'TAURI_DESKTOP.md must not carry the stale "macOS belongs to Phase 285" claim',
    );
    assert.ok(
      !spike.includes('macOS belongs to Phase 285'),
      'TAURI_SPIKE.md must not carry the stale "macOS belongs to Phase 285" claim',
    );
    for (const term of [
      'macOS 14',
      '.dmg',
      '~/Library/Application Support/simmetric-chat',
      'Gatekeeper',
      'x64',
      'Keychain',
      '/usr/bin/open',
      'no auto-updater',
      '__TAURI_INTERNALS__',
      'iframe',
    ]) {
      assert.ok(desktop.includes(term), `TAURI_DESKTOP.md must document ${term}`);
    }

    assert.ok(
      spike.includes('## macOS arm64 / x64 (Node 26.13.1 / PostgreSQL 19.0-3 / pgvector 0.8.7)'),
      'TAURI_SPIKE.md must carry the macOS evidence section heading',
    );
    assert.ok(spike.includes('Dated: 2026-12-26'), 'TAURI_SPIKE.md must date the macOS section');
    for (const hash of [
      'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
      '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
      '502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b',
      'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
    ]) {
      assert.ok(spike.includes(hash), `TAURI_SPIKE.md must pin sha256 ${hash}`);
    }
    assert.ok(
      spike.includes('GUI_VERIFICATION=manual-uat'),
      'TAURI_SPIKE.md must record GUI_VERIFICATION=manual-uat',
    );
    assert.ok(
      spike.includes('macOS verdict: PENDING'),
      'TAURI_SPIKE.md must keep the macOS verdict PENDING without a measured run',
    );
    assert.strictEqual(
      (spike.match(/^Decision: GO$/gm) || []).length,
      1,
      'TAURI_SPIKE.md must keep exactly one Decision: GO line',
    );

    for (const [name, text] of [
      ['README.md', readme],
      ['docs/ARCHITECTURE.md', architecture],
      ['docs/INDEX.md', index],
    ]) {
      assert.ok(text.includes('Windows'), `${name} must mention Windows desktop support`);
      assert.ok(text.includes('macOS'), `${name} must mention macOS desktop support`);
    }

    for (const [name, text] of [
      ['docs/TAURI_DESKTOP.md', desktop],
      ['docs/TAURI_SPIKE.md', spike],
    ]) {
      const fenced = [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]);
      for (const block of fenced) {
        assert.ok(
          !/\brm\s+-rf\b/.test(block),
          `${name} must not contain a fenced destructive rm -rf command`,
        );
      }
    }
    console.log(
      'PASS desktop documentation carries the three-platform matrix, dated PENDING macOS evidence and no destructive commands',
    );
  }

  // ── Group 14: macOS redistributed-binary notices and English changelog ──
  {
    const generator = fs.readFileSync(
      path.join(REPO_ROOT, 'scripts', 'generate-notices.cjs'),
      'utf8',
    );
    const notices = fs.readFileSync(path.join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    const audit = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'LICENSE_AUDIT.md'), 'utf8');
    const changelog = fs.readFileSync(path.join(REPO_ROOT, 'CHANGELOG.md'), 'utf8');

    for (const term of [
      'postgresql-19.0-3-osx-binaries',
      'EDB macOS binaries',
      'Node.js (official darwin-arm64 tarball)',
      'Node.js (official darwin-x64 tarball)',
      'pgvector (built from v0.8.7 source for macOS)',
      '@img/sharp-darwin-arm64',
      '@img/sharp-darwin-x64',
      '@img/sharp-libvips-darwin-arm64',
      '@img/sharp-libvips-darwin-x64',
      '@lancedb/lancedb-darwin-arm64',
      'onnxruntime-node',
      'arm64 only',
      'server_license.txt',
      'commandlinetools_3rd_party_licenses.txt',
    ]) {
      assert.ok(generator.includes(term), `generate-notices.cjs must list ${term}`);
    }

    for (const term of [
      'postgresql-19.0-3-osx-binaries.zip',
      '@img/sharp-darwin-arm64',
      '@img/sharp-darwin-x64',
      '@img/sharp-libvips-darwin-arm64',
      '@img/sharp-libvips-darwin-x64',
      '@lancedb/lancedb-darwin-arm64',
      'macOS x64 does not ship onnxruntime or lancedb',
    ]) {
      assert.ok(notices.includes(term), `THIRD_PARTY_NOTICES.md must carry ${term}`);
    }

    const auditFlat = audit.replace(/\s+/g, ' ');
    assert.ok(
      auditFlat.includes('macOS dmg/apps'),
      'docs/LICENSE_AUDIT.md must mention the macOS dmg/apps bundles',
    );
    assert.ok(
      auditFlat.includes('macOS x64 does not ship onnxruntime or lancedb'),
      'docs/LICENSE_AUDIT.md must state the macOS arm64-only components',
    );

    const unreleasedStart = changelog.indexOf('## [Unreleased]');
    assert.ok(unreleasedStart !== -1, 'CHANGELOG.md must carry [Unreleased]');
    const firstRelease = changelog.indexOf('\n## [', unreleasedStart + 1);
    assert.ok(firstRelease !== -1, 'CHANGELOG.md must carry a released section');
    // The entry lives under [Unreleased] while the milestone is open, or in
    // the newest released section once `pnpm version:bump` renamed it.
    const secondRelease = changelog.indexOf('\n## [', firstRelease + 1);
    const entryText = changelog.slice(unreleasedStart, secondRelease === -1 ? undefined : secondRelease);
    const bullets = entryText.split('\n').filter((line) => line.startsWith('- '));
    assert.ok(
      bullets.some(
        (line) => line.includes('macOS') && line.includes('DESK-03') && line.includes('DESK-04'),
      ),
      'CHANGELOG.md [Unreleased]/newest release must carry the macOS DESK-03/DESK-04 bullet',
    );
    assert.ok(
      bullets.some((line) => line.includes('D-13') && line.includes('D-14')),
      'CHANGELOG.md [Unreleased]/newest release must carry the folded D-13/D-14 bullet',
    );
    console.log(
      'PASS macOS redistributed-binary notices, license audit and English changelog entries are present',
    );
  }

  // ── Group 15: Linux and Windows desktop contracts are unchanged (D-12) ──
  {
    const linux = tool.TARGETS['linux-x64'];
    assert.ok(linux, 'TARGETS must keep linux-x64');
    assert.strictEqual(linux.targetTriple, 'x86_64-unknown-linux-gnu');
    assert.strictEqual(linux.nodeBinaryName, 'simmetric-node-x86_64-unknown-linux-gnu');
    assert.strictEqual(tool.PINS.length, 4, 'Linux PINS must keep the four PG artifacts');
    assert.deepStrictEqual(linux.pgLayout, {
      root: 'runtime/pg',
      bin: 'usr/lib/postgresql/19/bin',
      share: 'usr/share/postgresql/19',
      lib: 'usr/lib/x86_64-linux-gnu',
    });
    assert.deepStrictEqual(linux.pruneOnnx, ['darwin', 'win32', path.join('linux', 'arm64')]);
    assert.deepStrictEqual(tool.PRUNE_ONNX_PLATFORMS, [
      'darwin',
      'win32',
      path.join('linux', 'arm64'),
    ]);

    const windows = tool.TARGETS['windows-x64'];
    assert.ok(windows, 'TARGETS must keep windows-x64');
    assert.strictEqual(windows.targetTriple, 'x86_64-pc-windows-msvc');
    assert.deepStrictEqual(windows.pruneOnnx, ['darwin', 'linux']);

    const windowsOverlay = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'tauri.windows.conf.json'), 'utf8'),
    );
    assert.deepStrictEqual(windowsOverlay.bundle.targets, ['nsis']);
    assert.strictEqual(
      windowsOverlay.bundle.windows.webviewInstallMode.type,
      'offlineInstaller',
      'Windows overlay must keep the offline WebView2 installer',
    );
    assert.strictEqual(
      windowsOverlay.bundle.windows.nsis.installMode,
      'currentUser',
      'Windows NSIS installer must keep the currentUser install mode',
    );

    const base = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, 'src-tauri', 'tauri.conf.json'), 'utf8'),
    );
    assert.deepStrictEqual(base.bundle.targets, ['deb', 'appimage']);
    assert.strictEqual(base.bundle.createUpdaterArtifacts, false);
    assert.ok(base.bundle.externalBin.includes('binaries/simmetric-node'));

    const ci = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
    const build = jobBlock(ci, 'tauri-build-windows');
    const smoke = jobBlock(ci, 'tauri-smoke-windows');
    assert.ok(build, 'ci.yml must keep the tauri-build-windows job');
    assert.ok(smoke, 'ci.yml must keep the tauri-smoke-windows job');
    assertFiniteJobTimeout(build, 'tauri-build-windows');
    assertFiniteJobTimeout(smoke, 'tauri-smoke-windows');
    for (const [name, block] of [
      ['tauri-build-windows', build],
      ['tauri-smoke-windows', smoke],
    ]) {
      assert.match(
        block,
        /^ {4}runs-on: windows-latest$/m,
        `${name} must keep its windows-latest runner`,
      );
      assert.ok(
        !/^ {4}runs-on:[^\n]*macos/m.test(block),
        `${name} must not carry a macOS runner label`,
      );
    }
    for (const command of [
      'node scripts/tauri/prepare-desktop.cjs --target windows-x64',
      'cargo test --manifest-path src-tauri/Cargo.toml',
      "pnpm tauri build --config '{\"build\":{\"beforeBuildCommand\":\"true\"}}' --bundles nsis",
      'node scripts/tauri/verify-bundle.cjs --platform windows',
      'name: tauri-windows-bundles',
      'dist/SHA256SUMS',
    ]) {
      assert.ok(
        build.includes(command),
        `tauri-build-windows must keep its existing command: ${command}`,
      );
    }
    assert.ok(
      smoke.includes('node scripts/tauri/smoke-desktop-windows.cjs --bundle-dir dist'),
      'tauri-smoke-windows must keep the clean-machine smoke command',
    );

    const release = fs.readFileSync(
      path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'),
      'utf8',
    );
    const win = jobBlock(release, 'tauri-bundles-windows');
    assert.ok(win, 'release.yml must keep the tauri-bundles-windows job');
    assertFiniteJobTimeout(win, 'tauri-bundles-windows');
    assert.match(
      win,
      /^ {4}environment: windows-signing$/m,
      'tauri-bundles-windows must keep the protected windows-signing environment',
    );
    assert.ok(
      win.includes('node scripts/tauri/prepare-desktop.cjs --target windows-x64'),
      'tauri-bundles-windows must keep staging the Windows x64 payload',
    );
    assert.match(
      win,
      /pnpm tauri build[\s\S]*?--bundles nsis/,
      'tauri-bundles-windows must keep building the NSIS installer',
    );
    assert.ok(
      win.includes('node scripts/tauri/verify-bundle.cjs --platform windows'),
      'tauri-bundles-windows must keep the Windows verify-bundle gate',
    );
    assert.ok(
      win.includes('name: tauri-windows-bundles'),
      'tauri-bundles-windows must keep uploading tauri-windows-bundles',
    );

    const publish = jobBlock(release, 'tauri-bundles-publish');
    assert.ok(publish, 'release.yml must keep the tauri-bundles-publish job');
    assert.match(
      publish,
      /needs:.*tauri-bundles-windows/m,
      'tauri-bundles-publish must keep needing tauri-bundles-windows',
    );
    assert.ok(
      publish.includes('name: tauri-windows-bundles') && /path: dist-windows/.test(publish),
      'tauri-bundles-publish must keep downloading the Windows artifact into dist-windows',
    );
    assert.ok(
      publish.includes('cp dist-windows/*.exe dist/'),
      'tauri-bundles-publish must keep staging the Windows installer',
    );
    assert.ok(
      publish.includes('sha256sum *.deb *.AppImage *.exe *.dmg > SHA256SUMS'),
      'tauri-bundles-publish must keep the combined SHA256SUMS including *.exe',
    );
    assert.match(
      publish,
      /gh release upload[^\n]*dist\/\*\.exe[^\n]*SHA256SUMS/,
      'tauri-bundles-publish must keep uploading the Windows installer with SHA256SUMS',
    );

    const verify = require('./tauri/verify-bundle.cjs');
    for (const name of [
      'requiredRuntimePaths',
      'inspectTree',
      'extractDeb',
      'extractAppImage',
      'rpathFailures',
      'requiredWindowsPaths',
      'validateWindowsManifest',
      'inspectWindowsPayload',
      'webView2EntryFailures',
      'checkWindowsLeaks',
      'extractNsisInstaller',
      'checkWindowsInstallerSize',
      'resolvePlatform',
      'inspectMacosPayload',
      'inspectMachO',
      'inspectMacosBundle',
      'resolveMacosArch',
    ]) {
      assert.strictEqual(
        typeof verify[name],
        'function',
        `verify-bundle.cjs must export ${name} alongside the macOS helpers`,
      );
    }
    console.log(
      'PASS Linux and Windows desktop contracts, CI jobs, release jobs and verify-bundle exports are unchanged',
    );
  }
} finally {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ntauri-macos-build self-test: OK');
