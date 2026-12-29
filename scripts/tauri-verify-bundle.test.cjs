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

/**
 * Write a minimal valid thin Mach-O 64-bit header: MH_MAGIC_64 little-endian,
 * one LC_BUILD_VERSION (platform macOS) with the requested minOS and an
 * optional LC_CODE_SIGNATURE command.
 */
function machOHeader({
  arch = 'arm64',
  minOs = { major: 14, minor: 0, patch: 0 },
  codeSignature = arch === 'arm64',
} = {}) {
  const cputype = arch === 'arm64' ? 0x0100000c : 0x01000007;
  const commands = [];
  const build = Buffer.alloc(24);
  build.writeUInt32LE(0x32, 0); // LC_BUILD_VERSION
  build.writeUInt32LE(24, 4);
  build.writeUInt32LE(1, 8); // platform 1 = macOS
  build.writeUInt32LE(
    ((minOs.major & 0xffff) << 16) | ((minOs.minor & 0xff) << 8) | (minOs.patch & 0xff),
    12,
  );
  build.writeUInt32LE(0, 16);
  build.writeUInt32LE(0, 20);
  commands.push(build);
  if (codeSignature) {
    const sig = Buffer.alloc(16);
    sig.writeUInt32LE(0x1d, 0); // LC_CODE_SIGNATURE
    sig.writeUInt32LE(16, 4);
    commands.push(sig);
  }
  const header = Buffer.alloc(32);
  header.writeUInt32LE(0xfeedfacf, 0); // MH_MAGIC_64
  header.writeUInt32LE(cputype >>> 0, 4);
  header.writeUInt32LE(0, 8);
  header.writeUInt32LE(2, 12);
  header.writeUInt32LE(commands.length, 16);
  header.writeUInt32LE(
    commands.reduce((total, cmd) => total + cmd.length, 0),
    20,
  );
  header.writeUInt32LE(0, 24);
  header.writeUInt32LE(0, 28);
  return Buffer.concat([header, ...commands]);
}

function machOFat({ archs = ['x64', 'arm64'], littleEndian = false } = {}) {
  const slices = archs.map((arch) => machOHeader({ arch, codeSignature: true }));
  const base = 4096;
  const offsets = archs.map((_, index) => base + index * 4096);
  const total = offsets[offsets.length - 1] + slices[slices.length - 1].length;
  const buffer = Buffer.alloc(total);
  const write32 = (value, offset) =>
    littleEndian ? buffer.writeUInt32LE(value >>> 0, offset) : buffer.writeUInt32BE(value >>> 0, offset);
  write32(0xcafebabe, 0);
  write32(archs.length, 4);
  archs.forEach((arch, index) => {
    const off = 8 + index * 20;
    write32(arch === 'arm64' ? 0x0100000c : 0x01000007, off);
    write32(0, off + 4);
    write32(offsets[index], off + 8);
    write32(slices[index].length, off + 12);
    write32(12, off + 16);
    slices[index].copy(buffer, offsets[index]);
  });
  return buffer;
}

function macosManifestFor(arch = 'arm64', overrides = {}) {
  return {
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
  };
}

function isMacosMachOPath(rel) {
  const norm = rel.split(path.sep).join('/');
  if (norm.startsWith('pg/bin/')) return true;
  if (norm.endsWith('.dylib') || norm.endsWith('.node')) return true;
  if (norm.includes('prisma-engine/schema-engine-')) return true;
  return false;
}

