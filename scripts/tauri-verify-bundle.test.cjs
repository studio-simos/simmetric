#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict'; // eslint-disable-line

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
