#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri-prepare-desktop.test.cjs
 *
 * Self-test for scripts/tauri/prepare-desktop.cjs. Zero dependencies, network
 * free and Docker free: every filesystem behaviour is exercised on fixtures.
 *
 * Lives directly in scripts/ because scripts/run-script-selftests.cjs globs only
 * `scripts/*.test.cjs` (non-recursive).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tool = require('./tauri/prepare-desktop.cjs');

const fixtures = [];

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-prepare-test-'));
  fixtures.push(dir);
  return dir;
}

function pass(label) {
  console.log(`PASS ${label}`);
}

function assertThrowsMessage(fn, needles) {
  let thrown;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown, 'expected the call to throw');
  for (const needle of needles) {
    assert.ok(
      String(thrown.message).includes(needle),
      `expected the error to name "${needle}", got: ${thrown.message}`,
    );
  }
}

function isWindowsCmdCommand(command) {
  return /(^|[\\/])cmd(\.exe)?$/i.test(String(command));
}

try {
  // ── Group 1: the exported pin table matches the researched constants ──────
  {
    const byId = Object.fromEntries(tool.PINS.map((artifact) => [artifact.id, artifact]));
    assert.strictEqual(tool.PINS.length, 4);
    assert.strictEqual(
      byId['postgresql-19'].sha256,
      '1db3f04194118f0de70ed5c440b93109e5f707a4b6b8d4b92aa70abc05df2915',
    );
    assert.strictEqual(
      byId['postgresql-19-pgvector'].sha256,
      '467a43527ccc9dffcfb780653e9db71d95c5d032920126bc942dca13a3248b54',
    );
    assert.strictEqual(
      byId['postgresql-client-19'].sha256,
      '1ba8c86427499a2675fc6cf3b5e2d7e5afcc14c7d75eb939aac1d78e37375454',
    );
    assert.strictEqual(
      byId.libpq5.sha256,
      '56e72477174619d241bb37f9dcda3e550848cdf442b91720b2b5d45a15f69fb7',
    );
    assert.strictEqual(tool.NODE_VERSION, '26.13.1');
    assert.strictEqual(
      tool.NODE_SHA256,
      '5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864',
    );
    assert.strictEqual(byId['postgresql-19'].version, '19.0-1.pgdg22.04+1');
    assert.strictEqual(byId['postgresql-19-pgvector'].version, '0.8.7-1.pgdg22.04+1');
    assert.deepStrictEqual(tool.pinFailures(), []);
    pass('pin table matches the researched sha256/version constants');
  }

  // ── Group 2: REPO_ROOT is the root manifest directory, not scripts/ ──────
  {
    assert.strictEqual(tool.REPO_ROOT, path.resolve(__dirname, '..'));
    assert.notStrictEqual(tool.REPO_ROOT, path.join(tool.REPO_ROOT, 'scripts'));
    assert.notStrictEqual(path.basename(tool.REPO_ROOT), 'scripts');
    const packageJson = path.join(tool.REPO_ROOT, 'package.json');
    assert.ok(fs.existsSync(packageJson), `missing ${packageJson}`);
    const manifest = JSON.parse(fs.readFileSync(packageJson, 'utf8'));
    assert.strictEqual(manifest.name, 'simmetric-chat');
    pass('repository root equals the directory containing the root package.json');
  }

  // ── Group 3: checksum abort happens before extraction; layout is preserved ─
  {
    const root = makeFixture();
    const source = path.join(root, 'source');
    fs.mkdirSync(path.join(source, 'usr', 'lib', 'postgresql', '19', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(source, 'usr', 'share', 'postgresql', '19'), { recursive: true });
    fs.writeFileSync(path.join(source, 'usr', 'lib', 'postgresql', '19', 'bin', 'postgres'), 'bin');
    fs.writeFileSync(path.join(source, 'usr', 'share', 'postgresql', '19', 'postgres.bki'), 'bki');

    const archive = path.join(root, 'data.tar');
    const tar = spawnSync('tar', ['-cf', archive, '-C', source, 'usr'], { encoding: 'utf8' });
    assert.strictEqual(tar.status, 0, tar.stderr);

    const wrongDest = path.join(root, 'wrong');
    assert.strictEqual(tool.checksumMatches(archive, '0'.repeat(64)), false);
    assert.strictEqual(tool.extractIfVerified(archive, '0'.repeat(64), wrongDest), false);
    assert.strictEqual(fs.existsSync(wrongDest), false, 'a mismatch must not create the destination');

    const goodDest = path.join(root, 'dest');
    assert.strictEqual(tool.extractIfVerified(archive, tool.sha256File(archive), goodDest), true);
    assert.ok(fs.existsSync(path.join(goodDest, 'usr', 'lib', 'postgresql', '19', 'bin', 'postgres')));
    assert.ok(fs.existsSync(path.join(goodDest, 'usr', 'share', 'postgresql', '19', 'postgres.bki')));
    pass('tampered checksum aborts before extraction; relative PG layout preserved');
  }

  // ── Group 4: planRuntimeStaging names the seven destinations ──────────────
  {
    const root = path.join(os.tmpdir(), 'tauri-stage-plan-fixture');
    const entries = tool.planRuntimeStaging(root);
    const expected = [
      'runtime/server',
      'runtime/collector',
      'runtime/frontend/.output',
      'runtime/models',
      'runtime/server/node_modules/.prisma',
      'runtime/server/native/rrf.node',
      'runtime/assets/ocr/tessdata',
    ];
    assert.strictEqual(entries.length, expected.length);
    for (const suffix of expected) {
      assert.ok(
        entries.some((entry) => entry.to.endsWith(suffix)),
        `planRuntimeStaging is missing ${suffix}`,
      );
    }
    pass('planRuntimeStaging names all seven runtime destinations');
  }

  // ── Group 5: a missing copy source fails naming the input and its producer ─
  {
    const root = makeFixture();
    const missingFrom = path.join(root, 'packages', 'wasm-core-node', 'native', 'rrf.node');
    assertThrowsTool(() =>
      tool.stageRuntime(root, {
        entries: [
          {
            kind: 'copy',
            from: missingFrom,
            to: path.join(root, 'runtime', 'server', 'native', 'rrf.node'),
            produces: 'pnpm --filter @simmetric-chat/wasm-core-node build',
          },
        ],
        postDeploy: false,
      }),
    );
    assert.strictEqual(
      fs.existsSync(path.join(root, 'runtime', 'server', 'native')),
      false,
      'stageRuntime must not create an empty destination',
    );
    pass('stageRuntime aborts naming a missing source and its producing command');
  }

  // ── Group 6: sharp probe and the single schema-engine staging ─────────────
  {
    // 6a: missing sharp fails naming the payload path.
    {
      const root = makeFixture();
      fs.mkdirSync(path.join(root, 'runtime', 'server', 'node_modules'), { recursive: true });
      fs.mkdirSync(path.join(root, 'binaries'), { recursive: true });
      fs.writeFileSync(path.join(root, 'binaries', tool.NODE_BIN_NAME), '');
      assertThrowsTool(
        () =>
          tool.stageRuntime(root, {
            entries: [],
            seed: false,
            models: () => {},
            run: () => ({ status: 0, stdout: 'SHARP_OK' }),
          }),
        ['runtime/server/node_modules/sharp'],
      );
    }

    // 6b: one engine is copied to the stable path, marked executable and recorded.
    {
      const root = makeFixture();
      fs.mkdirSync(path.join(root, 'runtime', 'server', 'node_modules', 'sharp'), { recursive: true });
      fs.mkdirSync(path.join(root, 'binaries'), { recursive: true });
      fs.writeFileSync(path.join(root, 'binaries', tool.NODE_BIN_NAME), '');
      const engine =
        'runtime/server/node_modules/.pnpm/@prisma+engines@7.10.1/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x';
      const enginePath = path.join(root, engine);
      fs.mkdirSync(path.dirname(enginePath), { recursive: true });
      fs.writeFileSync(enginePath, 'engine');
      fs.chmodSync(enginePath, 0o755);

      const manifest = tool.stageRuntime(root, {
        entries: [],
        seed: false,
        models: () => {},
        run: () => ({ status: 0, stdout: 'SHARP_OK' }),
      });
      const dest = path.join(
        root,
        'runtime',
        'server',
        'prisma-engine',
        'schema-engine-debian-openssl-3.0.x',
      );
      assert.ok(fs.existsSync(dest), 'the single engine must be copied to the stable path');
      assert.notStrictEqual(fs.statSync(dest).mode & 0o111, 0, 'the copied engine must be executable');
      assert.strictEqual(
        manifest.schemaEngine,
        'runtime/server/prisma-engine/schema-engine-debian-openssl-3.0.x',
      );
      const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'runtime', 'MANIFEST.json'), 'utf8'));
      assert.strictEqual(onDisk.schemaEngine, manifest.schemaEngine);
    }

    // 6c: zero matches fails naming the observed count.
    {
      const root = makeFixture();
      fs.mkdirSync(path.join(root, 'runtime', 'server', 'node_modules', 'sharp'), { recursive: true });
      fs.mkdirSync(path.join(root, 'binaries'), { recursive: true });
      fs.writeFileSync(path.join(root, 'binaries', tool.NODE_BIN_NAME), '');
      assertThrowsTool(
        () =>
          tool.stageRuntime(root, {
            entries: [],
            seed: false,
            models: () => {},
            run: () => ({ status: 0, stdout: 'SHARP_OK' }),
          }),
        ['schema-engine', 'found 0'],
      );
    }

    // 6d: two matches fails naming every candidate.
    {
      const root = makeFixture();
      fs.mkdirSync(path.join(root, 'runtime', 'server', 'node_modules', 'sharp'), { recursive: true });
      fs.mkdirSync(path.join(root, 'binaries'), { recursive: true });
      fs.writeFileSync(path.join(root, 'binaries', tool.NODE_BIN_NAME), '');
      const base = path.join(
        root,
        'runtime',
        'server',
        'node_modules',
        '.pnpm',
        '@prisma+engines@7.10.1',
        'node_modules',
        '@prisma',
        'engines',
      );
      fs.mkdirSync(base, { recursive: true });
      fs.writeFileSync(path.join(base, 'schema-engine-debian-openssl-3.0.x'), 'a');
      fs.writeFileSync(path.join(base, 'schema-engine-rhel-openssl-3.0.x'), 'b');
      assertThrowsTool(
        () =>
          tool.stageRuntime(root, {
            entries: [],
            seed: false,
            models: () => {},
            run: () => ({ status: 0, stdout: 'SHARP_OK' }),
          }),
        ['found 2', 'schema-engine-debian-openssl-3.0.x', 'schema-engine-rhel-openssl-3.0.x'],
      );
    }

    pass('sharp probe and single schema-engine staging (zero/two fail naming candidates)');
  }

  // ── Group 7: --check is green and lists every payload path ────────────────
  {
    const result = spawnSync(
      'node',
      [path.join(tool.REPO_ROOT, 'scripts', 'tauri', 'prepare-desktop.cjs'), '--check'],
      { encoding: 'utf8', cwd: tool.REPO_ROOT },
    );
    assert.strictEqual(result.status, 0, result.stderr);
    const out = result.stdout;
    for (const artifact of tool.PINS) {
      assert.ok(out.includes(artifact.id), `--check output is missing ${artifact.id}`);
      assert.ok(out.includes(artifact.sha256), `--check output is missing the sha256 of ${artifact.id}`);
    }
    assert.ok(out.includes(`node ${tool.NODE_VERSION}`));
    for (const destination of [
      'src-tauri/runtime/pg',
      'src-tauri/runtime/server',
      'src-tauri/runtime/collector',
      'src-tauri/runtime/frontend/.output',
      'src-tauri/runtime/models',
      'src-tauri/runtime/server/node_modules/.prisma',
      'src-tauri/runtime/server/native/rrf.node',
      'src-tauri/runtime/assets/ocr/tessdata',
      'src-tauri/runtime/server/node_modules/sharp',
      'src-tauri/runtime/server/prisma-engine/schema-engine-*',
    ]) {
      assert.ok(out.includes(destination), `--check output is missing ${destination}`);
    }
    pass('--check exits 0 and names every pinned artifact and payload path');
  }

  // ── Group 8: .gitignore contract; Cargo.lock stays tracked ────────────────
  {
    const gitignore = fs.readFileSync(path.join(tool.REPO_ROOT, '.gitignore'), 'utf8');
    const lines = gitignore.split(/\r?\n/).map((line) => line.trim());
    for (const entry of tool.GITIGNORE_CONTRACT) {
      assert.ok(lines.includes(entry), `.gitignore is missing ${entry}`);
    }
    const ignored = spawnSync('git', ['check-ignore', 'src-tauri/Cargo.lock'], {
      cwd: tool.REPO_ROOT,
      encoding: 'utf8',
    });
    assert.notStrictEqual(ignored.status, 0, 'src-tauri/Cargo.lock must stay tracked');
    pass('.gitignore covers generated trees and leaves src-tauri/Cargo.lock trackable');
  }

  // ── Group 9: the dated spike skeleton exists with both distro rows ────────
  {
    const doc = fs.readFileSync(path.join(tool.REPO_ROOT, 'docs', 'TAURI_SPIKE.md'), 'utf8');
    assert.match(doc, /^Dated: \d{4}-\d{2}-\d{2}$/m, 'the spike doc must carry a dated header');
    assert.ok(doc.includes('ubuntu-22.04'));
    assert.ok(doc.includes('fedora-45'));
    // 265-04 finalized the matrix: the doc carries exactly one GO decision.
    assert.strictEqual(
      (doc.match(/^Decision: GO$/gm) || []).length,
      1,
      'the spike doc must record exactly one Decision: GO',
    );
    for (const column of [
      'Node 26.13.1',
      'PostgreSQL 19.0',
      'pgvector 0.8.7',
      'initdb',
      'migrations',
      'wizard',
      'chat',
      'RAG',
      'HNSW',
      'shutdown',
    ]) {
      assert.ok(doc.includes(column), `the spike matrix is missing ${column}`);
    }
    pass('docs/TAURI_SPIKE.md is dated and carries both distro rows');
  }

  // ── Group 10: dangling symlinks are pruned from the staged tree ─────────
  {
    const dir = makeFixture();
    fs.writeFileSync(path.join(dir, 'kept.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'target.txt'), 'y');
    fs.symlinkSync('target.txt', path.join(dir, 'valid-link'));
    let canSymlink = true;
    try {
      fs.symlinkSync('missing.txt', path.join(dir, 'broken-link'));
    } catch {
      canSymlink = false;
    }
    if (canSymlink) {
      const removed = tool.removeDanglingSymlinks(dir);
      assert.strictEqual(removed, 1);
      assert.ok(fs.existsSync(path.join(dir, 'kept.txt')));
      assert.ok(fs.existsSync(path.join(dir, 'valid-link')));
      assert.strictEqual(
        fs.lstatSync(path.join(dir, 'broken-link'), { throwIfNoEntry: false }),
        undefined,
        'the broken link must be gone',
      );
    }
    pass('removeDanglingSymlinks prunes broken links only');
  }

  // ── Group 11: prune drops dev/foreign payloads and keeps the runtime ─────
  {
    const root = makeFixture();
    const runtime = path.join(root, 'runtime');
    const keep = [
      'server/dist/index.js',
      'server/node_modules/sharp/package.json',
      'server/node_modules/.prisma/client/index.js',
      'server/node_modules/prisma/build/index.js',
      'server/prisma-engine/schema-engine-debian-openssl-3.0.x',
      'collector/dist/index.js',
      'collector/node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1',
      // @huggingface/transformers imports onnxruntime-web unconditionally;
      // its JS entry must resolve, only the browser WASM payloads go.
      'collector/node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs',
      'collector/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.mjs',
      // PostgreSQL is the only desktop datasource: its compiler stays.
      'server/node_modules/@prisma/client/runtime/query_compiler_fast_bg.postgresql.js',
      'server/node_modules/@prisma/client/runtime/query_compiler_fast_bg.postgresql.wasm-base64.js',
      'server/node_modules/prisma/build/query_compiler_fast_bg.postgresql.wasm',
      // Lancedb itself and its tiny non-embedding deps stay.
      'collector/node_modules/@lancedb/lancedb/dist/index.js',
      'collector/node_modules/@lancedb/lancedb/node_modules/flatbuffers/package.json',
      // The collector's own top-level transformers stack stays.
      'collector/node_modules/@huggingface/transformers/package.json',
      // Prisma studio's data modules are eagerly required by the CLI; keep.
      'server/node_modules/@prisma/studio-core/dist/data/bff.js',
      // The Prisma CLI eagerly loads these; never prune them.
      'server/node_modules/@prisma/dev/index.js',
      'server/node_modules/@electric-sql/pglite/index.js',
      'server/node_modules/@prisma/engines/schema-engine-debian-openssl-3.0.x',
    ];
    const drop = [
      'server/coverage/lcov.info',
      'server/storage/logs/a.log',
      'server/.turbo/x.log',
      'server/src/a.ts',
      'collector/src/a.ts',
      'server/node_modules/.bin/foo',
      'server/node_modules/pkg/index.js.map',
      'server/node_modules/pkg/index.d.ts',
      'server/node_modules/esbuild/bin/esbuild',
      'collector/node_modules/@lancedb/lancedb/node_modules/onnxruntime-web/dist/x.js',
      // Lancedb's nested optional embedding stack is dead (208 MiB).
      'collector/node_modules/@lancedb/lancedb/node_modules/@huggingface/transformers/package.json',
      'collector/node_modules/@lancedb/lancedb/node_modules/onnxruntime-node/bin/napi-v3/win32/x64/onnxruntime.dll',
      'collector/node_modules/@lancedb/lancedb/node_modules/onnxruntime-common/index.js',
      'collector/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm',
      'collector/node_modules/onnxruntime-node/bin/napi-v6/darwin/x.dylib',
      'collector/node_modules/onnxruntime-node/bin/napi-v6/win32/x.dll',
      'collector/node_modules/onnxruntime-node/bin/napi-v6/linux/arm64/x.so',
      'server/node_modules/@prisma/client/runtime/query_compiler_fast_bg.mysql.js',
      'server/node_modules/@prisma/client/runtime/query_compiler_fast_bg.mysql.wasm-base64.mjs',
      'server/node_modules/@prisma/client/runtime/query_compiler_small_bg.cockroachdb.wasm-base64.js',
      'server/node_modules/prisma/build/query_compiler_fast_bg.mysql.wasm',
      'server/node_modules/prisma/build/query_compiler_small_bg.sqlite.js',
      'server/node_modules/@prisma/studio-core/dist/ui/index.js',
    ];
    for (const rel of [...keep, ...drop]) {
      fs.mkdirSync(path.dirname(path.join(runtime, rel)), { recursive: true });
      fs.writeFileSync(path.join(runtime, rel), 'x');
    }
    const removed = tool.pruneRuntime(root);
    assert.ok(removed > 0, 'prune must report the removed bytes');
    for (const rel of keep) {
      assert.ok(fs.existsSync(path.join(runtime, rel)), `prune must keep runtime/${rel}`);
    }
    for (const rel of drop) {
      assert.ok(!fs.existsSync(path.join(runtime, rel)), `prune must remove runtime/${rel}`);
    }
    pass('prune removes dev trees, foreign onnx payloads and non-Postgres Prisma compilers');
  }

  // ── Group 12: Windows target descriptor and pinned payloads (284-01) ─────
  {
    const win = tool.TARGETS['windows-x64'];
    assert.ok(win, 'TARGETS must declare windows-x64');
    assert.strictEqual(win.os, 'windows');
    assert.strictEqual(win.arch, 'x64');
    assert.strictEqual(win.targetTriple, 'x86_64-pc-windows-msvc');
    assert.strictEqual(win.nodeBinaryName, 'simmetric-node-x86_64-pc-windows-msvc.exe');
    assert.strictEqual(win.node.version, '26.13.1');
    assert.strictEqual(
      win.node.sha256,
      'e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7',
    );
    assert.strictEqual(
      win.node.url,
      'https://nodejs.org/dist/v26.13.1/node-v26.13.1-win-x64.zip',
    );
    assert.strictEqual(win.pgLayout.root, 'runtime/pg');
    assert.strictEqual(win.pgLayout.bin, 'bin');
    assert.strictEqual(win.pgLayout.share, 'share');
    assert.strictEqual(win.pgLayout.lib, 'lib');
    assert.deepStrictEqual(win.pruneOnnx, ['darwin', 'linux']);

    const winPins = Object.fromEntries(tool.WINDOWS_PINS.map((pin) => [pin.id, pin]));
    assert.strictEqual(tool.WINDOWS_PINS.length, 2);
    assert.strictEqual(
      winPins['postgresql-19-windows'].sha256,
      'f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80',
    );
    assert.strictEqual(
      winPins['pgvector-0.8.7-source'].sha256,
      'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
    );
    assert.ok(winPins['postgresql-19-windows'].url.startsWith('https://'));
    assert.ok(winPins['pgvector-0.8.7-source'].url.startsWith('https://'));
    assert.deepStrictEqual(tool.pinFailuresFor('windows-x64'), []);

    const linux = tool.TARGETS['linux-x64'];
    assert.strictEqual(linux.targetTriple, 'x86_64-unknown-linux-gnu');
    assert.strictEqual(linux.nodeBinaryName, tool.NODE_BIN_NAME);
    assert.deepStrictEqual(linux.pins, tool.PINS);
    assert.deepStrictEqual(linux.pruneOnnx, tool.PRUNE_ONNX_PLATFORMS);
    pass('Windows target descriptor, pins and prune policy match the researched values');
  }

  // ── Group 13: target resolution and CLI parsing fail closed (284-01) ─────
  {
    assert.strictEqual(tool.resolveTarget(['--target', 'windows-x64']).id, 'windows-x64');
    assert.strictEqual(tool.resolveTarget(['--os', 'windows', '--arch', 'x64']).id, 'windows-x64');
    assert.strictEqual(tool.resolveTarget(['--target', 'linux-x64']).id, 'linux-x64');
    assertThrowsMessage(() => tool.resolveTarget(['--target', 'windows-arm64']), [
      'unknown target',
      'windows-arm64',
    ]);
    assertThrowsMessage(() => tool.resolveTarget(['--target', 'windows-x64', '--os', 'windows']), [
      '--target',
      'not both',
    ]);
    assertThrowsMessage(() => tool.resolveTarget(['--target', 'windows-x64', '--arch', 'x64']), [
      '--target',
      'not both',
    ]);
    assertThrowsMessage(() => tool.resolveTarget(['--os', 'windows']), ['--arch']);
    assertThrowsMessage(() => tool.resolveTarget(['--arch', 'x64']), ['--os']);
    assertThrowsMessage(() => tool.parseArgs(['--target', 'windows-x64', '--spike']), [
      '--spike',
      'Linux',
    ]);
    assert.deepStrictEqual(tool.parseArgs(['--check', '--target', 'windows-x64']), {
      mode: 'check',
      targetId: 'windows-x64',
    });
    assertThrowsMessage(() => tool.parseArgs(['--bogus']), ['unknown argument']);
    assertThrowsMessage(() => tool.parseArgs(['--check', '--prune']), ['choose exactly one mode']);
    pass('resolveTarget/parseArgs select Windows fail-closed and reject bad combinations');
  }

  // ── Group 14: Windows --check CLI output and unknown-target rejection ────
  {
    const script = path.join(tool.REPO_ROOT, 'scripts', 'tauri', 'prepare-desktop.cjs');
    const result = spawnSync('node', [script, '--target', 'windows-x64', '--check'], {
      encoding: 'utf8',
      cwd: tool.REPO_ROOT,
    });
    assert.strictEqual(result.status, 0, result.stderr);
    for (const needle of [
      'x86_64-pc-windows-msvc',
      'e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7',
      'f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80',
      'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
      'TAURI_PREPARE_DESKTOP_CHECK_OK',
    ]) {
      assert.ok(result.stdout.includes(needle), `Windows --check output is missing ${needle}`);
    }

    const unknown = spawnSync('node', [script, '--target', 'windows-arm64', '--check'], {
      encoding: 'utf8',
      cwd: tool.REPO_ROOT,
    });
    assert.notStrictEqual(unknown.status, 0, 'an unknown target must exit non-zero');
    assert.ok(
      `${unknown.stderr || ''}${unknown.stdout || ''}`.includes('unknown target'),
      `unknown target error must name the failure, got: ${unknown.stderr}`,
    );
    pass('--target windows-x64 --check prints the Windows triple and pins; unknown targets fail closed');
  }

  // ── Group 15: archive validation and traversal-safe extraction (284-02) ──
  {
    const valid = [
      'node-v26.13.1-win-x64/node.exe',
      'pgsql/bin/postgres.exe',
      'pgsql/lib/libpq.dll',
      'pgvector-0.8.7/Makefile.win',
    ];
    assert.deepStrictEqual(tool.validateArchiveEntries(valid), valid);
    for (const bad of ['../evil.txt', '/etc/passwd', 'C:\\evil.dll', 'foo/../../bar', '']) {
      assertThrowsMessage(() => tool.validateArchiveEntries([bad]), [
        'unsafe archive entry',
        JSON.stringify(bad),
      ]);
    }

    const listing = [
      'Path = archive.zip',
      'Type = zip',
      '',
      'Path = node-v26.13.1-win-x64/node.exe',
      'Folder = -',
      '',
      'Path = pgsql/bin/postgres.exe',
      'Folder = -',
      '',
    ].join('\n');
    const entries = tool.listZipEntries('archive.zip', () => ({
      status: 0,
      stdout: listing,
      stderr: '',
    }));
    assert.deepStrictEqual(entries, [
      'node-v26.13.1-win-x64/node.exe',
      'pgsql/bin/postgres.exe',
    ]);

    // A malicious entry is rejected before any extraction command runs.
    const calls = [];
    const maliciousRun = (command, args) => {
      calls.push({ command, args });
      if (args[0] === 'l') {
        return { status: 0, stdout: 'Path = archive.zip\nPath = ../evil.txt\n', stderr: '' };
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    const rejectedRoot = path.join(makeFixture(), 'dest');
    assertThrowsMessage(() => tool.extractZipVerified('archive.zip', rejectedRoot, maliciousRun), [
      '../evil.txt',
    ]);
    assert.strictEqual(fs.existsSync(rejectedRoot), false, 'rejected archive must not create dest');
    assert.ok(!calls.some((call) => call.args[0] === 'x'), 'no extraction may run for a bad entry');

    // A non-zero extraction status propagates.
    const failedRun = (command, args) => {
      if (args[0] === 'l') {
        return { status: 0, stdout: 'Path = archive.zip\nPath = a/b.dll\n', stderr: '' };
      }
      return { status: 2, stdout: '', stderr: 'boom' };
    };
    assertThrowsMessage(
      () => tool.extractZipVerified('archive.zip', path.join(makeFixture(), 'dest'), failedRun),
      ['7z extraction failed', 'boom'],
    );

    // Valid zip extraction runs 7z x into the destination.
    const okRoot = path.join(makeFixture(), 'dest');
    const okCalls = [];
    const okRun = (command, args) => {
      okCalls.push({ command, args });
      if (args[0] === 'l') {
        return { status: 0, stdout: 'Path = archive.zip\nPath = a/b.dll\n', stderr: '' };
      }
      fs.mkdirSync(path.join(okRoot, 'a'), { recursive: true });
      fs.writeFileSync(path.join(okRoot, 'a', 'b.dll'), 'x');
      return { status: 0, stdout: '', stderr: '' };
    };
    tool.extractZipVerified('archive.zip', okRoot, okRun);
    assert.ok(fs.existsSync(path.join(okRoot, 'a', 'b.dll')));
    const extractCall = okCalls.find((call) => call.args[0] === 'x');
    assert.ok(extractCall, 'extractZipVerified must run 7z x');
    assert.ok(extractCall.args.includes('-y'));
    assert.ok(extractCall.args.includes(`-o${okRoot}`));

    // Two-stage gzip tar extraction: gz -> validate tar -> tar extraction.
    const gzRoot = path.join(makeFixture(), 'pgvector');
    const gzCalls = [];
    const gzArchive = 'pgvector-v0.8.7.tar.gz';
    const gzRun = (command, args) => {
      gzCalls.push({ command, args });
      if (args[0] === 'x' && args.includes(gzArchive)) {
        const out = args.find((arg) => arg.startsWith('-o'));
        const stageDir = out.slice(2);
        fs.writeFileSync(path.join(stageDir, 'pgvector-0.8.7.tar'), 'tar');
        return { status: 0, stdout: '', stderr: '' };
      }
      if (args[0] === 'l' && args.some((arg) => arg.endsWith('pgvector-0.8.7.tar'))) {
        return {
          status: 0,
          stdout:
            'Path = pgvector-0.8.7.tar\nPath = pgvector-0.8.7/Makefile.win\nPath = pgvector-0.8.7/vector.control\n',
          stderr: '',
        };
      }
      if (args[0] === 'x' && args.some((arg) => arg.endsWith('pgvector-0.8.7.tar'))) {
        const out = args.find((arg) => arg.startsWith('-o'));
        const destDir = out.slice(2);
        fs.mkdirSync(path.join(destDir, 'pgvector-0.8.7'), { recursive: true });
        fs.writeFileSync(path.join(destDir, 'pgvector-0.8.7', 'Makefile.win'), 'mk');
        return { status: 0, stdout: '', stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'unexpected call' };
    };
    tool.extractTarGzVerified(gzArchive, gzRoot, gzRun);
    assert.ok(fs.existsSync(path.join(gzRoot, 'pgvector-0.8.7', 'Makefile.win')));
    assert.deepStrictEqual(
      fs.readdirSync(gzRoot).filter((name) => name.endsWith('.tar')),
      [],
      'the final destination must hold the source tree, not a bare .tar',
    );
    const stageCalls = gzCalls.filter((call) => call.args[0] === 'x');
    assert.strictEqual(stageCalls.length, 2, 'gzip extraction must run two 7z stages');
    assert.ok(stageCalls[0].args.includes(gzArchive));
    assert.ok(stageCalls[1].args.some((arg) => arg.endsWith('pgvector-0.8.7.tar')));
    pass('archive entries are traversal-safe; zip and two-stage gzip extraction fail closed');
  }

  // ── Group 16: Windows Node/EDB/VC runtime staging and host guard (284-02) ─
  {
    const nodeRoot = makeFixture();
    const nodeZip = 'node-v26.13.1-win-x64.zip';
    const nodeZipRun = (command, args) => {
      if (args[0] === 'l') {
        return {
          status: 0,
          stdout: `Path = ${nodeZip}\nPath = node-v26.13.1-win-x64/node.exe\n`,
          stderr: '',
        };
      }
      const dest = args.find((arg) => arg.startsWith('-o')).slice(2);
      fs.mkdirSync(path.join(dest, 'node-v26.13.1-win-x64'), { recursive: true });
      fs.writeFileSync(path.join(dest, 'node-v26.13.1-win-x64', 'node.exe'), 'node-bytes');
      return { status: 0, stdout: '', stderr: '' };
    };
    const nodeDest = tool.stageWindowsNode(nodeZip, nodeRoot, nodeZipRun);
    assert.strictEqual(
      nodeDest,
      path.join(nodeRoot, 'binaries', 'simmetric-node-x86_64-pc-windows-msvc.exe'),
    );
    assert.strictEqual(fs.readFileSync(nodeDest, 'utf8'), 'node-bytes');

    const pgRoot = makeFixture();
    const edbZip = 'postgresql-19.0-4-windows-x64-binaries.zip';
    const edbFiles = {
      'pgsql/bin/postgres.exe': 'pg',
      'pgsql/lib/libpq.dll': 'pq',
      'pgsql/share/extension/vector.control': 'ctl',
      'pgsql/include/server/postgres.h': 'h',
    };
    const edbRun = (command, args) => {
      if (args[0] === 'l') {
        return {
          status: 0,
          stdout: `Path = ${edbZip}\n${Object.keys(edbFiles)
            .map((name) => `Path = ${name}`)
            .join('\n')}\n`,
          stderr: '',
        };
      }
      const dest = args.find((arg) => arg.startsWith('-o')).slice(2);
      for (const [name, content] of Object.entries(edbFiles)) {
        const full = path.join(dest, name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
      }
      return { status: 0, stdout: '', stderr: '' };
    };
    tool.stageWindowsPostgres(edbZip, pgRoot, edbRun);
    for (const [rel, content] of Object.entries({
      'runtime/pg/bin/postgres.exe': 'pg',
      'runtime/pg/lib/libpq.dll': 'pq',
      'runtime/pg/share/extension/vector.control': 'ctl',
      'runtime/pg/include/server/postgres.h': 'h',
    })) {
      assert.strictEqual(fs.readFileSync(path.join(pgRoot, rel), 'utf8'), content, `missing ${rel}`);
    }

    const vcRoot = makeFixture();
    const redistDir = path.join(
      makeFixture(),
      'VC',
      'Redist',
      'MSVC',
      '14.44.35211',
      'x64',
      'Microsoft.VC143.CRT',
    );
    fs.mkdirSync(redistDir, { recursive: true });
    const dllContents = { 'vcruntime140.dll': 'a', 'vcruntime140_1.dll': 'b', 'msvcp140.dll': 'c' };
    for (const [name, content] of Object.entries(dllContents)) {
      fs.writeFileSync(path.join(redistDir, name), content);
    }
    const vcOut = tool.stageWindowsVcRuntime(vcRoot, () => redistDir);
    assert.strictEqual(vcOut.length, 3);
    for (const entry of vcOut) {
      assert.strictEqual(entry.version, '14.44.35211');
      const stagedFile = path.join(vcRoot, 'runtime', 'pg', 'bin', entry.file);
      assert.strictEqual(entry.sha256, tool.sha256File(stagedFile));
      assert.strictEqual(fs.readFileSync(stagedFile, 'utf8'), dllContents[entry.file]);
    }

    const partialRedist = makeFixture();
    fs.writeFileSync(path.join(partialRedist, 'vcruntime140.dll'), 'a');
    fs.writeFileSync(path.join(partialRedist, 'vcruntime140_1.dll'), 'b');
    assertThrowsMessage(() => tool.stageWindowsVcRuntime(makeFixture(), () => partialRedist), [
      'missing VC runtime DLL',
      'msvcp140.dll',
    ]);
    assertThrowsMessage(
      () => tool.resolveVcRedistDir(() => ({ status: 1, stdout: '', stderr: 'no VS' })),
      ['vswhere', 'Visual Studio'],
    );
    const installDir = makeFixture();
    const redistSuccess = path.join(
      installDir,
      'VC',
      'Redist',
      'MSVC',
      '14.44.35211',
      'x64',
      'Microsoft.VC143.CRT',
    );
    fs.mkdirSync(redistSuccess, { recursive: true });
    assert.strictEqual(
      tool.resolveVcRedistDir(() => ({ status: 0, stdout: `${installDir}\n`, stderr: '' })),
      redistSuccess,
    );

    let downloads = 0;
    assertThrowsMessage(
      () =>
        tool.payloadFor('windows-x64', makeFixture(), {
          platform: 'linux',
          download: () => {
            downloads += 1;
            return 'x';
          },
        }),
      ['windows-x64', 'win32'],
    );
    assert.strictEqual(downloads, 0, 'the host guard must run before any download');
    const cli = spawnSync(
      'node',
      [
        path.join(tool.REPO_ROOT, 'scripts', 'tauri', 'prepare-desktop.cjs'),
        '--target',
        'windows-x64',
        '--payload',
      ],
      { encoding: 'utf8', cwd: tool.REPO_ROOT },
    );
    assert.notStrictEqual(cli.status, 0);
    assert.ok(String(cli.stderr).includes('windows-x64'));
    assert.ok(String(cli.stderr).includes('win32'));
    pass('Windows Node/EDB/VC staging maps the layout; non-win32 staging fails closed before download');
  }

  // ── Group 17: pgvector command builder and fail-closed build (284-02) ────
  {
    const commands = tool.pgvectorBuildCommands({
      vcvars64: 'C:\\VS\\vcvars64.bat',
      pgRoot: 'C:\\app\\runtime\\pg',
    });
    assert.strictEqual(commands.length, 2);
    for (const command of commands) {
      assert.ok(command.includes('vcvars64.bat'));
      assert.ok(command.includes('PGROOT=C:\\app\\runtime\\pg'));
      assert.ok(command.includes('nmake /F Makefile.win'));
    }
    assert.ok(!commands[0].includes('install'), 'first step is the build, not install');
    assert.ok(commands[1].includes('nmake /F Makefile.win install'));

    assert.strictEqual(tool.windowsCmdCommand({}), 'C:\\Windows\\System32\\cmd.exe');
    assert.strictEqual(tool.windowsCmdCommand({ SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\cmd.exe');
    assert.strictEqual(tool.windowsCmdCommand({ SystemRoot: 'D:\\Win\\' }), 'D:\\Win\\System32\\cmd.exe');
    assert.strictEqual(tool.windowsCmdCommand({ ComSpec: 'C:\\Windows\\system32\\cmd.exe' }), 'C:\\Windows\\system32\\cmd.exe');

    const installDir = makeFixture();
    fs.mkdirSync(path.join(installDir, 'VC', 'Auxiliary', 'Build'), { recursive: true });
    fs.writeFileSync(path.join(installDir, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat'), '@echo off');

    const makeRunner = ({ root, makefile = true, cmdStatus = 0, install = false, calls }) =>
      (command, args, options) => {
        calls.push({ command, args, options });
        if (isWindowsCmdCommand(command)) {
          if (cmdStatus !== 0) return { status: cmdStatus, stdout: '', stderr: 'nmake fatal' };
          assert.deepStrictEqual(args.slice(0, 3), ['/d', '/s', '/c']);
          assert.strictEqual(
            options.windowsVerbatimArguments,
            true,
            'cmd.exe must receive one verbatim command argument (CR-03)',
          );
          if (install && String(args[3]).includes('install')) {
            const libDir = path.join(root, 'runtime', 'pg', 'lib');
            const extDir = path.join(root, 'runtime', 'pg', 'share', 'extension');
            fs.mkdirSync(libDir, { recursive: true });
            fs.mkdirSync(extDir, { recursive: true });
            fs.writeFileSync(path.join(libDir, 'vector.dll'), 'dll');
            fs.writeFileSync(path.join(extDir, 'vector.control'), 'control');
            fs.writeFileSync(path.join(extDir, 'vector--0.8.7.sql'), 'sql');
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'x' && args.some((arg) => String(arg).endsWith('.tar.gz'))) {
          const stageDir = args.find((arg) => arg.startsWith('-o')).slice(2);
          fs.writeFileSync(path.join(stageDir, 'pgvector-0.8.7.tar'), 'tar');
          return { status: 0, stdout: '', stderr: '' };
        }
        if (args[0] === 'l') {
          return {
            status: 0,
            stdout: `Path = pgvector-0.8.7.tar\n${
              makefile ? 'Path = pgvector-0.8.7/Makefile.win\n' : 'Path = pgvector-0.8.7/README.md\n'
            }`,
            stderr: '',
          };
        }
        if (args[0] === 'x' && args.some((arg) => String(arg).endsWith('pgvector-0.8.7.tar'))) {
          const destDir = args.find((arg) => arg.startsWith('-o')).slice(2);
          fs.mkdirSync(path.join(destDir, 'pgvector-0.8.7'), { recursive: true });
          if (makefile) {
            fs.writeFileSync(path.join(destDir, 'pgvector-0.8.7', 'Makefile.win'), 'mk');
          } else {
            fs.writeFileSync(path.join(destDir, 'pgvector-0.8.7', 'README.md'), 'readme');
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: 'unexpected' };
      };

    // Missing Makefile.win fails closed before nmake runs.
    const missingMakefileCalls = [];
    assertThrowsMessage(
      () =>
        tool.buildPgvectorWindows(
          makeFixture(),
          'pgvector-0.8.7.tar.gz',
          makeRunner({ root: makeFixture(), makefile: false, calls: missingMakefileCalls }),
          { resolveInstallPath: () => installDir },
        ),
      ['Makefile.win'],
    );
    assert.ok(
      !missingMakefileCalls.some((call) => isWindowsCmdCommand(call.command)),
      'nmake must not run when Makefile.win is absent',
    );

    // A successful nmake run without outputs fails naming the missing output.
    const missingOutputRoot = makeFixture();
    const missingOutputCalls = [];
    assertThrowsMessage(
      () =>
        tool.buildPgvectorWindows(
          missingOutputRoot,
          'pgvector-0.8.7.tar.gz',
          makeRunner({ root: missingOutputRoot, calls: missingOutputCalls }),
          { resolveInstallPath: () => installDir },
        ),
      ['vector.dll'],
    );
    assert.strictEqual(
      missingOutputCalls.filter((call) => isWindowsCmdCommand(call.command)).length,
      2,
      'both nmake steps must run before the output check',
    );

    // A non-zero nmake step fails closed.
    const failingRoot = makeFixture();
    const failingCalls = [];
    assertThrowsMessage(
      () =>
        tool.buildPgvectorWindows(
          failingRoot,
          'pgvector-0.8.7.tar.gz',
          makeRunner({ root: failingRoot, cmdStatus: 1, calls: failingCalls }),
          { resolveInstallPath: () => installDir },
        ),
      ['pgvector build failed', 'nmake fatal'],
    );

    // A successful build returns sha256 entries for vector.dll, control and SQL.
    const successRoot = makeFixture();
    const successCalls = [];
    const outputs = tool.buildPgvectorWindows(
      successRoot,
      'pgvector-0.8.7.tar.gz',
      makeRunner({ root: successRoot, install: true, calls: successCalls }),
      { resolveInstallPath: () => installDir },
    );
    assert.strictEqual(outputs.length, 3);
    for (const output of outputs) {
      assert.match(output.sha256, /^[0-9a-f]{64}$/);
      assert.ok(fs.existsSync(path.join(successRoot, output.extractedTo)));
    }
    const cmdCalls = successCalls.filter((call) => isWindowsCmdCommand(call.command));
    assert.strictEqual(cmdCalls.length, 2);
    assert.ok(cmdCalls[0].options.cwd.endsWith('pgvector-0.8.7'));
    assert.strictEqual(cmdCalls[0].options.windowsVerbatimArguments, true);
    assert.ok(cmdCalls[0].args[3].includes('vcvars64.bat'));
    assert.ok(cmdCalls[0].args[3].includes('PGROOT='));
    assert.ok(cmdCalls[1].args[3].includes('nmake /F Makefile.win install'));
    pass('pgvector command builder, Makefile.win assertion and output checks fail closed');
  }

  // ── Group 18: target-aware pnpm/sharp/prune and manifest schema (284-02) ─
  {
    assert.strictEqual(tool.pnpmCommand('win32'), 'pnpm.cmd');
    assert.strictEqual(tool.pnpmCommand('linux'), 'pnpm');
    assert.strictEqual(tool.pnpmCommand('darwin'), 'pnpm');

    // stageSharp probes the target node executable.
    const sharpRoot = makeFixture();
    fs.mkdirSync(path.join(sharpRoot, 'runtime', 'server', 'node_modules', 'sharp'), {
      recursive: true,
    });
    fs.mkdirSync(path.join(sharpRoot, 'binaries'), { recursive: true });
    const winNode = path.join(sharpRoot, 'binaries', 'simmetric-node-x86_64-pc-windows-msvc.exe');
    fs.writeFileSync(winNode, '');
    const sharpCalls = [];
    const sharpOut = tool.stageSharp(
      sharpRoot,
      (command, args, options) => {
        sharpCalls.push({ command, args, options });
        return { status: 0, stdout: 'SHARP_OK', stderr: '' };
      },
      tool.TARGETS['windows-x64'],
    );
    assert.strictEqual(sharpOut, 'SHARP_OK');
    assert.strictEqual(sharpCalls[0].command, winNode);

    // pnpm deploy on win32 goes through cmd.exe as one verbatim command
    // (Node 22+/26 refuses `pnpm.cmd` without a shell; CR-04).
    const deployRoot = makeFixture();
    const deployTo = path.join(deployRoot, 'runtime', 'server');
    const deployCalls = [];
    tool.stageRuntime(deployRoot, {
      platform: 'win32',
      target: tool.TARGETS['windows-x64'],
      entries: [{ kind: 'deploy', package: '@simmetric-chat/server', to: deployTo }],
      postDeploy: false,
      run: (command, args, options) => {
        deployCalls.push({ command, args, options });
        fs.mkdirSync(deployTo, { recursive: true });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.ok(
      isWindowsCmdCommand(deployCalls[0].command),
      `win32 pnpm deploy must run through cmd.exe, got ${deployCalls[0].command}`,
    );
    assert.deepStrictEqual(deployCalls[0].args.slice(0, 3), ['/d', '/s', '/c']);
    assert.strictEqual(deployCalls[0].options.windowsVerbatimArguments, true);
    assert.ok(
      deployCalls[0].args[3].includes(
        'pnpm --filter @simmetric-chat/server deploy --prod --node-linker=hoisted',
      ),
      deployCalls[0].args[3],
    );
    assert.ok(
      deployCalls[0].args[3].includes(`"${deployTo}"`),
      `deploy target must be quoted: ${deployCalls[0].args[3]}`,
    );

    // Linux keeps the direct pnpm argv (byte-identical behavior).
    const linuxDeployRoot = makeFixture();
    const linuxDeployTo = path.join(linuxDeployRoot, 'runtime', 'server');
    const linuxDeployCalls = [];
    tool.stageRuntime(linuxDeployRoot, {
      platform: 'linux',
      target: tool.TARGETS['linux-x64'],
      entries: [{ kind: 'deploy', package: '@simmetric-chat/server', to: linuxDeployTo }],
      postDeploy: false,
      run: (command, args, options) => {
        linuxDeployCalls.push({ command, args, options });
        fs.mkdirSync(linuxDeployTo, { recursive: true });
        return { status: 0, stdout: '', stderr: '' };
      },
    });
    assert.strictEqual(linuxDeployCalls[0].command, 'pnpm');
    assert.ok(linuxDeployCalls[0].args.includes('--node-linker=hoisted'));
    assert.strictEqual(linuxDeployCalls[0].options.windowsVerbatimArguments, undefined);

    // pruneRuntime for windows-x64 keeps win32/x64 and drops foreign payloads.
    const pruneRoot = makeFixture();
    const runtime = path.join(pruneRoot, 'runtime');
    const keep = [
      'pg/bin/postgres.exe',
      'pg/bin/vcruntime140.dll',
      'pg/bin/postgres.pdb.keep',
      'pg/lib/vector.dll',
      'pg/share/extension/vector.control',
      'server/native/rrf.node',
      'server/prisma-engine/schema-engine-windows.exe',
      'server/node_modules/@prisma/client/runtime/query_compiler_fast_bg.postgresql.js',
      'collector/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll',
      'server/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll',
      'collector/node_modules/@lancedb/lancedb/dist/index.js',
      'server/node_modules/@prisma/studio-core/dist/data/postgresjs.js',
    ];
    const drop = [
      'pg/include/server/postgres.h',
      'pg/doc/postgres.html',
      'pg/StackBuilder/stackbuilder.exe',
      'pg/bin/postgres.pdb',
      'collector/node_modules/onnxruntime-node/bin/napi-v6/darwin/x.dylib',
      'collector/node_modules/onnxruntime-node/bin/napi-v6/linux/x64/libonnxruntime.so.1',
      'collector/node_modules/@lancedb/lancedb/node_modules/@huggingface/transformers/package.json',
      'collector/node_modules/@lancedb/lancedb/node_modules/onnxruntime-node/bin/napi-v3/win32/x64/onnxruntime.dll',
      'server/node_modules/@prisma/client/runtime/query_compiler_small_bg.mysql.wasm-base64.js',
      'server/node_modules/prisma/build/query_compiler_small_bg.sqlserver.wasm',
      'server/node_modules/@prisma/studio-core/dist/ui/index.cjs',
      'server/src/a.ts',
      'server/coverage/lcov.info',
      'server/node_modules/.bin/foo',
      'server/node_modules/pkg/index.js.map',
    ];
    for (const rel of [...keep, ...drop]) {
      fs.mkdirSync(path.dirname(path.join(runtime, rel)), { recursive: true });
      fs.writeFileSync(path.join(runtime, rel), 'x');
    }
    const removedWin = tool.pruneRuntime(pruneRoot, 'windows-x64');
    assert.ok(removedWin > 0, 'Windows prune must report the removed bytes');
    for (const rel of keep) {
      assert.ok(fs.existsSync(path.join(runtime, rel)), `windows prune must keep runtime/${rel}`);
    }
    for (const rel of drop) {
      assert.ok(!fs.existsSync(path.join(runtime, rel)), `windows prune must drop runtime/${rel}`);
    }

    // Linux manifest entries gain the D-03 target identity while keys stay valid.
    const linuxManifest = tool.linuxManifest();
    assert.strictEqual(linuxManifest.os, 'linux');
    assert.strictEqual(linuxManifest.arch, 'x64');
    assert.strictEqual(linuxManifest.targetTriple, 'x86_64-unknown-linux-gnu');
    for (const entry of [...linuxManifest.artifacts, ...linuxManifest.runtimeLibs, linuxManifest.node]) {
      assert.strictEqual(entry.os, 'linux');
      assert.strictEqual(entry.arch, 'x64');
      assert.strictEqual(entry.targetTriple, 'x86_64-unknown-linux-gnu');
      assert.match(entry.sha256, /^[0-9a-f]{64}$/);
      assert.ok(entry.version);
      assert.ok(entry.extractedTo);
    }

    const winManifest = tool.windowsManifest(tool.TARGETS['windows-x64'], {
      pgvectorOutputs: [
        { artifact: 'pgvector-vector.dll', sha256: '1'.repeat(64), extractedTo: 'runtime/pg/lib/vector.dll' },
        { artifact: 'pgvector-vector.control', sha256: '2'.repeat(64), extractedTo: 'runtime/pg/share/extension/vector.control' },
        { artifact: 'pgvector-vector--0.8.7.sql', sha256: '3'.repeat(64), extractedTo: 'runtime/pg/share/extension/vector--0.8.7.sql' },
      ],
      vcDlls: [
        { file: 'vcruntime140.dll', version: '14.44.35211', sha256: '4'.repeat(64), extractedTo: 'runtime/pg/bin/vcruntime140.dll' },
        { file: 'vcruntime140_1.dll', version: '14.44.35211', sha256: '5'.repeat(64), extractedTo: 'runtime/pg/bin/vcruntime140_1.dll' },
        { file: 'msvcp140.dll', version: '14.44.35211', sha256: '6'.repeat(64), extractedTo: 'runtime/pg/bin/msvcp140.dll' },
      ],
      schemaEngine: 'runtime/server/prisma-engine/schema-engine-windows.exe',
      schemaEngineSha256: '7'.repeat(64),
      rrfNode: 'runtime/server/native/rrf.node',
      rrfNodeSha256: '8'.repeat(64),
    });
    assert.strictEqual(winManifest.os, 'windows');
    assert.strictEqual(winManifest.arch, 'x64');
    assert.strictEqual(winManifest.targetTriple, 'x86_64-pc-windows-msvc');
    for (const entry of [...winManifest.artifacts, winManifest.node]) {
      assert.strictEqual(entry.os, 'windows');
      assert.strictEqual(entry.arch, 'x64');
      assert.strictEqual(entry.targetTriple, 'x86_64-pc-windows-msvc');
      assert.match(entry.sha256, /^[0-9a-f]{64}$/);
      assert.ok(entry.version);
      assert.ok(entry.extractedTo);
    }
    const artifactIds = winManifest.artifacts.map((entry) => entry.artifact);
    for (const expectedId of [
      'node',
      'postgresql-19-windows',
      'pgvector-0.8.7-source',
      'pgvector-vector.dll',
      'pgvector-vector.control',
      'pgvector-vector--0.8.7.sql',
      'vc-runtime-vcruntime140.dll',
      'vc-runtime-vcruntime140_1.dll',
      'vc-runtime-msvcp140.dll',
      'prisma-schema-engine-windows',
      'native-rrf-node',
    ]) {
      assert.ok(artifactIds.includes(expectedId), `Windows manifest is missing ${expectedId}`);
    }
    pass('target-aware pnpm/sharp/prune and Linux/Windows manifest schema hold');
  }

  // ── Group 19: malformed, missing and non-https pins fail closed (284-01/02) ─
  {
    const win = tool.TARGETS['windows-x64'];
    const originalPins = win.pins;
    const originalNode = win.node;
    const failuresFor = (targetId) => tool.pinFailuresFor(targetId);
    try {
      // Malformed sha256 and a non-https URL are both rejected by name.
      win.pins = [
        ...originalPins,
        { id: 'bad-sha', version: '1', sha256: 'not-hex', url: 'https://example.com/a' },
        { id: 'http-url', version: '1', sha256: 'a'.repeat(64), url: 'http://example.com/b' },
      ];
      const failures = failuresFor('windows-x64');
      assert.ok(
        failures.some((line) => line.includes('bad-sha') && line.includes('64 lowercase hex')),
        `malformed sha256 pin was not rejected: ${failures.join('; ')}`,
      );
      assert.ok(
        failures.some((line) => line.includes('http-url') && line.includes('not https')),
        `non-https pin URL was not rejected: ${failures.join('; ')}`,
      );
    } finally {
      win.pins = originalPins;
    }

    try {
      // A pin with a missing sha256 and a missing/non-https URL fails named.
      win.node = { version: originalNode.version, url: 'http://example.com/node.zip' };
      const failures = failuresFor('windows-x64');
      assert.ok(
        failures.some((line) => line.includes('pin node') && line.includes('64 lowercase hex')),
        `missing node sha256 was not rejected: ${failures.join('; ')}`,
      );
      assert.ok(
        failures.some((line) => line.includes('pin node') && line.includes('not https')),
        `node non-https URL was not rejected: ${failures.join('; ')}`,
      );
    } finally {
      win.node = originalNode;
    }

    assertThrowsMessage(() => failuresFor('windows-arm64'), ['unknown target', 'windows-arm64']);

    // payloadFor checks pins before any download: a malformed pin and a missing
    // PostgreSQL pin both abort with zero download calls.
    let downloads = 0;
    const download = () => {
      downloads += 1;
      return 'archive';
    };
    try {
      win.pins = [
        ...originalPins,
        { id: 'bad-sha', version: '1', sha256: 'xyz', url: 'https://example.com/a' },
      ];
      assertThrowsMessage(
        () => tool.payloadFor('windows-x64', makeFixture(), { platform: 'win32', download }),
        ['invalid pins', 'bad-sha'],
      );
      assert.strictEqual(downloads, 0, 'malformed pins must fail before any download');
    } finally {
      win.pins = originalPins;
    }

    try {
      win.pins = originalPins.filter((pin) => pin.id !== 'postgresql-19-windows');
      assertThrowsMessage(
        () => tool.payloadFor('windows-x64', makeFixture(), { platform: 'win32', download }),
        ['pin postgresql-19-windows is missing'],
      );
      assert.strictEqual(downloads, 0, 'a missing pin must fail before any download');
    } finally {
      win.pins = originalPins;
    }
    pass('malformed, missing and non-https pins fail closed before any download');
  }

  // ── Group 20: macOS target contract (285-01) ─────────────────────────────
  {
    assert.strictEqual(tool.MACOS_NODE_VERSION, '26.13.1');
    assert.strictEqual(
      tool.MACOS_NODE_SHA256.arm64,
      'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
    );
    assert.strictEqual(
      tool.MACOS_NODE_SHA256.x64,
      '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
    );
    assert.strictEqual(
      tool.macosNodeUrl('arm64'),
      'https://nodejs.org/dist/v26.13.1/node-v26.13.1-darwin-arm64.tar.gz',
    );
    assert.strictEqual(
      tool.macosNodeUrl('x64'),
      'https://nodejs.org/dist/v26.13.1/node-v26.13.1-darwin-x64.tar.gz',
    );

    const arm = tool.TARGETS['macos-arm64'];
    const x64 = tool.TARGETS['macos-x64'];
    assert.ok(arm && x64, 'TARGETS must declare macos-arm64 and macos-x64');
    assert.strictEqual(arm.os, 'macos');
    assert.strictEqual(arm.arch, 'arm64');
    assert.strictEqual(arm.targetTriple, 'aarch64-apple-darwin');
    assert.strictEqual(arm.nodeBinaryName, 'simmetric-node-aarch64-apple-darwin');
    assert.strictEqual(arm.node.version, '26.13.1');
    assert.strictEqual(
      arm.node.sha256,
      'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
    );
    assert.strictEqual(arm.node.url, 'https://nodejs.org/dist/v26.13.1/node-v26.13.1-darwin-arm64.tar.gz');
    assert.strictEqual(arm.pgLayout.root, 'runtime/pg');
    assert.strictEqual(arm.pgLayout.bin, 'bin');
    assert.strictEqual(arm.pgLayout.share, 'share/postgresql');
    assert.strictEqual(arm.pgLayout.lib, 'lib');
    assert.strictEqual(arm.localRag, true);
    assert.deepStrictEqual(arm.pruneOnnx, ['linux', 'win32', 'darwin/x64']);

    assert.strictEqual(x64.os, 'macos');
    assert.strictEqual(x64.arch, 'x64');
    assert.strictEqual(x64.targetTriple, 'x86_64-apple-darwin');
    assert.strictEqual(x64.nodeBinaryName, 'simmetric-node-x86_64-apple-darwin');
    assert.strictEqual(
      x64.node.sha256,
      '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
    );
    assert.strictEqual(x64.pgLayout.share, 'share/postgresql');
    assert.strictEqual(x64.localRag, false);
    assert.deepStrictEqual(x64.pruneOnnx, ['linux', 'win32', 'darwin/arm64']);

    const macPins = Object.fromEntries(tool.MACOS_PINS.map((pin) => [pin.id, pin]));
    assert.strictEqual(tool.MACOS_PINS.length, 2);
    assert.strictEqual(
      macPins['postgresql-19-macos'].version,
      '19.0-3',
    );
    assert.strictEqual(
      macPins['postgresql-19-macos'].sha256,
      '502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b',
    );
    assert.strictEqual(
      macPins['postgresql-19-macos'].url,
      'https://get.enterprisedb.com/postgresql/postgresql-19.0-3-osx-binaries.zip',
    );
    assert.strictEqual(
      macPins['pgvector-0.8.7-source'].sha256,
      'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
    );
    assert.strictEqual(
      macPins['pgvector-0.8.7-source'].url,
      'https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz',
    );
    assert.deepStrictEqual(tool.pinFailuresFor('macos-arm64'), []);
    assert.deepStrictEqual(tool.pinFailuresFor('macos-x64'), []);

    assert.strictEqual(tool.hostTargetFor('linux', 'x64'), 'linux-x64');
    assert.strictEqual(tool.hostTargetFor('win32', 'x64'), 'windows-x64');
    assert.strictEqual(tool.hostTargetFor('darwin', 'arm64'), 'macos-arm64');
    assert.strictEqual(tool.hostTargetFor('darwin', 'x64'), 'macos-x64');
    assertThrowsMessage(() => tool.hostTargetFor('darwin', 'ia32'), [
      'unsupported darwin architecture',
      'ia32',
    ]);
    assertThrowsMessage(() => tool.hostTargetFor('freebsd', 'x64'), [
      'unsupported host platform',
      'freebsd',
    ]);
    assert.strictEqual(
      tool.resolveTarget([], { platform: 'darwin', arch: 'arm64' }).id,
      'macos-arm64',
    );
    assert.strictEqual(
      tool.resolveTarget([], { platform: 'darwin', arch: 'x64' }).id,
      'macos-x64',
    );
    assertThrowsMessage(() => tool.parseArgs(['--target', 'macos-arm64', '--spike']), [
      '--spike',
      'Linux',
    ]);
    assert.deepStrictEqual(tool.parseArgs(['--check', '--target', 'macos-arm64']), {
      mode: 'check',
      targetId: 'macos-arm64',
    });

    const script = path.join(tool.REPO_ROOT, 'scripts', 'tauri', 'prepare-desktop.cjs');
    const armCheck = spawnSync('node', [script, '--target', 'macos-arm64', '--check'], {
      encoding: 'utf8',
      cwd: tool.REPO_ROOT,
    });
    assert.strictEqual(armCheck.status, 0, armCheck.stderr);
    for (const needle of [
      'aarch64-apple-darwin',
      'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
      '502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b',
      'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
      'external-bin simmetric-node-aarch64-apple-darwin',
      'TAURI_PREPARE_DESKTOP_CHECK_OK',
    ]) {
      assert.ok(armCheck.stdout.includes(needle), `macos-arm64 --check output is missing ${needle}`);
    }

    const x64Check = spawnSync('node', [script, '--target', 'macos-x64', '--check'], {
      encoding: 'utf8',
      cwd: tool.REPO_ROOT,
    });
    assert.strictEqual(x64Check.status, 0, x64Check.stderr);
    for (const needle of [
      'x86_64-apple-darwin',
      '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
      'TAURI_PREPARE_DESKTOP_CHECK_OK',
    ]) {
      assert.ok(x64Check.stdout.includes(needle), `macos-x64 --check output is missing ${needle}`);
    }

    const unknownMac = spawnSync('node', [script, '--target', 'macos-unknown', '--check'], {
      encoding: 'utf8',
      cwd: tool.REPO_ROOT,
    });
    assert.notStrictEqual(unknownMac.status, 0, 'an unknown macOS target must exit non-zero');
    assert.ok(
      `${unknownMac.stderr || ''}${unknownMac.stdout || ''}`.includes('unknown target'),
      `unknown macOS target error must name the failure, got: ${unknownMac.stderr}`,
    );

    // Tauri overlay, ATS Info.plist and entitlements carry the exact keys.
    const overlay = JSON.parse(
      fs.readFileSync(path.join(tool.REPO_ROOT, 'src-tauri', 'tauri.macos.conf.json'), 'utf8'),
    );
    assert.deepStrictEqual(overlay.bundle.targets, ['dmg', 'app']);
    assert.strictEqual(overlay.bundle.macOS.minimumSystemVersion, '14.0');
    assert.strictEqual(overlay.bundle.macOS.hardenedRuntime, true);
    assert.strictEqual(overlay.bundle.macOS.entitlements, './Entitlements.plist');
    assert.strictEqual(overlay.bundle.macOS.infoPlist, './Info.plist');
    assert.strictEqual(overlay.bundle.macOS.signingIdentity, null);
    assert.strictEqual(overlay.bundle.resources['runtime/MANIFEST.json'], 'MANIFEST.json');
    const infoPlist = fs.readFileSync(path.join(tool.REPO_ROOT, 'src-tauri', 'Info.plist'), 'utf8');
    assert.ok(infoPlist.includes('NSAppTransportSecurity'));
    assert.ok(infoPlist.includes('NSAllowsLocalNetworking'));
    const entitlements = fs.readFileSync(
      path.join(tool.REPO_ROOT, 'src-tauri', 'Entitlements.plist'),
      'utf8',
    );
    for (const key of [
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
    ]) {
      assert.ok(entitlements.includes(key), `Entitlements.plist is missing ${key}`);
    }
    pass('macOS target descriptors, pins, host mapping, --check and Tauri overlay files hold');
  }

  // ── Group 21: macOS staging (285-01) ─────────────────────────────────────
  {
    const macho = Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00, 0x00, 0x00]);
    const writeFileDeep = (root, rel, content) => {
      const full = path.join(root, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
      return full;
    };

    // extractZipUnixVerified: list -> validate -> unzip -q; traversal and errors fail closed.
    {
      const dest = path.join(makeFixture(), 'dest');
      const calls = [];
      const run = (command, args) => {
        calls.push({ command, args });
        if (args[0] === '-Z1') {
          return { status: 0, stdout: 'a/b.txt\nc/d.txt\n', stderr: '' };
        }
        assert.deepStrictEqual(args, ['-q', 'archive.zip', '-d', dest]);
        writeFileDeep(dest, 'a/b.txt', 'x');
        return { status: 0, stdout: '', stderr: '' };
      };
      const entries = tool.extractZipUnixVerified('archive.zip', dest, run);
      assert.deepStrictEqual(entries, ['a/b.txt', 'c/d.txt']);
      assert.deepStrictEqual(calls[0], { command: 'unzip', args: ['-Z1', 'archive.zip'] });
      assert.deepStrictEqual(calls[1], { command: 'unzip', args: ['-q', 'archive.zip', '-d', dest] });
      assert.ok(fs.existsSync(path.join(dest, 'a', 'b.txt')));

      const badDest = path.join(makeFixture(), 'dest');
      const badCalls = [];
      assertThrowsMessage(
        () =>
          tool.extractZipUnixVerified('archive.zip', badDest, (command, args) => {
            badCalls.push({ command, args });
            return { status: 0, stdout: 'safe.txt\n../evil.txt\n', stderr: '' };
          }),
        ['unsafe archive entry', '../evil.txt'],
      );
      assert.strictEqual(badCalls.length, 1, 'traversal must abort before extraction');
      assert.strictEqual(fs.existsSync(badDest), false);

      assertThrowsMessage(
        () =>
          tool.extractZipUnixVerified('archive.zip', path.join(makeFixture(), 'd'), () => ({
            status: 2,
            stdout: '',
            stderr: 'boom',
          })),
        ['unzip listing failed', 'boom'],
      );
    }

    // extractTarGzUnixVerified: tar -tzf -> validate -> tar -xzf -C dest.
    {
      const dest = path.join(makeFixture(), 'dest');
      const calls = [];
      const run = (command, args) => {
        calls.push({ command, args });
        if (args[0] === '-tzf') {
          return { status: 0, stdout: 'pgvector-0.8.7/Makefile\n', stderr: '' };
        }
        assert.deepStrictEqual(args, ['-xzf', 'src.tar.gz', '-C', dest]);
        writeFileDeep(dest, 'pgvector-0.8.7/Makefile', 'mk');
        return { status: 0, stdout: '', stderr: '' };
      };
      const entries = tool.extractTarGzUnixVerified('src.tar.gz', dest, run);
      assert.deepStrictEqual(entries, ['pgvector-0.8.7/Makefile']);
      assert.deepStrictEqual(calls[0], { command: 'tar', args: ['-tzf', 'src.tar.gz'] });
      assert.deepStrictEqual(calls[1], { command: 'tar', args: ['-xzf', 'src.tar.gz', '-C', dest] });
      assert.ok(fs.existsSync(path.join(dest, 'pgvector-0.8.7', 'Makefile')));

      const badCalls = [];
      assertThrowsMessage(
        () =>
          tool.extractTarGzUnixVerified('src.tar.gz', path.join(makeFixture(), 'd'), (c, args) => {
            badCalls.push({ c, args });
            return { status: 0, stdout: '/etc/passwd\n', stderr: '' };
          }),
        ['unsafe archive entry', '/etc/passwd'],
      );
      assert.strictEqual(badCalls.length, 1);
    }

    // stageMacosNode: official darwin tarball -> binaries/simmetric-node-<triple>.
    for (const [arch, binaryName] of [
      ['arm64', 'simmetric-node-aarch64-apple-darwin'],
      ['x64', 'simmetric-node-x86_64-apple-darwin'],
    ]) {
      const root = makeFixture();
      const topDir = `node-v26.13.1-darwin-${arch}`;
      const run = (command, args) => {
        if (args[0] === '-tzf') {
          return { status: 0, stdout: `${topDir}/bin/node\n`, stderr: '' };
        }
        const dest = args[args.indexOf('-C') + 1];
        writeFileDeep(dest, `${topDir}/bin/node`, 'node-bytes');
        return { status: 0, stdout: '', stderr: '' };
      };
      const dest = tool.stageMacosNode('node.tar.gz', root, run, {
        target: tool.TARGETS[`macos-${arch}`],
      });
      assert.strictEqual(dest, path.join(root, 'binaries', binaryName));
      assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'node-bytes');
      assert.strictEqual(fs.statSync(dest).mode & 0o111, 0o111);
    }
    {
      const root = makeFixture();
      const run = (command, args) => {
        if (args[0] === '-tzf') return { status: 0, stdout: 'other/file\n', stderr: '' };
        const dest = args[args.indexOf('-C') + 1];
        writeFileDeep(dest, 'other/file', 'x');
        return { status: 0, stdout: '', stderr: '' };
      };
      assertThrowsMessage(() => tool.stageMacosNode('node.tar.gz', root, run), [
        'node-v26.13.1-darwin-arm64/bin/node',
      ]);
    }

    // stageMacosPostgres: EDB layout, license files, lipo+codesign for Mach-O only.
    const makePostgresRun = (root, options = {}) => {
      const calls = [];
      const files = {
        'pgsql/bin/postgres': macho,
        'pgsql/bin/initdb': macho,
        'pgsql/lib/libpq.5.dylib': macho,
        'pgsql/lib/postgresql/vector.dylib': macho,
        'pgsql/share/postgresql/postgres.bki': 'bki',
        'pgsql/share/postgresql/extension/vector.control': 'control',
        'pgsql/include/server/postgres.h': 'header',
        'pgsql/server_license.txt': 'license',
        'pgsql/commandlinetools_3rd_party_licenses.txt': 'third-party',
      };
      const run = (command, args) => {
        calls.push({ command, args });
        if (command === 'unzip' && args[0] === '-Z1') {
          return { status: 0, stdout: `${Object.keys(files).join('\n')}\n`, stderr: '' };
        }
        if (command === 'unzip' && args[0] === '-q') {
          const dest = args[args.indexOf('-d') + 1];
          for (const [rel, content] of Object.entries(files)) writeFileDeep(dest, rel, content);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (command === 'lipo') {
          if (options.lipoStatus) return { status: options.lipoStatus, stdout: '', stderr: 'lipo boom' };
          const output = args[args.indexOf('-output') + 1];
          fs.writeFileSync(output, macho);
          return { status: 0, stdout: '', stderr: '' };
        }
        if (command === 'codesign') {
          if (options.codesignStatus) {
            return { status: options.codesignStatus, stdout: '', stderr: 'codesign boom' };
          }
          return { status: 0, stdout: '', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: `unexpected ${command} ${args.join(' ')}` };
      };
      return { calls, run };
    };

    {
      const root = makeFixture();
      const { calls, run } = makePostgresRun(root);
      tool.stageMacosPostgres('postgresql-19.0-3-osx-binaries.zip', root, run, {
        target: tool.TARGETS['macos-arm64'],
      });
      for (const [rel, expected] of Object.entries({
        'runtime/pg/bin/postgres': macho,
        'runtime/pg/lib/libpq.5.dylib': macho,
        'runtime/pg/share/postgresql/postgres.bki': 'bki',
        'runtime/pg/share/postgresql/extension/vector.control': 'control',
        'runtime/pg/include/server/postgres.h': 'header',
        'runtime/pg/server_license.txt': 'license',
        'runtime/pg/commandlinetools_3rd_party_licenses.txt': 'third-party',
      })) {
        assert.ok(fs.existsSync(path.join(root, rel)), `staging is missing ${rel}`);
        assert.deepStrictEqual(fs.readFileSync(path.join(root, rel)), Buffer.from(expected));
      }
      assert.strictEqual(
        fs.existsSync(path.join(root, 'runtime/pg/share/postgresql/postgresql')),
        false,
        'share must not be nested under share/postgresql',
      );
      const lipoCalls = calls.filter((call) => call.command === 'lipo');
      const machoFiles = [
        'postgres',
        'initdb',
        'libpq.5.dylib',
        'vector.dylib',
      ];
      assert.strictEqual(lipoCalls.length, machoFiles.length);
      for (const call of lipoCalls) {
        assert.deepStrictEqual(call.args.slice(0, 2), ['-thin', 'arm64']);
        assert.ok(call.args.includes('-output'));
      }
      const codesignCalls = calls.filter((call) => call.command === 'codesign');
      assert.strictEqual(codesignCalls.length, machoFiles.length);
      for (const call of codesignCalls) {
        assert.deepStrictEqual(call.args.slice(0, 3), ['--force', '--sign', '-']);
      }
      const orders = calls.filter((c) => c.command === 'lipo' || c.command === 'codesign');
      for (let i = 0; i < orders.length; i += 2) {
        assert.strictEqual(orders[i].command, 'lipo');
        assert.strictEqual(orders[i + 1].command, 'codesign');
        assert.strictEqual(orders[i].args[2], orders[i + 1].args[3]);
      }
    }
    {
      // CI 52609208431: macos-x64 thinned with `lipo -thin x64` (unknown arch).
      const root = makeFixture();
      const { calls, run } = makePostgresRun(root);
      tool.stageMacosPostgres('postgresql-19.0-3-osx-binaries.zip', root, run, {
        target: tool.TARGETS['macos-x64'],
      });
      const x64Lipo = calls.filter((call) => call.command === 'lipo');
      assert.ok(x64Lipo.length > 0, 'macos-x64 staging must thin Mach-O files');
      for (const call of x64Lipo) {
        assert.deepStrictEqual(call.args.slice(0, 2), ['-thin', 'x86_64']);
      }
    }
    {
      const root = makeFixture();
      const { run } = makePostgresRun(root, { lipoStatus: 1 });
      assertThrowsMessage(
        () =>
          tool.stageMacosPostgres('edb.zip', root, run, {
            target: tool.TARGETS['macos-arm64'],
          }),
        ['lipo -thin arm64 failed', 'lipo boom'],
      );
    }
    {
      const root = makeFixture();
      const { run } = makePostgresRun(root, { codesignStatus: 1 });
      assertThrowsMessage(
        () =>
          tool.stageMacosPostgres('edb.zip', root, run, {
            target: tool.TARGETS['macos-arm64'],
          }),
        ['codesign --force --sign - failed', 'codesign boom'],
      );
    }

    // pgvector command builder and PGXS build.
    {
      const commands = tool.pgvectorBuildCommandsMacos('/app', '/app/pgvector-0.8.7');
      assert.strictEqual(commands.length, 2);
      assert.strictEqual(commands[0], 'make -C /app/pgvector-0.8.7 PG_CONFIG=/app/runtime/pg/bin/pg_config');
      assert.strictEqual(
        commands[1],
        'make -C /app/pgvector-0.8.7 PG_CONFIG=/app/runtime/pg/bin/pg_config install',
      );

      const makePgvectorRun = (root, { installOutputs = ['dylib', 'control', 'sql'], makeStatus = 0 } = {}) => {
        const makeCalls = [];
        const run = (command, args) => {
          // EDB pg_config reports universal CFLAGS; the build pins one slice.
          if (command.endsWith('pg_config') && args[0] === '--cflags') {
            return {
              status: 0,
              stdout: '-Wall -mmacosx-version-min=14 -arch x86_64 -arch arm64 -O2\n',
              stderr: '',
            };
          }
          if (command === 'tar' && args[0] === '-tzf') {
            return { status: 0, stdout: 'pgvector-0.8.7/Makefile\n', stderr: '' };
          }
          if (command === 'tar' && args[0] === '-xzf') {
            const dest = args[args.indexOf('-C') + 1];
            writeFileDeep(dest, 'pgvector-0.8.7/Makefile', 'mk');
            return { status: 0, stdout: '', stderr: '' };
          }
          if (command === 'make') {
            makeCalls.push({ command, args });
            if (makeStatus !== 0) return { status: makeStatus, stdout: '', stderr: 'make boom' };
            if (args.includes('install')) {
              if (installOutputs.includes('dylib')) {
                writeFileDeep(root, 'runtime/pg/lib/postgresql/vector.dylib', 'dylib');
              }
              if (installOutputs.includes('control')) {
                writeFileDeep(root, 'runtime/pg/share/postgresql/extension/vector.control', 'control');
              }
              if (installOutputs.includes('sql')) {
                writeFileDeep(root, 'runtime/pg/share/postgresql/extension/vector--0.8.7.sql', 'sql');
              }
            }
            return { status: 0, stdout: '', stderr: '' };
          }
          return { status: 1, stdout: '', stderr: 'unexpected' };
        };
        return { makeCalls, run };
      };

      const okRoot = makeFixture();
      const ok = makePgvectorRun(okRoot);
      const outputs = tool.buildPgvectorMacos(okRoot, 'pgvector-0.8.7.tar.gz', ok.run, {
        target: tool.TARGETS['macos-arm64'],
      });
      assert.strictEqual(outputs.length, 3);
      const byArtifact = Object.fromEntries(outputs.map((entry) => [entry.artifact, entry]));
      assert.strictEqual(
        byArtifact['pgvector-vector.dylib'].extractedTo,
        'runtime/pg/lib/postgresql/vector.dylib',
      );
      assert.strictEqual(
        byArtifact['pgvector-vector.control'].extractedTo,
        'runtime/pg/share/postgresql/extension/vector.control',
      );
      assert.strictEqual(
        byArtifact['pgvector-vector--0.8.7.sql'].extractedTo,
        'runtime/pg/share/postgresql/extension/vector--0.8.7.sql',
      );
      for (const output of outputs) {
        assert.match(output.sha256, /^[0-9a-f]{64}$/);
      }
      assert.strictEqual(ok.makeCalls.length, 2);
      assert.ok(ok.makeCalls[1].args.includes('install'));
      // CI 52609208431: the universal EDB CFLAGS must be pinned to the target
      // arch (the thinned bundle loader only carries that slice).
      const armCflags = ok.makeCalls[0].args.find((arg) => arg.startsWith('CFLAGS='));
      assert.strictEqual(
        armCflags,
        'CFLAGS=-Wall -mmacosx-version-min=14 -O2 -arch arm64',
        'macOS arm64 build must pass single-arch CFLAGS to make',
      );
      assert.strictEqual(
        tool.macosPgCflagsForArch('-mmacosx-version-min=14 -arch x86_64 -arch arm64 -O2', 'x64'),
        '-mmacosx-version-min=14 -O2 -arch x86_64',
      );
      assert.strictEqual(tool.machoArchName('x64'), 'x86_64');
      assert.strictEqual(tool.machoArchName('arm64'), 'arm64');
      // macos-x64 target: same single-arch pin, x86_64 Mach-O name.
      const x64Root = makeFixture();
      const x64Run = makePgvectorRun(x64Root);
      tool.buildPgvectorMacos(x64Root, 'pgvector-0.8.7.tar.gz', x64Run.run, {
        target: tool.TARGETS['macos-x64'],
      });
      const x64Cflags = x64Run.makeCalls[0].args.find((arg) => arg.startsWith('CFLAGS='));
      assert.strictEqual(x64Cflags, 'CFLAGS=-Wall -mmacosx-version-min=14 -O2 -arch x86_64');

      const missingDylibRoot = makeFixture();
      assertThrowsMessage(
        () =>
          tool.buildPgvectorMacos(
            missingDylibRoot,
            'pgvector-0.8.7.tar.gz',
            makePgvectorRun(missingDylibRoot, { installOutputs: ['control', 'sql'] }).run,
            { target: tool.TARGETS['macos-arm64'] },
          ),
        ['did not produce', 'vector.dylib'],
      );
      const missingControlRoot = makeFixture();
      assertThrowsMessage(
        () =>
          tool.buildPgvectorMacos(
            missingControlRoot,
            'pgvector-0.8.7.tar.gz',
            makePgvectorRun(missingControlRoot, { installOutputs: ['dylib', 'sql'] }).run,
            { target: tool.TARGETS['macos-arm64'] },
          ),
        ['did not produce', 'vector.control'],
      );
      const failingRoot = makeFixture();
      assertThrowsMessage(
        () =>
          tool.buildPgvectorMacos(
            failingRoot,
            'pgvector-0.8.7.tar.gz',
            makePgvectorRun(failingRoot, { makeStatus: 1 }).run,
            { target: tool.TARGETS['macos-arm64'] },
          ),
        ['pgvector build failed', 'make boom'],
      );
    }

    // macosManifest: six-field identity, arch-aware artifacts, localRag/limitations.
    {
      const pgvectorOutputs = [
        {
          artifact: 'pgvector-vector.dylib',
          sha256: '1'.repeat(64),
          extractedTo: 'runtime/pg/lib/postgresql/vector.dylib',
        },
      ];
      const arm = tool.macosManifest(tool.TARGETS['macos-arm64'], {
        pgvectorOutputs,
        schemaEngine: 'runtime/server/prisma-engine/schema-engine-darwin-arm64',
        schemaEngineSha256: '7'.repeat(64),
        rrfNode: 'runtime/server/native/rrf.node',
        rrfNodeSha256: '8'.repeat(64),
      });
      assert.strictEqual(arm.os, 'macos');
      assert.strictEqual(arm.arch, 'arm64');
      assert.strictEqual(arm.targetTriple, 'aarch64-apple-darwin');
      assert.strictEqual(arm.localRag, true);
      assert.deepStrictEqual(arm.limitations, []);
      for (const entry of [...arm.artifacts, arm.node]) {
        assert.strictEqual(entry.os, 'macos');
        assert.strictEqual(entry.arch, 'arm64');
        assert.strictEqual(entry.targetTriple, 'aarch64-apple-darwin');
        assert.match(entry.sha256, /^[0-9a-f]{64}$/);
        assert.ok(entry.version);
        assert.ok(entry.extractedTo);
      }
      const armIds = arm.artifacts.map((entry) => entry.artifact);
      for (const expectedId of [
        'node',
        'postgresql-19-macos',
        'pgvector-0.8.7-source',
        'pgvector-vector.dylib',
        'prisma-schema-engine-darwin-arm64',
        'native-rrf-node',
        'sharp-darwin-arm64',
        'onnxruntime-node-darwin-arm64',
        'lancedb-darwin-arm64',
      ]) {
        assert.ok(armIds.includes(expectedId), `macOS arm64 manifest is missing ${expectedId}`);
      }
      const lancedbArtifact = arm.artifacts.find(
        (entry) => entry.artifact === 'lancedb-darwin-arm64',
      );
      assert.strictEqual(
        lancedbArtifact.extractedTo,
        'collector/node_modules/@lancedb/lancedb-darwin-arm64/package.json',
        'lancedb is deployed with the collector, so its platform package lives under collector/node_modules',
      );

      const x64 = tool.macosManifest(tool.TARGETS['macos-x64'], {
        schemaEngine: 'runtime/server/prisma-engine/schema-engine-darwin',
        schemaEngineSha256: '7'.repeat(64),
        rrfNode: 'runtime/server/native/rrf.node',
        rrfNodeSha256: '8'.repeat(64),
      });
      assert.strictEqual(x64.os, 'macos');
      assert.strictEqual(x64.arch, 'x64');
      assert.strictEqual(x64.targetTriple, 'x86_64-apple-darwin');
      assert.strictEqual(x64.localRag, false);
      assert.deepStrictEqual(x64.limitations, [
        'local-onnx-embeddings-unavailable',
        'local-lancedb-unavailable',
      ]);
      const x64Ids = x64.artifacts.map((entry) => entry.artifact);
      assert.ok(x64Ids.includes('prisma-schema-engine-darwin'));
      assert.ok(x64Ids.includes('sharp-darwin-x64'));
      assert.ok(!x64Ids.some((id) => id.includes('onnxruntime-node') || id.includes('lancedb')));
    }

    // pruneRuntime macOS: keeps vector.dylib + licenses, drops build inputs and foreign ONNX.
    {
      const sharedKeep = [
        'pg/lib/postgresql/vector.dylib',
        'pg/lib/postgresql/plpgsql.dylib',
        'pg/lib/postgresql/dict_snowball.dylib',
        'pg/lib/libpq.5.dylib',
        'pg/server_license.txt',
        'pg/commandlinetools_3rd_party_licenses.txt',
        'server/native/rrf.node',
        'server/node_modules/bare-fs/index.js',
      ];
      const sharedDrop = [
        'pg/include/server/postgres.h',
        'pg/doc/postgres.html',
        'pg/stackbuilder.app/Contents/Info.plist',
        'pg/bin/pg_config',
        'pg/lib/postgresql/pgxs/src/makefiles/pgxs.mk',
        'pg/lib/libpgcommon.a',
        'pg/lib/postgresql/btree_gin.dylib',
        'server/node_modules/fsevents/fsevents.node',
        'server/node_modules/bare-fs/prebuilds/ios-arm64/bare-fs.bare',
        'server/node_modules/bare-url/prebuilds/darwin-arm64/bare-url.bare',
        'collector/node_modules/bare-buffer/prebuilds/darwin-x64/bare-buffer.bare',
      ];
      for (const [arch, keepOnnx, dropOnnx] of [
        ['arm64', 'darwin/arm64/onnxruntime_binding.node', 'darwin/x64/onnxruntime_binding.node'],
        ['x64', null, 'darwin/arm64/onnxruntime_binding.node'],
      ]) {
        const root = makeFixture();
        const runtime = path.join(root, 'runtime');
        const keep = [...sharedKeep];
        const drop = [...sharedDrop];
        if (keepOnnx) keep.push(`collector/node_modules/onnxruntime-node/bin/napi-v6/${keepOnnx}`);
        drop.push(`collector/node_modules/onnxruntime-node/bin/napi-v6/${dropOnnx}`);
        drop.push('collector/node_modules/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node');
        drop.push('collector/node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node');
        for (const rel of [...keep, ...drop]) {
          writeFileDeep(runtime, rel, 'x');
        }
        const removed = tool.pruneRuntime(root, `macos-${arch}`);
        assert.ok(removed > 0, `macos-${arch} prune must report removed bytes`);
        for (const rel of keep) {
          assert.ok(fs.existsSync(path.join(runtime, rel)), `macos-${arch} prune must keep runtime/${rel}`);
        }
        for (const rel of drop) {
          assert.ok(!fs.existsSync(path.join(runtime, rel)), `macos-${arch} prune must drop runtime/${rel}`);
        }
        if (arch === 'x64') {
          assert.strictEqual(
            fs.existsSync(
              path.join(runtime, 'collector/node_modules/onnxruntime-node/bin/napi-v6/darwin'),
            ),
            false,
            'empty darwin dir must be removed on macos-x64',
          );
        }
      }
    }

    // Host guard and tampered pins fail closed before any download or write.
    {
      let downloads = 0;
      const download = () => {
        downloads += 1;
        return 'archive';
      };
      assertThrowsMessage(
        () => tool.payloadFor('macos-arm64', makeFixture(), { platform: 'linux', download }),
        ['macos-arm64', 'darwin', 'linux'],
      );
      assert.strictEqual(downloads, 0);

      const arm = tool.TARGETS['macos-arm64'];
      const originalPins = arm.pins;
      try {
        arm.pins = [
          ...originalPins,
          { id: 'bad-sha', version: '1', sha256: 'xyz', url: 'https://example.com/a' },
        ];
        const root = makeFixture();
        assertThrowsMessage(
          () => tool.payloadFor('macos-arm64', root, { platform: 'darwin', download }),
          ['invalid pins', 'bad-sha'],
        );
        assert.strictEqual(downloads, 0, 'malformed pins must fail before any download');
        assert.strictEqual(fs.existsSync(path.join(root, 'runtime')), false);
        assert.strictEqual(fs.existsSync(path.join(root, 'binaries')), false);
      } finally {
        arm.pins = originalPins;
      }
      try {
        arm.pins = originalPins.filter((pin) => pin.id !== 'postgresql-19-macos');
        assertThrowsMessage(
          () => tool.payloadFor('macos-arm64', makeFixture(), { platform: 'darwin', download }),
          ['pin postgresql-19-macos is missing'],
        );
        assert.strictEqual(downloads, 0, 'a missing pin must fail before any download');
      } finally {
        arm.pins = originalPins;
      }
      assertThrowsMessage(() => tool.payloadMacos('linux-x64', makeFixture(), { platform: 'darwin' }), [
        'requires a macos target',
      ]);
    }
    pass('macOS extraction, EDB staging/thinning, pgvector build, manifest, prune and guards hold');
  }

  // ── Group 22: models staging on a target without local RAG (macos-x64) ──
  {
    // macos-x64 has localRag: false and no onnxruntime-node darwin/x64
    // binding: resolveModels must not run the transformers pipeline and must
    // stage only the explicit no-local-RAG manifest.
    const root = makeFixture();
    const dest = path.join(root, 'runtime', 'models');
    fs.mkdirSync(path.join(dest, 'Xenova', 'all-MiniLM-L6-v2'), { recursive: true });
    fs.writeFileSync(path.join(dest, 'Xenova', 'all-MiniLM-L6-v2', 'config.json'), '{}');

    const manifest = tool.resolveModels(dest, tool.TARGETS['macos-x64']);
    assert.strictEqual(manifest.localRag, false);
    assert.deepStrictEqual(manifest.models, []);
    assert.deepStrictEqual(manifest.files, {});
    assert.ok(
      manifest.limitations.includes('local-onnx-embeddings-unavailable'),
      'macos-x64 models manifest must record the local ONNX limitation',
    );
    assert.ok(
      manifest.limitations.includes('local-lancedb-unavailable'),
      'macos-x64 models manifest must record the LanceDB limitation',
    );
    assert.deepStrictEqual(
      fs.readdirSync(dest),
      ['MANIFEST.json'],
      'macos-x64 must replace any stale cache with the no-local-RAG manifest only',
    );
    assert.deepStrictEqual(
      JSON.parse(fs.readFileSync(path.join(dest, 'MANIFEST.json'), 'utf8')),
      manifest,
    );

    // Local-RAG targets keep the manifest-verify path unchanged: an existing
    // manifest is verified offline and returned.
    const linuxRoot = makeFixture();
    const linuxDest = path.join(linuxRoot, 'runtime', 'models');
    fs.mkdirSync(linuxDest, { recursive: true });
    const existing = { models: [], files: {} };
    fs.writeFileSync(path.join(linuxDest, 'MANIFEST.json'), JSON.stringify(existing));
    assert.deepStrictEqual(tool.resolveModels(linuxDest, tool.TARGETS['linux-x64']), existing);
    pass('resolveModels on macos-x64 stages only the no-local-RAG manifest and skips the pipeline');
  }

  {
    // stageRuntime forwards the resolved target to the models hook.
    const root = makeFixture();
    const calls = [];
    tool.stageRuntime(root, {
      target: tool.TARGETS['macos-x64'],
      entries: [{ kind: 'models', to: path.join(root, 'runtime', 'models') }],
      seed: false,
      postDeploy: false,
      models: (to, target) => calls.push({ to, target }),
    });
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].target, tool.TARGETS['macos-x64']);
    pass('stageRuntime passes the target descriptor to the models hook');
  }

  console.log('\ntauri-prepare-desktop self-test: OK');
} finally {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertThrowsTool(fn, needles = ['missing runtime input', 'native/rrf.node', 'pnpm --filter @simmetric-chat/wasm-core-node build']) {
  assertThrowsMessage(fn, needles);
}