/** Build a complete macOS payload fixture from requiredMacosPaths. */
function makeMacosTree(
  name,
  { arch = 'arm64', remove = null, manifest = null, manifestRaw = null, extraFiles = {} } = {},
) {
  const root = tempRoot(name);
  for (const rel of tool.requiredMacosPaths('', arch)) {
    if (rel === 'MANIFEST.json') continue;
    if (rel.endsWith(path.join('.prisma', 'client'))) {
      fs.mkdirSync(path.join(root, rel), { recursive: true });
      continue;
    }
    if (isMacosMachOPath(rel)) {
      writeFile(path.join(root, rel), machOHeader({ arch, codeSignature: arch === 'arm64' }));
    } else {
      writeFile(path.join(root, rel), 'x');
    }
  }
  writeFile(
    path.join(root, 'MANIFEST.json'),
    manifestRaw !== null ? manifestRaw : JSON.stringify(manifest || macosManifestFor(arch)),
  );
  for (const [rel, content] of Object.entries(extraFiles)) {
    writeFile(path.join(root, rel), content);
  }
  if (remove) fs.rmSync(path.join(root, remove), { recursive: true, force: true });
  return root;
}

/** Build a complete `.app` bundle fixture with Contents/MacOS + Resources. */
function makeMacosApp(
  name,
  {
    arch = 'arm64',
    remove = null,
    manifest = null,
    manifestRaw = null,
    extraFiles = {},
    appContents = {},
  } = {},
) {
  const bundleRoot = tempRoot(`macos-bundle-${name}`);
  const app = path.join(bundleRoot, 'macos', 'Simmetric Chat.app');
  const resources = path.join(app, 'Contents', 'Resources');
  const tree = makeMacosTree(`macos-res-${name}`, {
    arch,
    remove,
    manifest,
    manifestRaw,
    extraFiles,
  });
  fs.mkdirSync(resources, { recursive: true });
  fs.cpSync(tree, resources, { recursive: true });
  const macho = machOHeader({ arch, codeSignature: arch === 'arm64' });
  for (const rel of Object.keys(appContents)) {
    writeFile(path.join(app, 'Contents', rel), appContents[rel]);
  }
  if (!Object.prototype.hasOwnProperty.call(appContents, 'MacOS/simmetric-chat')) {
    writeFile(path.join(app, 'Contents', 'MacOS', 'simmetric-chat'), macho);
  }
  if (!Object.prototype.hasOwnProperty.call(appContents, 'MacOS/simmetric-node')) {
    writeFile(path.join(app, 'Contents', 'MacOS', 'simmetric-node'), macho);
  }
  return { bundleRoot, app, resources };
}

function addMacosDmg(bundleRoot, name = 'Simmetric Chat_0.40.0_aarch64.dmg', content = 'dmg') {
  const dir = path.join(bundleRoot, 'dmg');
  fs.mkdirSync(dir, { recursive: true });
  const dmg = path.join(dir, name);
  fs.writeFileSync(dmg, content);
  return dmg;
}

