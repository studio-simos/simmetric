#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/tauri/verify-bundle.cjs (TAURI-04, T-265-16).
 *
 * The gate inspects produced artifacts; this test makes its rules executable
 * against tiny fixture trees (never the real bundle):
 *
 *   (a) a complete tree has no failures; the resource dir is discovered from
 *       `usr/lib/<productName>/pg` (productName has a space, A4);
 *   (b) a missing `vector.control` fails;
 *   (c) a `/home/<build-user>/` leak fails, while a vendor example path such
 *       as `/home/ops/.local/...` in a comment does not;
 *   (d) zero or two `schema-engine-*` files fail, naming the directory and the
 *       observed count;
 *   (e) RPATH/RUNPATH: only `$ORIGIN`-relative entries pass;
 *   (f) the AppImage is unpacked with `--appimage-extract`; `--run-check` is
 *       the only mode that launches it;
 *   (g) `main()` returns 0 for a complete `.deb` + AppImage fixture and 1 for
 *       one missing `vector.control`.
 *
 * The runner (scripts/run-script-selftests.cjs) auto-discovers scripts/*.test.cjs.
 */

const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tool = require('./tauri/verify-bundle.cjs');

const RESOURCE = path.join('usr', 'lib', 'Simmetric Chat');
const TEMP_ROOTS = [];

function tempRoot(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `tauri-verify-bundle-${name}-`));
  TEMP_ROOTS.push(root);
  return root;
}

function writeFile(file, content = '') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function copyExecutable(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.copyFileSync('/bin/true', file);
  } catch {
    fs.writeFileSync(file, '');
  }
  fs.chmodSync(file, 0o755);
}

/**
 * Build a minimal extracted-tree fixture. `vector: false` removes the pgvector
 * control file; `engineCount` controls the schema-engine count; `leak` writes a
 * build-path content file under server/dist.
 */
function makeTree(name, { vector = true, engineCount = 1, leak = null } = {}) {
  const root = tempRoot(name);
  const resource = path.join(root, RESOURCE);
  writeFile(path.join(root, 'usr', 'bin', 'simmetric-chat'));
  writeFile(path.join(root, 'usr', 'bin', 'simmetric-node'));
  for (const binary of tool.PG_BINARIES) {
    copyExecutable(path.join(resource, 'pg', 'usr', 'lib', 'postgresql', '19', 'bin', binary));
  }
  if (vector) {
    writeFile(path.join(resource, 'pg', 'usr', 'share', 'postgresql', '19', 'extension', 'vector.control'));
  }
  writeFile(path.join(resource, 'server', 'native', 'rrf.node'));
  writeFile(path.join(resource, 'server', 'assets', 'ocr', 'tessdata', 'ita.traineddata'));
  writeFile(path.join(resource, 'models', 'MANIFEST.json'), '{"models":[]}');
  writeFile(path.join(resource, 'server', 'node_modules', '.prisma', 'client', 'index.js'));
  writeFile(path.join(resource, 'server', 'node_modules', 'prisma', 'build', 'index.js'));
  writeFile(path.join(resource, 'server', 'node_modules', 'sharp', 'package.json'), '{"name":"sharp"}');
  for (let i = 0; i < engineCount; i += 1) {
    copyExecutable(
      path.join(resource, 'server', 'prisma-engine', `schema-engine-debian-openssl-3.0.x${i === 0 ? '' : `.${i}`}`),
    );
  }
  if (leak) writeFile(path.join(resource, 'server', 'dist', 'leak.js'), leak);
  return root;
}

function failures(tree, options = {}) {
  return tool.inspectTree(tree, { label: 'fixture', elf: false, ...options }).failures;
}

function contains(failuresList, needle) {
  assert.ok(
    failuresList.some((line) => line.includes(needle)),
    `expected a failure naming "${needle}", got:\n${failuresList.join('\n') || '(none)'}`,
  );
}

function makeDeb(bundleDir, treeRoot, name) {
  const work = tempRoot(`deb-work-${name}`);
  spawnSync('tar', ['-czf', path.join(work, 'data.tar.gz'), '-C', treeRoot, '.']);
  writeFile(path.join(work, 'control', 'control'), 'Package: simmetric-chat\nVersion: 0.1.0\n');
  spawnSync('tar', ['-czf', path.join(work, 'control.tar.gz'), '-C', path.join(work, 'control'), '.']);
  writeFile(path.join(work, 'debian-binary'), '2.0\n');
  fs.mkdirSync(path.join(bundleDir, 'deb'), { recursive: true });
  const deb = path.join(bundleDir, 'deb', `${name}.deb`);
  const ar = spawnSync('ar', ['rc', deb, 'debian-binary', 'control.tar.gz', 'data.tar.gz'], {
    cwd: work,
    encoding: 'utf8',
  });
  assert.strictEqual(ar.status, 0, `ar failed: ${ar.stderr || ar.stdout}`);
  return deb;
}

function makeAppImage(bundleDir, treeRoot, name) {
  fs.mkdirSync(path.join(bundleDir, 'appimage'), { recursive: true });
  const appImage = path.join(bundleDir, 'appimage', `${name}.AppImage`);
  const script = `#!/bin/sh
if [ "$1" = "--appimage-extract" ]; then
  mkdir -p squashfs-root
  cp -a "${treeRoot}/." squashfs-root/
  exit 0
fi
exit 7
`;
  fs.writeFileSync(appImage, script);
  fs.chmodSync(appImage, 0o755);
  return appImage;
}

function windowsManifest(overrides = {}) {
  return {
    os: 'windows',
    arch: 'x64',
    targetTriple: 'x86_64-pc-windows-msvc',
    artifacts: [
      {
        artifact: 'node',
        version: '26.13.1',
        sha256: 'e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7',
        extractedTo: 'binaries/simmetric-node-x86_64-pc-windows-msvc.exe',
      },
      {
        artifact: 'postgresql-19-windows',
        version: '19.0-4',
        sha256: 'f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80',
        extractedTo: 'runtime/pg',
      },
      {
        artifact: 'pgvector-0.8.7-source',
        version: '0.8.7',
        sha256: 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
        extractedTo: 'runtime/pg',
      },
    ],
    schemaEngine: 'schema-engine-windows.exe',
    ...overrides,
  };
}

/**
 * Build a complete extracted Windows payload fixture from
 * `requiredWindowsPaths('')` plus a valid MANIFEST.json. Supports removing a
 * named path, overriding the manifest (object or raw text) and adding extra
 * files for rejection fixtures.
 */
function makeWindowsTree(
  name,
  { remove = null, manifest = null, manifestRaw = null, extraFiles = {} } = {},
) {
  const root = tempRoot(name);
  for (const rel of tool.requiredWindowsPaths('')) {
    if (rel === 'MANIFEST.json') continue;
    if (rel === 'frontend') {
      fs.mkdirSync(path.join(root, rel), { recursive: true });
      continue;
    }
    writeFile(path.join(root, rel), rel.endsWith('.exe') ? '' : 'x');
  }
  writeFile(
    path.join(root, 'MANIFEST.json'),
    manifestRaw !== null ? manifestRaw : JSON.stringify(manifest || windowsManifest()),
  );
  for (const [rel, content] of Object.entries(extraFiles)) {
    writeFile(path.join(root, rel), content);
  }
  if (remove) {
    fs.rmSync(path.join(root, remove), { recursive: true, force: true });
  }
  return root;
}