/** Inject a spawnSync-shaped runner for codesign/hdiutil fixture tests. */
function macosRunner(options = {}) {
  const {
    arch = 'arm64',
    signed = false,
    mountArch = arch,
    createMountedApp = true,
    attachStatus = 0,
    fail = null,
    log = [],
  } = options;
  const run = (command, args) => {
    log.push({ command, args: args.slice() });
    if (fail && command === fail.command && (!fail.arg || args.includes(fail.arg))) {
      return { status: 1, stdout: '', stderr: `${command} refused` };
    }
    if (command === 'codesign' && args[0] === '-dv') {
      if (signed) {
        return {
          status: 0,
          stdout: 'Authority=Developer ID Application: Test Signer (ABCDE12345)\n',
          stderr: '',
        };
      }
      return { status: 1, stdout: '', stderr: 'code object is not signed at all\n' };
    }
    if (command === 'hdiutil' && args[0] === 'attach') {
      if (attachStatus !== 0) {
        return { status: attachStatus, stdout: '', stderr: 'attach failed' };
      }
      if (createMountedApp) {
        const mount = args[args.indexOf('-mountpoint') + 1];
        writeFile(
          path.join(mount, 'Simmetric Chat.app', 'Contents', 'MacOS', 'simmetric-chat'),
          machOHeader({ arch: mountArch }),
        );
      }
      return { status: 0, stdout: 'attached', stderr: '' };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, log };
}

function captureConsole(fn) {
  const originalError = console.error;
  const originalLog = console.log;
  const errors = [];
  const logs = [];
  console.error = (...args) => errors.push(args.join(' '));
  console.log = (...args) => logs.push(args.join(' '));
  try {
    const result = fn();
    return { result, errors, logs };
  } finally {
    console.error = originalError;
    console.log = originalLog;
  }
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
    assert.ok(
      armPaths.includes(
        path.join('collector', 'node_modules', '@lancedb', 'lancedb-darwin-arm64', 'package.json'),
      ),
      'arm64 must require the lancedb platform package under collector/node_modules',
    );
    assert.ok(
      !armPaths.some((entry) => entry.startsWith(path.join('server', 'node_modules', '@lancedb'))),
      'lancedb is a collector dependency and must not be required under server/node_modules',
    );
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

    // main() on a complete macOS bundle: fails closed on non-darwin without an
    // injected runner and prints BUNDLE_OK when the runner is supplied.
    const { bundleRoot, app } = makeMacosApp('main');
    const dmg = addMacosDmg(bundleRoot, 'Simmetric Chat_0.40.0_aarch64.dmg');
    fs.writeFileSync(path.join(path.dirname(dmg), 'UNSIGNED.txt'), 'UNSIGNED: macOS artifact\n');
    const { run } = macosRunner({ arch: 'arm64' });
    assert.strictEqual(
      tool.main(['--platform', 'macos', '--arch', 'arm64', '--bundle-dir', bundleRoot], { run }),
      0,
      'a complete macOS fixture with an injected runner must print BUNDLE_OK',
    );
    console.log('PASS (x) macOS payload fixtures pass and fail naming the missing item/manifest field');
  }

  // (y) inspectMachO parses thin and fat Mach-O headers without throwing.
  {
    const arm = tool.inspectMachO(machOHeader({ arch: 'arm64' }));
    assert.deepStrictEqual(arm.architectures, ['arm64']);
    assert.strictEqual(arm.slices.length, 1);
    assert.deepStrictEqual(arm.slices[0].minOs, { major: 14, minor: 0, patch: 0 });
    assert.strictEqual(arm.slices[0].hasCodeSignature, true);

    const x64 = tool.inspectMachO(machOHeader({ arch: 'x64' }));
    assert.deepStrictEqual(x64.architectures, ['x64']);
    assert.strictEqual(x64.slices[0].hasCodeSignature, false);

    const universal = tool.inspectMachO(machOFat({ archs: ['x64', 'arm64'] }));
    assert.deepStrictEqual(universal.architectures, ['x64', 'arm64']);
    assert.strictEqual(universal.slices.length, 2);

    const cigam = tool.inspectMachO(machOFat({ archs: ['arm64', 'x64'], littleEndian: true }));
    assert.deepStrictEqual(cigam.architectures, ['arm64', 'x64']);

    assert.strictEqual(tool.inspectMachO(Buffer.from('not a mach-o')), null);
    assert.strictEqual(tool.inspectMachO(Buffer.from([0xcf, 0xfa])), null);
    assert.strictEqual(tool.inspectMachO(Buffer.alloc(0)), null);
    assert.strictEqual(tool.inspectMachO(null), null);
    console.log('PASS (y) inspectMachO parses thin/fat Mach-O headers and rejects short buffers');
  }

  // (z) complete arm64 and x64 .app bundles pass inspectMacosBundle.
  {
    for (const arch of ['arm64', 'x64']) {
      const { app } = makeMacosApp(`bundle-pass-${arch}`, { arch });
      const byOption = tool.inspectMacosBundle(app, { label: `bundle-${arch}`, arch });
      assert.deepStrictEqual(
        byOption.failures,
        [],
        `complete macOS ${arch} bundle must pass:\n${byOption.failures.join('\n')}`,
      );
      assert.strictEqual(byOption.arch, arch);
      assert.strictEqual(byOption.signed, false);

      // Arch is also inferred from MANIFEST.json when options.arch is absent.
      const inferred = tool.inspectMacosBundle(app, { label: `bundle-inferred-${arch}` });
      assert.deepStrictEqual(inferred.failures, []);
      assert.strictEqual(inferred.arch, arch);
    }
    console.log('PASS (z) complete arm64 and x64 macOS bundles pass inspectMacosBundle');
  }

  // (aa) missing required macOS items fail naming the item.
  {
    for (const [name, item] of [
      ['bundle-no-vector-dylib', path.join('pg', 'lib', 'postgresql', 'vector.dylib')],
      [
        'bundle-no-vector-control',
        path.join('pg', 'share', 'postgresql', 'extension', 'vector.control'),
      ],
      [
        'bundle-no-engine',
        path.join('server', 'prisma-engine', 'schema-engine-darwin-arm64'),
      ],
      ['bundle-no-manifest', 'MANIFEST.json'],
    ]) {
      const { app } = makeMacosApp(name, { arch: 'arm64', remove: item });
      const fails = tool.inspectMacosBundle(app, { label: name, arch: 'arm64' }).failures;
      contains(fails, path.basename(item));
    }
    console.log('PASS (aa) a missing macOS payload item fails naming the item');
  }

  // (ab) wrong-arch, universal and unsigned-arm64 Mach-O binaries fail.
  {
    const { app: wrongArchApp } = makeMacosApp('macho-wrong-arch');
    writeFile(
      path.join(wrongArchApp, 'Contents', 'MacOS', 'simmetric-node'),
      machOHeader({ arch: 'x64' }),
    );
    const wrongArch = tool.inspectMacosBundle(wrongArchApp, {
      label: 'macho-wrong-arch',
      arch: 'arm64',
    }).failures;
    contains(wrongArch, '[macho]');
    contains(wrongArch, 'do not match expected [arm64]');

    const { app: universalApp } = makeMacosApp('macho-universal');
    writeFile(
      path.join(universalApp, 'Contents', 'MacOS', 'simmetric-chat'),
      machOFat({ archs: ['x64', 'arm64'] }),
    );
    const universal = tool.inspectMacosBundle(universalApp, {
      label: 'macho-universal',
      arch: 'arm64',
    }).failures;
    contains(universal, '[macho]');
    contains(universal, 'x64, arm64');

    const { app: unsignedApp } = makeMacosApp('macho-unsigned');
    writeFile(
      path.join(unsignedApp, 'Contents', 'MacOS', 'simmetric-chat'),
      machOHeader({ arch: 'arm64', codeSignature: false }),
    );
    const unsigned = tool.inspectMacosBundle(unsignedApp, {
      label: 'macho-unsigned',
      arch: 'arm64',
    }).failures;
    contains(unsigned, '[macho]');
    contains(unsigned, 'LC_CODE_SIGNATURE');
    console.log('PASS (ab) wrong-arch, universal and unsigned arm64 Mach-O binaries fail');
  }

  // (ac) Mach-O minOS above 14.0.0 fails.
  {
    const { app } = makeMacosApp('macho-minos');
    writeFile(
      path.join(app, 'Contents', 'MacOS', 'simmetric-chat'),
      machOHeader({ arch: 'arm64', minOs: { major: 15, minor: 0, patch: 0 } }),
    );
    const fails = tool.inspectMacosBundle(app, { label: 'macho-minos', arch: 'arm64' }).failures;
    contains(fails, '[macho]');
    contains(fails, 'minOS 15.0.0 exceeds 14.0.0');
    console.log('PASS (ac) a Mach-O with minOS 15.0.0 fails');
  }

  // (ad) manifest with a wrong Node hash or arm64 localRag false fails.
  {
    const wrongHashManifest = macosManifestFor('arm64');
    wrongHashManifest.artifacts[0].sha256 = '0'.repeat(64);
    const wrongHash = tool.inspectMacosBundle(
      makeMacosApp('manifest-node-hash', { manifest: wrongHashManifest }).app,
      { label: 'manifest-node-hash', arch: 'arm64' },
    ).failures;
    contains(wrongHash, 'Node darwin-arm64');

    const armNoRag = tool.inspectMacosBundle(
      makeMacosApp('manifest-arm-no-rag', {
        manifest: macosManifestFor('arm64', { localRag: false, limitations: [] }),
      }).app,
      { label: 'manifest-arm-no-rag', arch: 'arm64' },
    ).failures;
    contains(armNoRag, 'localRag');
    contains(armNoRag, 'expected true for arm64');
    console.log('PASS (ad) a wrong Node hash and arm64 localRag false fail');
  }

  // (ae) macOS leak scan fails on /Users/<user>/ but ignores the vendor pg/ tree.
  {
    const { app, resources } = makeMacosApp('macos-leak', {
      extraFiles: {
        [path.join('server', 'dist', 'leak.js')]: 'const p = "/Users/alice/app";',
        [path.join('pg', 'share', 'postgresql', 'example.txt')]:
          'path /Users/runner/work/postgresql-packaging-foundation/x',
      },
    });
    const hits = tool.checkMacosLeaks(resources);
    assert.ok(
      hits.some((entry) => entry.file === 'server/dist/leak.js'),
      `expected the server/dist leak to be reported, got ${JSON.stringify(hits)}`,
    );
    assert.ok(
      !hits.some((entry) => entry.file.startsWith('pg/')),
      'the vendor pg/ tree must be excluded from the macOS leak scan',
    );
    const fails = tool.inspectMacosBundle(app, { label: 'macos-leak', arch: 'arm64' }).failures;
    contains(fails, '[build-path]');
    contains(fails, 'server/dist/leak.js');
    assert.ok(
      !fails.some((line) => line.includes('postgresql-packaging-foundation')),
      'vendor pg/ paths must not fail the macOS bundle',
    );
    const routeHits = tool.checkMacosLeaks(
      makeMacosApp('macos-lowercase-users', {
        extraFiles: {
          [path.join('server', 'dist', 'gmail.js')]:
            'const url = "https://gmail.googleapis.com/gmail/v1/users/me/messages";',
        },
      }).resources,
    );
    assert.ok(
      !routeHits.some((entry) => entry.file === 'server/dist/gmail.js'),
      `a lowercase /users/me/ API route must not count as a macOS home path, got ${JSON.stringify(routeHits)}`,
    );
    console.log('PASS (ae) a /Users/<user>/ leak in server/dist fails while pg/ vendor paths are ignored');
  }

  // (af) foreign artifacts and bundled web runtimes fail.
  {
    for (const [name, rel, needle] of [
      ['foreign-deb', 'payload.deb', '.deb'],
      ['foreign-so', path.join('server', 'libfoo.so'), '.so'],
      ['foreign-exe', path.join('pg', 'bin', 'postgres.exe'), '.exe'],
      ['foreign-dll', path.join('pg', 'bin', 'vcruntime140.dll'), 'Windows-only runtime artifact'],
      ['foreign-linux-onnx', path.join('onnxruntime-node', 'bin', 'napi-v6', 'linux', 'x.node'), 'foreign onnxruntime-node'],
      ['foreign-webkit', path.join('Frameworks', 'WebKit.framework', 'WebKit'), 'bundled web runtime'],
    ]) {
      const { app, resources } = makeMacosApp(name, { extraFiles: { [rel]: 'x' } });
      const hits = tool.checkMacosForeignArtifacts(resources);
      assert.ok(
        hits.some((entry) => entry.hit.includes(needle)),
        `expected foreign hit "${needle}" for ${rel}, got ${JSON.stringify(hits)}`,
      );
      const fails = tool.inspectMacosBundle(app, { label: name, arch: 'arm64' }).failures;
      contains(fails, '[foreign]');
    }
    console.log('PASS (af) .deb, .so, .exe, .dll, foreign onnxruntime and WebKit.framework entries fail');
  }

  // (ag) checkMacosSigning: signed verification and unsigned labelling.
  {
    const { app } = makeMacosApp('signing-app');

    const signedLog = [];
    const signed = macosRunner({ signed: true, log: signedLog });
    const signedResult = tool.checkMacosSigning(app, { run: signed.run });
    assert.strictEqual(signedResult.signed, true);
    assert.deepStrictEqual(signedResult.failures, []);
    const commands = signedLog.map((entry) => `${entry.command} ${entry.args.join(' ')}`);
    assert.ok(commands.some((line) => line.startsWith('codesign -dv')), 'must run codesign -dv');
    assert.ok(
      commands.some((line) => line.includes('codesign --verify --deep --strict')),
      'must run codesign --verify --deep --strict',
    );
    assert.ok(commands.some((line) => line.startsWith('spctl --assess')), 'must run spctl --assess');
    assert.ok(commands.some((line) => line.startsWith('xcrun stapler validate')), 'must run stapler validate');

    for (const fail of [
      { command: 'codesign', arg: '--verify' },
      { command: 'spctl' },
      { command: 'xcrun', arg: 'stapler' },
    ]) {
      const failing = macosRunner({ signed: true, fail });
      const result = tool.checkMacosSigning(app, { run: failing.run });
      assert.strictEqual(result.signed, true);
      assert.ok(result.failures.length > 0, `a failed ${fail.command} check must fail closed`);
      assert.ok(result.failures.some((line) => line.includes('[signing]')));
    }

    const unsigned = macosRunner({ signed: false });
    const noLabel = tool.checkMacosSigning(app, {
      run: unsigned.run,
      unsignedLabelPath: path.join(tempRoot('no-label'), 'UNSIGNED.txt'),
    });
    assert.strictEqual(noLabel.signed, false);
    assert.ok(noLabel.failures.some((line) => line.includes('UNSIGNED.txt')));

    const labelDir = tempRoot('unsigned-label');
    const label = path.join(labelDir, 'UNSIGNED.txt');
    fs.writeFileSync(label, 'UNSIGNED: macOS artifact\n');
    const withLabel = tool.checkMacosSigning(app, {
      run: unsigned.run,
      unsignedLabelPath: label,
    });
    assert.strictEqual(withLabel.signed, false);
    assert.deepStrictEqual(withLabel.failures, []);

    // A report naming Developer ID must be verified, never silently unsigned.
    const spoofed = (command, args) => {
      if (command === 'codesign' && args[0] === '-dv') {
        return { status: 0, stdout: 'Authority=Developer ID Application: X (Y)\n', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'verification failed' };
    };
    const spoof = tool.checkMacosSigning(app, {
      run: spoofed,
      unsignedLabelPath: label,
    });
    assert.strictEqual(spoof.signed, true);
    assert.ok(spoof.failures.length === 3, 'all three native checks must fail closed');
    console.log('PASS (ag) checkMacosSigning requires verify/spctl/stapler when signed and UNSIGNED.txt when unsigned');
  }

  // (ah) dmg size budget and discovery.
  {
    assert.strictEqual(tool.MACOS_DMG_MAX_BYTES, 1610612736);
    const dir = tempRoot('macos-dmg-size');
    const dmg = path.join(dir, 'Simmetric Chat_0.40.0_aarch64.dmg');
    writeFile(dmg, 'x'.repeat(100));
    assert.deepStrictEqual(tool.checkMacosDmgSize(dmg, 1000), []);
    const over = tool.checkMacosDmgSize(dmg, 50);
    contains(over, 'over the 50 byte budget');
    const missing = tool.checkMacosDmgSize(path.join(dir, 'absent.dmg'), 1000);
    contains(missing, 'cannot stat');

    const zero = tempRoot('macos-dmg-zero');
    fs.mkdirSync(path.join(zero, 'dmg'), { recursive: true });
    const zeroResult = tool.discoverMacosDmg(zero);
    assert.strictEqual(zeroResult.dmg, null);
    contains(zeroResult.failures, 'found 0');

    const one = tempRoot('macos-dmg-one');
    addMacosDmg(one, 'Simmetric Chat_0.40.0_aarch64.dmg');
    const oneResult = tool.discoverMacosDmg(one);
    assert.deepStrictEqual(oneResult.failures, []);
    assert.strictEqual(oneResult.dmg, path.join(one, 'dmg', 'Simmetric Chat_0.40.0_aarch64.dmg'));

    const two = tempRoot('macos-dmg-two');
    addMacosDmg(two, 'A.dmg');
    addMacosDmg(two, 'B.dmg');
    const twoResult = tool.discoverMacosDmg(two);
    assert.strictEqual(twoResult.dmg, null);
    contains(twoResult.failures, 'found 2');
    console.log('PASS (ah) checkMacosDmgSize passes under and fails over budget; discoverMacosDmg requires one dmg');
  }

  // (ai) inspectMacosDmg mounts, checks arch and always detaches.
  {
    const dir = tempRoot('macos-dmg-mount');
    const dmg = path.join(dir, 'Simmetric Chat_0.40.0_aarch64.dmg');
    writeFile(dmg, 'dmg');

    const okLog = [];
    const ok = macosRunner({ arch: 'arm64', log: okLog });
    const okResult = tool.inspectMacosDmg(dmg, 'arm64', { run: ok.run });
    assert.deepStrictEqual(okResult.failures, []);
    const attach = okLog.find((entry) => entry.command === 'hdiutil' && entry.args[0] === 'attach');
    assert.ok(attach, 'must call hdiutil attach');
    assert.deepStrictEqual(attach.args.slice(0, 4), ['attach', '-nobrowse', '-readonly', '-mountpoint']);
    assert.ok(
      okLog.some((entry) => entry.command === 'hdiutil' && entry.args[0] === 'detach' && entry.args[2] === '-force'),
      'must detach the dmg with -force',
    );

    const missingLog = [];
    const missing = macosRunner({ createMountedApp: false, log: missingLog });
    const missingResult = tool.inspectMacosDmg(dmg, 'arm64', { run: missing.run });
    contains(missingResult.failures, 'missing Simmetric Chat.app/Contents/MacOS/simmetric-chat');
    assert.ok(
      missingLog.some((entry) => entry.args && entry.args[0] === 'detach'),
      'detach must run even when the mounted app is missing',
    );

    const wrongArch = macosRunner({ mountArch: 'x64' });
    const wrongArchResult = tool.inspectMacosDmg(dmg, 'arm64', { run: wrongArch.run });
    contains(wrongArchResult.failures, 'do not match expected [arm64]');

    const attachFailLog = [];
    const attachFail = macosRunner({ attachStatus: 1, log: attachFailLog });
    const attachFailResult = tool.inspectMacosDmg(dmg, 'arm64', { run: attachFail.run });
    contains(attachFailResult.failures, 'hdiutil attach failed');
    assert.ok(
      attachFailLog.some((entry) => entry.args && entry.args[0] === 'detach'),
      'detach must run in finally even when attach fails',
    );
    console.log('PASS (ai) inspectMacosDmg checks the mounted app arch, fails closed and always detaches');
  }

  // (aj) main --platform macos fails closed on non-darwin without an injected runner.
  {
    const { bundleRoot } = makeMacosApp('main-native');
    const dmg = addMacosDmg(bundleRoot);
    fs.writeFileSync(path.join(path.dirname(dmg), 'UNSIGNED.txt'), 'UNSIGNED: macOS artifact\n');
    const captured = captureConsole(() =>
      tool.main(['--platform', 'macos', '--arch', 'arm64', '--bundle-dir', bundleRoot]),
    );
    assert.strictEqual(captured.result, 1, 'non-darwin without a runner must fail closed');
    assert.ok(
      captured.errors.some((line) => line.includes('darwin') && line.includes('codesign')),
      `expected a clear native-check failure, got: ${captured.errors.join('\n')}`,
    );
    console.log('PASS (aj) main --platform macos fails closed on non-darwin without an injected runner');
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