try {
  // (a) complete fixture: no failures and a discovered spaced resource dir.
  {
    const root = makeTree('complete');
    const result = tool.inspectTree(root, { label: 'complete', elf: false });
    assert.deepStrictEqual(result.failures, []);
    assert.strictEqual(
      result.resourceDir,
      path.join(root, RESOURCE),
      'resource dir must be discovered, not assumed',
    );
    console.log('PASS (a) complete tree passes; the spaced resource dir is discovered');
  }

  // (b) missing pgvector control file.
  {
    const fails = failures(makeTree('no-vector', { vector: false }));
    contains(fails, 'vector.control');
    console.log('PASS (b) a missing vector.control fails');
  }

  // (c) build-path leak vs a vendor example path in a comment.
  {
    const leaked = failures(
      makeTree('leak', { leak: 'const repo = "/home/runner/work/simmetric-chat/repo";' }),
    );
    contains(leaked, '/home/runner/');

    const benign = failures(
      makeTree('benign', { leak: '// e.g. /home/ops/.local/share/simmetric-chat' }),
    );
    assert.deepStrictEqual(benign, [], `a vendor example path must not fail:\n${benign.join('\n')}`);
    console.log('PASS (c) a /home/<build-user>/ leak fails; /home/ops/... in a comment does not');
  }

  // (d) exactly one schema engine.
  {
    const zero = failures(makeTree('zero-engine', { engineCount: 0 }));
    contains(zero, 'prisma-engine');
    contains(zero, 'found 0');

    const two = failures(makeTree('two-engines', { engineCount: 2 }));
    contains(two, 'found 2');
    contains(two, 'schema-engine-debian-openssl-3.0.x');
    console.log('PASS (d) zero or two server/prisma-engine/schema-engine-* fail naming the count');
  }

  // (e) RPATH/RUNPATH parser.
  {
    assert.deepStrictEqual(tool.rpathEntries(' (RUNPATH) Library runpath: [$ORIGIN/../lib]'), [
      '$ORIGIN/../lib',
    ]);
    assert.deepStrictEqual(
      tool.rpathFailures(' (RPATH) Library rpath: [$ORIGIN/../lib:/home/builder/out/lib]', 'postgres'),
      ['[rpath] postgres: /home/builder/out/lib is an absolute build path'],
    );
    assert.deepStrictEqual(
      tool.rpathFailures(' (RUNPATH) Library runpath: [$ORIGIN/../lib]', 'postgres'),
      [],
    );
    console.log('PASS (e) only $ORIGIN-relative RPATH/RUNPATH entries pass');
  }

  // (f) extraction never launches the app; --run-check is opt-in.
  {
    const command = tool.appImageExtractCommand('/tmp/Simmetric Chat.AppImage');
    assert.strictEqual(command.command, '/tmp/Simmetric Chat.AppImage');
    assert.deepStrictEqual(command.args, ['--appimage-extract']);
    assert.strictEqual(tool.parseArgs([]).runCheck, false);
    assert.strictEqual(tool.parseArgs(['--run-check']).runCheck, true);
    console.log('PASS (f) AppImage unpack uses --appimage-extract; --run-check is off by default');
  }

  // (g) main() end-to-end on a fixture .deb + AppImage.
  {
    const completeBundle = tempRoot('bundle-complete');
    makeDeb(completeBundle, makeTree('deb-complete'), 'Simmetric Chat_0.1.0_amd64');
    makeAppImage(completeBundle, makeTree('appimage-complete'), 'Simmetric Chat_0.1.0_amd64');
    assert.strictEqual(
      tool.main(['--bundle-dir', completeBundle]),
      0,
      'a complete .deb + AppImage fixture must print BUNDLE_OK',
    );

    const brokenBundle = tempRoot('bundle-broken');
    makeDeb(brokenBundle, makeTree('deb-broken', { vector: false }), 'Simmetric Chat_0.1.0_amd64');
    makeAppImage(brokenBundle, makeTree('appimage-broken', { vector: false }), 'Simmetric Chat_0.1.0_amd64');
    assert.strictEqual(
      tool.main(['--bundle-dir', brokenBundle]),
      1,
      'a fixture missing vector.control must fail',
    );
    console.log('PASS (g) main() returns 0 for a complete artifact pair and 1 for a missing vector.control');
  }

  // (h) the generic byte scanner is still an exported, usable contract.
  {
    const root = tempRoot('bytes');
    writeFile(path.join(root, 'nested', 'file.txt'), 'prefix /home/runner/x suffix');
    assert.deepStrictEqual(tool.findBytes(root, '/home/runner/'), [path.join(root, 'nested', 'file.txt')]);
    console.log('PASS (h) findBytes locates a needle across files');
  }

  // (i) Windows fixture: complete payload passes inspectWindowsPayload.
  {
    const root = makeWindowsTree('win-complete');
    const result = tool.inspectWindowsPayload(root, { label: 'win-complete' });
    assert.deepStrictEqual(result.failures, []);
    assert.strictEqual(result.resourceDir, root);
    console.log('PASS (i) a complete Windows payload tree passes inspectWindowsPayload');
  }

  // (j) every missing required item fails naming the item.
  {
    for (const [name, item] of [
      ['win-no-node', 'simmetric-node.exe'],
      ['win-no-manifest', 'MANIFEST.json'],
      ['win-no-postgres', path.join('pg', 'bin', 'postgres.exe')],
      ['win-no-vector', path.join('pg', 'lib', 'vector.dll')],
      ['win-no-vcruntime', path.join('pg', 'bin', 'vcruntime140.dll')],
      ['win-no-msvcp', path.join('pg', 'bin', 'msvcp140.dll')],
      ['win-no-engine', path.join('server', 'prisma-engine', 'schema-engine-windows.exe')],
      ['win-no-nitro-entry', path.join('frontend', '.output', 'server', 'index.mjs')],
      ['win-no-collector-entry', path.join('collector', 'dist', 'index.js')],
      ['win-no-server-entry', path.join('server', 'dist', 'index.js')],
      ['win-no-seed', path.join('server', 'dist', 'prisma', 'seed.js')],
      [
        'win-no-model-config',
        path.join('models', 'Xenova', 'all-MiniLM-L6-v2', 'config.json'),
      ],
    ]) {
      const fails = tool.inspectWindowsPayload(makeWindowsTree(name, { remove: item }), {
        label: name,
      }).failures;
      contains(fails, path.basename(item));
    }
    console.log('PASS (j) a missing required Windows item fails naming the item');
  }

  // (k) a manifest with the wrong target triple fails.
  {
    const bad = makeWindowsTree('win-bad-manifest', {
      manifest: windowsManifest({ targetTriple: 'x86_64-unknown-linux-gnu' }),
    });
    const fails = tool.inspectWindowsPayload(bad, { label: 'win-bad-manifest' }).failures;
    contains(fails, 'targetTriple');
    console.log('PASS (k) a Windows manifest with the wrong targetTriple fails');
  }

  // (l) platform resolution and --platform parsing.
  {
    const dir = tempRoot('platform');
    assert.strictEqual(tool.resolvePlatform('windows', dir), 'windows');
    assert.strictEqual(tool.resolvePlatform('linux', dir), 'linux');
    assert.throws(() => tool.resolvePlatform('darwin', dir), /unknown platform/);
    assert.strictEqual(tool.parseArgs([]).platform, 'auto');
    assert.strictEqual(tool.parseArgs(['--platform', 'windows']).platform, 'windows');
    assert.throws(() => tool.parseArgs(['--platform', 'darwin']), /unknown platform/);
    console.log('PASS (l) resolvePlatform/--platform accept linux/windows/auto and reject unknown platforms');
  }

  // (m) a second schema-engine-windows.exe yields an ambiguity failure.
  {
    const root = makeWindowsTree('win-two-engines', {
      extraFiles: {
        [path.join('server', 'prisma-engine', 'nested', 'schema-engine-windows.exe')]: '',
      },
    });
    const fails = tool.inspectWindowsPayload(root, { label: 'win-two-engines' }).failures;
    contains(fails, 'found 2');
    contains(fails, 'schema-engine-windows.exe');
    console.log('PASS (m) a second schema-engine-windows.exe fails with an ambiguity failure');
  }

  // (n) manifest pin/schema failures and the production schemaEngine path.
  {
    const noNodeHash = windowsManifest();
    noNodeHash.artifacts = noNodeHash.artifacts.filter((entry) => entry.artifact !== 'node');
    const missingPin = tool.inspectWindowsPayload(
      makeWindowsTree('win-no-node-hash', { manifest: noNodeHash }),
      { label: 'win-no-node-hash' },
    ).failures;
    contains(missingPin, 'Node win-x64');

    const malformed = windowsManifest({
      artifacts: [{ artifact: 'node', version: '26.13.1', sha256: 'ABC', extractedTo: '' }],
    });
    const malformedFails = tool.inspectWindowsPayload(
      makeWindowsTree('win-malformed-manifest', { manifest: malformed }),
      { label: 'win-malformed-manifest' },
    ).failures;
    contains(malformedFails, 'sha256');
    contains(malformedFails, 'extractedTo');

    const wrongEngine = windowsManifest({ schemaEngine: 'schema-engine-debian-openssl-3.0.x' });
    assert.ok(
      tool.validateWindowsManifest(wrongEngine).some((line) => line.includes('schemaEngine')),
      'a non-Windows schemaEngine must fail validation',
    );

    const productionEngine = windowsManifest({
      schemaEngine: 'runtime/server/prisma-engine/schema-engine-windows.exe',
    });
    assert.deepStrictEqual(tool.validateWindowsManifest(productionEngine), []);
    console.log(
      'PASS (n) missing pins, malformed manifest entries and wrong schemaEngine fail; production path passes',
    );
  }

  // (o) Windows build-path markers fail case-insensitively; clean files pass.
  {
    const repoRoot = String.raw`C:\build\simmetric`;
    const root = makeWindowsTree('win-leaks', {
      extraFiles: {
        'server/dist/user-back.js': String.raw`const p = "C:\Users\runneradmin\repo";`,
        'server/dist/user-fwd.js': 'const p = "C:/Users/alice/app";',
        'server/dist/actions.js': String.raw`const p = "D:\a\simmetric\file";`,
        'server/dist/actions-fwd.js': 'const p = "D:/a/simmetric/file";',
        'server/dist/ca.js': 'const p = "C:/a/simmetric/file";',
        'server/dist/ca-back.js': String.raw`const p = "C:\a\simmetric\file";`,
        'server/dist/repo-back.js': String.raw`const p = "C:\build\simmetric\x";`,
        'server/dist/repo-fwd.js': 'const p = "C:/build/simmetric/x";',
        'server/dist/case-insensitive.js': String.raw`const p = "c:\users\bob\app";`,
        'server/dist/clean.js': 'const p = "runtime/pg/bin/postgres.exe";',
      },
    });
    const hits = tool.checkWindowsLeaks(root, repoRoot);
    const hitNames = hits.map((entry) => path.basename(entry.file));
    for (const name of [
      'user-back.js',
      'user-fwd.js',
      'actions.js',
      'actions-fwd.js',
      'ca.js',
      'ca-back.js',
      'repo-back.js',
      'repo-fwd.js',
      'case-insensitive.js',
    ]) {
      assert.ok(
        hitNames.includes(name),
        `expected checkWindowsLeaks to report ${name}; got ${hitNames.join(', ') || '(none)'}`,
      );
    }
    assert.ok(!hitNames.includes('clean.js'), 'clean.js must not be reported as a leak');
    assert.deepStrictEqual(tool.checkWindowsLeaks(makeWindowsTree('win-leaks-clean'), repoRoot), []);
    const payloadFails = tool.inspectWindowsPayload(root, { label: 'win-leaks', repoRoot }).failures;
    contains(payloadFails, '[build-path]');
    console.log('PASS (o) Windows build-path markers fail case-insensitively; clean files pass');
  }

  // (p) Linux-only artifacts inside the Windows tree fail.
  {
    const debRoot = makeWindowsTree('win-deb', {
      extraFiles: { 'simmetric-chat_0.1.0_amd64.deb': 'deb' },
    });
    const debFails = tool.inspectWindowsPayload(debRoot, { label: 'win-deb' }).failures;
    contains(debFails, '[linux-artifact]');
    contains(debFails, '.deb');

    const pgRoot = makeWindowsTree('win-usr-lib-pg', {
      extraFiles: { [path.join('pg', 'usr', 'lib', 'postgresql', '19', 'bin', 'postgres')]: '' },
    });
    const pgFails = tool.inspectWindowsPayload(pgRoot, { label: 'win-usr-lib-pg' }).failures;
    contains(pgFails, '[linux-artifact]');
    contains(pgFails, 'usr/lib/postgresql');
    console.log('PASS (p) Linux-only .deb and usr/lib/postgresql artifacts in a Windows tree fail');
  }

  // (q) NSIS listing parser, 7-Zip resolution and WebView2 offline entry requirement.
  {
    assert.strictEqual(
      tool.resolveSevenZip({ '7Z': 'D:\\tools\\7z.exe' }, 'linux'),
      'D:\\tools\\7z.exe',
    );
    assert.strictEqual(
      tool.resolveSevenZip({}, 'win32', (candidate) => candidate === 'C:\\Program Files\\7-Zip\\7z.exe'),
      'C:\\Program Files\\7-Zip\\7z.exe',
    );
    assert.strictEqual(tool.resolveSevenZip({}, 'win32', () => false), '7z');
    assert.strictEqual(tool.resolveSevenZip({}, 'linux'), '7z');

    const root = makeWindowsTree('win-webview');
    const webviewPath = String.raw`$TEMP\MicrosoftEdgeWebView2RuntimeInstaller.exe`;
    const sevenZip = tool.resolveSevenZip();
    const entries = tool.listNsisEntries('/tmp/fake-setup.exe', (command, args) => {
      assert.strictEqual(command, sevenZip);
      assert.deepStrictEqual(args.slice(0, 2), ['l', '-slt']);
      return { status: 0, stdout: `Path = simmetric-chat.exe\nPath = ${webviewPath}\n` };
    });
    assert.deepStrictEqual(entries, ['simmetric-chat.exe', webviewPath]);
    assert.deepStrictEqual(
      tool.inspectWindowsPayload(root, { label: 'win-webview', nsisEntries: entries }).failures,
      [],
    );

    let explicitCommand = null;
    tool.listNsisEntries(
      '/tmp/fake-setup.exe',
      (command) => {
        explicitCommand = command;
        return { status: 0, stdout: 'Path = simmetric-chat.exe\n' };
      },
      { sevenZip: 'C:\\Program Files\\7-Zip\\7z.exe' },
    );
    assert.strictEqual(explicitCommand, 'C:\\Program Files\\7-Zip\\7z.exe');

    const entriesWithout = tool.listNsisEntries('/tmp/fake-setup.exe', () => ({
      status: 0,
      stdout: 'Path = simmetric-chat.exe\n',
    }));
    const missing = tool.inspectWindowsPayload(root, {
      label: 'win-webview',
      nsisEntries: entriesWithout,
    }).failures;
    contains(missing, 'MicrosoftEdgeWebView2RuntimeInstaller.exe');
    contains(missing, 'offline');
    assert.throws(
      () => tool.listNsisEntries('/tmp/fake-setup.exe', () => ({ status: 2, stderr: 'bad archive' })),
      /failed to list/,
    );
    console.log('PASS (q) listNsisEntries resolves 7-Zip, parses 7z -slt and requires the WebView2 offline entry');
  }

  // (r) installer size budget passes under and fails over the threshold.
  {
    assert.strictEqual(tool.WINDOWS_INSTALLER_MAX_BYTES, 1610612736);
    const root = tempRoot('win-size');
    const installer = path.join(root, 'Simmetric Chat_0.1.0_x64-setup.exe');
    writeFile(installer, 'x'.repeat(100));
    assert.deepStrictEqual(tool.checkWindowsInstallerSize(installer, 1000), []);
    const over = tool.checkWindowsInstallerSize(installer, 50);
    contains(over, 'over the 50 byte budget');
    const missing = tool.checkWindowsInstallerSize(path.join(root, 'absent.exe'), 1000);
    contains(missing, 'cannot stat');
    console.log('PASS (r) checkWindowsInstallerSize passes under and fails over the budget');
  }

  // (s) --platform auto resolves by host; missing values are rejected.
  {
    assert.strictEqual(
      tool.resolvePlatform('auto'),
      process.platform === 'win32' ? 'windows' : 'linux',
    );
    assert.throws(() => tool.parseArgs(['--platform']), /--platform requires/);
    console.log('PASS (s) --platform auto resolves by host and missing --platform values are rejected');
  }

  // (t) NSIS extraction: 7z first, silent-install fallback, fail when neither yields the exe.
  {
    const sevenZip = tool.resolveSevenZip();
    const seven = tempRoot('win-nsis-7z');
    const resultSeven = tool.extractNsisInstaller('/tmp/fake-setup.exe', seven, (command) => {
      if (command === sevenZip) {
        writeFile(path.join(seven, 'simmetric-chat.exe'), '');
        return { status: 0 };
      }
      return { status: 0 };
    });
    assert.strictEqual(resultSeven, seven);

    const fallback = tempRoot('win-nsis-fallback');
    let silentCalls = 0;
    const resultFallback = tool.extractNsisInstaller(
      '/tmp/fake-setup.exe',
      fallback,
      (command, args) => {
        if (command === sevenZip) return { status: 1, stderr: 'not a 7z archive' };
        silentCalls += 1;
        const installDir = args
          .map((arg) => (arg.startsWith('/D=') ? arg.slice(3) : null))
          .find(Boolean);
        assert.ok(installDir, 'silent install must receive /D=<workDir>');
        writeFile(path.join(installDir, 'simmetric-chat.exe'), '');
        return { status: 0 };
      },
    );
    assert.strictEqual(resultFallback, fallback);
    assert.strictEqual(silentCalls, 1);

    const failed = tempRoot('win-nsis-failed');
    assert.throws(
      () =>
        tool.extractNsisInstaller('/tmp/fake-setup.exe', failed, () => ({
          status: 1,
          stderr: 'nope',
        })),
      /could not extract the NSIS installer .*simmetric-chat\.exe/,
    );
    console.log(
      'PASS (t) extractNsisInstaller tries 7z, falls back to /S /D= and fails when neither works',
    );
  }

  // (u) main() rejects zero or multiple Windows installers.
  {
    const zero = tempRoot('win-main-zero');
    fs.mkdirSync(path.join(zero, 'nsis'), { recursive: true });
    assert.strictEqual(tool.main(['--platform', 'windows', '--bundle-dir', zero]), 1);
    const two = tempRoot('win-main-two');
    writeFile(path.join(two, 'nsis', 'a-setup.exe'), '');
    writeFile(path.join(two, 'nsis', 'b-setup.exe'), '');
    assert.strictEqual(tool.main(['--platform', 'windows', '--bundle-dir', two]), 1);
    console.log('PASS (u) main() rejects zero or multiple Windows installers');
  }

  // (v) manifest output hashes are recomputed against the extracted payload.
  {
    const xHash = crypto.createHash('sha256').update('x').digest('hex');
    const withVectorOutput = (sha256) =>
      windowsManifest({
        artifacts: [
          ...windowsManifest().artifacts,
          {
            artifact: 'pgvector-vector.dll',
            version: '0.8.7',
            sha256,
            extractedTo: 'runtime/pg/lib/vector.dll',
          },
        ],
      });
    const good = makeWindowsTree('win-output-hash-ok', { manifest: withVectorOutput(xHash) });
    assert.deepStrictEqual(
      tool.inspectWindowsPayload(good, { label: 'win-output-hash-ok' }).failures,
      [],
    );

    const bad = makeWindowsTree('win-output-hash-bad', {
      manifest: withVectorOutput('0'.repeat(64)),
    });
    const badFails = tool.inspectWindowsPayload(bad, { label: 'win-output-hash-bad' }).failures;
    contains(badFails, 'on-disk sha256');
    contains(badFails, 'vector.dll');

    const absent = makeWindowsTree('win-output-hash-absent', {
      manifest: windowsManifest({
        artifacts: [
          ...windowsManifest().artifacts,
          {
            artifact: 'native-rrf-node',
            version: '0.1.0',
            sha256: '1'.repeat(64),
            extractedTo: 'runtime/server/native/absent.node',
          },
        ],
      }),
    });
    const absentFails = tool.inspectWindowsPayload(absent, {
      label: 'win-output-hash-absent',
    }).failures;
    contains(absentFails, 'absent.node');
    contains(absentFails, 'missing');
    console.log('PASS (v) manifest output hashes are recomputed against the extracted payload');
  }
  // (w) macOS platform resolution and --arch parsing.
  {
    assert.strictEqual(tool.resolvePlatform('macos'), 'macos');
    assert.strictEqual(tool.resolvePlatform('auto', undefined, 'darwin'), 'macos');
    assert.strictEqual(tool.resolvePlatform('auto', undefined, 'linux'), 'linux');
    assert.strictEqual(tool.resolvePlatform('auto', undefined, 'win32'), 'windows');
    assert.throws(() => tool.resolvePlatform('darwin'), /unknown platform/);
    assert.strictEqual(tool.parseArgs([]).arch, null);
    assert.strictEqual(tool.parseArgs(['--platform', 'macos']).platform, 'macos');
    assert.strictEqual(tool.parseArgs(['--platform', 'macos', '--arch', 'arm64']).arch, 'arm64');
    assert.throws(() => tool.parseArgs(['--platform', 'macos', '--arch', 'ia32']), /unknown arch/);
    assert.strictEqual(tool.resolveMacosArch('x64'), 'x64');
    assert.strictEqual(tool.resolveMacosArch(null, 'darwin', 'arm64'), 'arm64');
    assert.throws(() => tool.resolveMacosArch(null, 'linux', 'x64'), /--arch/);
    console.log('PASS (w) macOS platform resolution and --arch parsing are fail-closed');
  }

  // (x) macOS payload fixtures: complete arm64/x64 trees pass inspectMacosPayload.
  {
    const macosManifestFor = (arch = 'arm64', overrides = {}) => ({
      os: 'macos',
      arch,
      targetTriple: arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin',
      localRag: arch === 'arm64',
      limitations:
        arch === 'arm64' ? [] : ['local-onnx-embeddings-unavailable', 'local-lancedb-unavailable'],
      artifacts: [
        {
          artifact: 'node',
          version: '26.13.1',
          sha256:
            arch === 'arm64'
              ? 'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735'
              : '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
          extractedTo:
            arch === 'arm64'
              ? 'binaries/simmetric-node-aarch64-apple-darwin'
              : 'binaries/simmetric-node-x86_64-apple-darwin',
        },
        {
          artifact: 'postgresql-19-macos',
          version: '19.0-3',
          sha256: '502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b',
          extractedTo: 'runtime/pg',
        },
        {
          artifact: 'pgvector-0.8.7-source',
          version: '0.8.7',
          sha256: 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
          extractedTo: 'runtime/pg',
        },
      ],
      schemaEngine: arch === 'arm64' ? 'schema-engine-darwin-arm64' : 'schema-engine-darwin',
      ...overrides,
    });

    const makeMacosTree = (name, { arch = 'arm64', remove = null, manifest = null } = {}) => {
      const root = tempRoot(name);
      for (const rel of tool.requiredMacosPaths('', arch)) {
        if (rel === 'MANIFEST.json') continue;
        if (rel.endsWith(path.join('.prisma', 'client'))) {
          fs.mkdirSync(path.join(root, rel), { recursive: true });
          continue;
        }
        writeFile(path.join(root, rel), 'x');
      }
      writeFile(
        path.join(root, 'MANIFEST.json'),
        JSON.stringify(manifest || macosManifestFor(arch)),
      );
      if (remove) fs.rmSync(path.join(root, remove), { recursive: true, force: true });
      return root;
    };

    for (const arch of ['arm64', 'x64']) {
      const root = makeMacosTree(`macos-complete-${arch}`, { arch });
      const result = tool.inspectMacosPayload(root, { label: `macos-complete-${arch}`, arch });
      assert.deepStrictEqual(
        result.failures,
        [],
        `complete macOS ${arch} tree must pass:\n${result.failures.join('\n')}`,
      );
      assert.strictEqual(result.resourceDir, root);
    }

    const missingVector = tool.inspectMacosPayload(
      makeMacosTree('macos-no-vector', { remove: path.join('pg', 'lib', 'postgresql', 'vector.dylib') }),
      { label: 'macos-no-vector', arch: 'arm64' },
    ).failures;
    contains(missingVector, 'vector.dylib');

    const wrongTriple = tool.inspectMacosPayload(
      makeMacosTree('macos-wrong-triple', {
        manifest: macosManifestFor('arm64', { targetTriple: 'x86_64-apple-darwin' }),
      }),
      { label: 'macos-wrong-triple', arch: 'arm64' },
    ).failures;
    contains(wrongTriple, 'targetTriple');

    const x64WithRag = tool.inspectMacosPayload(
      makeMacosTree('macos-x64-rag', {
        arch: 'x64',
        manifest: macosManifestFor('x64', { localRag: true, limitations: [] }),
      }),
      { label: 'macos-x64-rag', arch: 'x64' },
    ).failures;
    contains(x64WithRag, 'localRag');
    contains(x64WithRag, 'limitations');

    const armPaths = tool.requiredMacosPaths('', 'arm64');
    const x64Paths = tool.requiredMacosPaths('', 'x64');
    assert.ok(armPaths.some((entry) => entry.includes('onnxruntime_binding.node')));
    assert.ok(armPaths.some((entry) => entry.includes('lancedb-darwin-arm64')));
    assert.ok(!x64Paths.some((entry) => entry.includes('onnxruntime-node') || entry.includes('lancedb')));

    // discoverMacosApp: zero, one and two apps.
    const empty = tempRoot('macos-apps-zero');
    fs.mkdirSync(path.join(empty, 'macos'), { recursive: true });
    const zero = tool.discoverMacosApp(empty);
    assert.strictEqual(zero.app, null);
    contains(zero.failures, 'found 0');

    const one = tempRoot('macos-apps-one');
    fs.mkdirSync(path.join(one, 'macos', 'Simmetric Chat.app'), { recursive: true });
    const oneResult = tool.discoverMacosApp(one);
    assert.deepStrictEqual(oneResult.failures, []);
    assert.strictEqual(oneResult.app, path.join(one, 'macos', 'Simmetric Chat.app'));

    const two = tempRoot('macos-apps-two');
    fs.mkdirSync(path.join(two, 'macos', 'A.app'), { recursive: true });
    fs.mkdirSync(path.join(two, 'macos', 'B.app'), { recursive: true });
    const twoResult = tool.discoverMacosApp(two);
    assert.strictEqual(twoResult.app, null);
    contains(twoResult.failures, 'found 2');

    // main() on a complete .app fixture prints BUNDLE_OK and returns 0.
    const bundle = tempRoot('macos-bundle');
    const app = path.join(bundle, 'macos', 'Simmetric Chat.app');
    const resources = path.join(app, 'Contents', 'Resources');
    const tree = makeMacosTree('macos-main-resources', { arch: 'arm64' });
    fs.mkdirSync(path.dirname(resources), { recursive: true });
    fs.cpSync(tree, resources, { recursive: true });
    assert.strictEqual(
      tool.main(['--platform', 'macos', '--arch', 'arm64', '--bundle-dir', bundle]),
      0,
      'a complete macOS .app fixture must print BUNDLE_OK',
    );
    console.log('PASS (x) macOS payload fixtures pass and fail naming the missing item/manifest field');
  }
} finally {
  for (const root of TEMP_ROOTS) {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  }
}

console.log('\ntauri-verify-bundle self-test: OK');
