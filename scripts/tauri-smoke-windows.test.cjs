#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Host-independent tests for scripts/tauri/smoke-desktop-windows.cjs (DESK-02,
 * D-12, D-14, Pitfall 16). The harness itself runs on a Windows runner; these
 * checks pin its pure contracts on any host:
 *
 *   - liveness through process.kill(pid, 0), never /proc;
 *   - runtime.json decoding with optional/empty pgSocketDir;
 *   - silent NSIS installer arguments (/D= last);
 *   - fail-closed arg parsing and the --self-test mode;
 *   - loopback-only PostgreSQL argument builders that never carry a secret.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const harnessPath = path.join(__dirname, 'tauri', 'smoke-desktop-windows.cjs');
const harness = require(harnessPath);

const fixtures = [];

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-smoke-windows-'));
  fixtures.push(dir);
  return dir;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

(async () => {
try {
  // ── liveness: process.kill(pid, 0), never /proc ─────────────────────────
  {
    assert.strictEqual(harness.isAlive(process.pid), true, 'current process must be alive');
    assert.strictEqual(harness.isAlive(0), false, 'pid 0 must not be reported alive');
    assert.strictEqual(harness.isAlive(-5), false, 'negative pid must not be reported alive');

    const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    assert.ok(Number.isInteger(dead.pid) && dead.pid > 0, 'spawnSync did not expose a pid');
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && harness.isAlive(dead.pid)) sleepSync(50);
    assert.strictEqual(harness.isAlive(dead.pid), false, 'exited child still reported alive');

    const source = fs.readFileSync(harnessPath, 'utf8');
    assert.ok(!source.includes("readFileSync(`/proc/"), 'harness must not read /proc');
    assert.ok(source.includes('process.kill(pid, 0)'), 'liveness must use process.kill(pid, 0)');
    console.log('PASS isAlive uses process.kill(pid, 0), never /proc');
  }

  // ── runtime.json: optional/empty pgSocketDir, ports required ─────────────
  {
    const base = {
      pgPort: 5433,
      apiPort: 3001,
      collectorPort: 3002,
      nitroPort: 3000,
      pgdata: 'C:\\Users\\runneradmin\\AppData\\Roaming\\simmetric-chat\\pgdata',
      nonce: 'nonce-value',
      pids: [101, 102, 103],
    };
    const absent = harness.decodeRuntimeManifest(JSON.stringify(base));
    assert.strictEqual(absent.nitroPort, 3000, 'nitroPort not decoded');
    assert.strictEqual(absent.pgSocketDir, undefined, 'absent pgSocketDir must stay absent');

    const empty = harness.decodeRuntimeManifest(JSON.stringify({ ...base, pgSocketDir: '' }));
    assert.strictEqual(empty.pgSocketDir, '', 'empty pgSocketDir must be accepted');

    for (const [label, payload] of [
      ['malformed JSON', '{not-json'],
      ['missing ports', JSON.stringify({ pgPort: 1 })],
      ['non-numeric port', JSON.stringify({ ...base, apiPort: '3001' })],
      ['missing nonce', JSON.stringify({ ...base, nonce: '' })],
      ['empty pids', JSON.stringify({ ...base, pids: [] })],
    ]) {
      assert.throws(
        () => harness.decodeRuntimeManifest(payload),
        /runtime\.json|pids/,
        `decodeRuntimeManifest accepted ${label}`,
      );
    }
    console.log('PASS decodeRuntimeManifest accepts absent/empty pgSocketDir and rejects malformed manifests');
  }

  // ── installerArgs: silent, /D= last, unquoted ───────────────────────────
  {
    const bare = harness.installerArgs();
    assert.deepStrictEqual(bare, ['/S'], 'default installer args must be [/S]');
    assert.deepStrictEqual(harness.installerArgs(''), ['/S'], 'empty install dir must be [/S]');

    const args = harness.installerArgs('C:\\tmp\\Simmetric Chat');
    assert.deepStrictEqual(
      args,
      ['/S', '/D=C:\\tmp\\Simmetric Chat'],
      'installer args must carry /D=<dir>',
    );
    assert.ok(args[args.length - 1].startsWith('/D='), '/D= must be the last argument');
    assert.ok(!args.some((arg) => arg.includes('"')), 'NSIS /D= must not be quoted');
    console.log('PASS installerArgs returns [/S] or [/S, /D=<dir>] with /D last');
  }

  // ── parseArgs: documented flags and fail-closed unknown flags ────────────
  {
    assert.deepStrictEqual(
      harness.parseArgs(['--bundle-dir', 'dist']),
      { selfTest: false, timeoutSeconds: 300, bundleDir: 'dist' },
      '--bundle-dir not parsed',
    );
    assert.deepStrictEqual(
      harness.parseArgs(['--installer', 'C:\\tmp\\setup.exe']),
      { selfTest: false, timeoutSeconds: 300, installer: 'C:\\tmp\\setup.exe' },
      '--installer not parsed',
    );
    assert.deepStrictEqual(
      harness.parseArgs(['--bundle-dir', 'dist', '--install-dir', 'C:\\tmp\\inst']),
      { selfTest: false, timeoutSeconds: 300, bundleDir: 'dist', installDir: 'C:\\tmp\\inst' },
      '--install-dir not parsed',
    );
    assert.deepStrictEqual(
      harness.parseArgs(['--bundle-dir', 'dist', '--resource-root', 'C:\\tmp\\payload']),
      { selfTest: false, timeoutSeconds: 300, bundleDir: 'dist', resourceRoot: 'C:\\tmp\\payload' },
      '--resource-root not parsed',
    );
    assert.deepStrictEqual(
      harness.parseArgs(['--bundle-dir', 'dist', '--timeout', '45']),
      { selfTest: false, timeoutSeconds: 45, bundleDir: 'dist' },
      '--timeout not parsed',
    );
    assert.deepStrictEqual(harness.parseArgs(['--self-test']), { selfTest: true, timeoutSeconds: 300 });

    assert.throws(() => harness.parseArgs(['--bogus']), /unknown argument/, 'unknown flag accepted');
    assert.throws(
      () => harness.parseArgs(['--bundle-dir', 'dist', '--bogus']),
      /unknown argument/,
      'unknown flag accepted with bundle-dir',
    );
    assert.throws(() => harness.parseArgs(['--self-test', '--timeout', '0']), /positive/, 'zero timeout accepted');
    assert.throws(() => harness.parseArgs(['--install-dir', 'x']), /required/, 'missing installer/bundle accepted');
    assert.throws(() => harness.parseArgs(['--bundle-dir']), /requires a value/, 'missing value accepted');
    console.log('PASS parseArgs parses every documented flag and rejects unknown flags');
  }

  // ── --self-test exits 0 via spawnSync ───────────────────────────────────
  {
    const cwd = makeFixture();
    const result = spawnSync(process.execPath, [harnessPath, '--self-test'], {
      encoding: 'utf8',
      cwd,
      timeout: 60_000,
    });
    assert.strictEqual(result.status, 0, `--self-test exited ${result.status}: ${result.stderr}`);
    assert.ok(
      String(result.stdout).includes('smoke-desktop-windows self-test: OK'),
      '--self-test did not print its OK line',
    );
    assert.ok(!/FAIL|AssertionError/.test(`${result.stdout}${result.stderr}`), '--self-test reported a failure');
    console.log('PASS --self-test exits 0 with the OK marker');
  }

  // ── tasklist CSV parsing is name-filtered case-insensitively ────────────
  {
    const entries = harness.parseTasklistCsv(
      '"simmetric-node.exe","42","Console","1","1 K"\r\n' +
        '"POSTGRES.EXE","99","Console","1","2 K"\r\n' +
        'INFO: No tasks are running which match the specified criteria.\r\n',
      'postgres.exe',
    );
    assert.deepStrictEqual(entries, [{ name: 'POSTGRES.EXE', pid: 99 }]);
    console.log('PASS parseTasklistCsv filters process names case-insensitively');
  }

  // ── pgEnv prepends the installed bin/lib dirs and never adds PGPASSWORD ──
  {
    const root = makeFixture();
    const savedPassword = process.env.PGPASSWORD;
    delete process.env.PGPASSWORD;
    try {
      const env = harness.pgEnv(root);
      const prefix = [
        path.join(root, 'pg', 'bin'),
        path.join(root, 'pg', 'lib'),
      ].join(path.delimiter);
      assert.ok(
        env.PATH.startsWith(prefix + path.delimiter),
        `pgEnv PATH must start with bin+lib; got ${env.PATH}`,
      );
      assert.strictEqual('PGPASSWORD' in env, false, 'pgEnv must not invent PGPASSWORD');
    } finally {
      if (savedPassword !== undefined) process.env.PGPASSWORD = savedPassword;
    }
    console.log('PASS pgEnv prepends installed pg bin/lib and carries no password');
  }

  // ── main refuses to run the Windows smoke on a non-win32 host ────────────
  if (process.platform !== 'win32') {
    const result = spawnSync(process.execPath, [harnessPath, '--bundle-dir', makeFixture()], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.strictEqual(result.status, 2, `expected exit 2, got ${result.status}: ${result.stderr}`);
    assert.ok(
      String(result.stderr).includes('must run on Windows'),
      `non-win32 guard message missing: ${result.stderr}`,
    );
    console.log('PASS main refuses to run the Windows smoke on a non-win32 host');
  }

  // ── health/nonce verification primitives against a real loopback server ──
  {
    const http = require('node:http');
    const server = http.createServer((request, response) => {
      if (request.url === '/healthz') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ ok: true, nonce: 'nonce-abc123' }));
      } else if (request.url === '/plain') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('nonce-abc123');
      } else if (request.url === '/text') {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('not json');
      } else {
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('missing');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    try {
      const health = await harness.apiJson({ port, path: '/healthz' });
      assert.strictEqual(health.status, 200);
      assert.deepStrictEqual(health.json, { ok: true, nonce: 'nonce-abc123' });
      assert.ok(health.text.includes('nonce-abc123'), 'health JSON must echo the nonce');

      const plain = await harness.apiJson({ port, path: '/plain' });
      assert.strictEqual(plain.status, 200);
      assert.strictEqual(plain.json, null, 'non-JSON body must decode to null');
      assert.ok(plain.text.includes('nonce-abc123'));

      const missing = await harness.apiJson({ port, path: '/missing' });
      assert.strictEqual(missing.status, 404);

      const raw = await harness.httpRequest({ port, path: '/plain', method: 'GET' });
      assert.strictEqual(raw.status, 200);
      assert.strictEqual(raw.body.toString('utf8'), 'nonce-abc123');

      const immediate = await harness.waitFor(async () => 'ready', {
        timeoutMs: 200,
        intervalMs: 10,
      });
      assert.strictEqual(immediate, 'ready');
      const timedOut = await harness.waitFor(async () => null, {
        timeoutMs: 60,
        intervalMs: 10,
      });
      assert.strictEqual(timedOut, null, 'waitFor must return null when the deadline expires');
      let attempts = 0;
      const polled = await harness.waitFor(async () => (++attempts >= 3 ? 'third' : null), {
        timeoutMs: 1000,
        intervalMs: 10,
      });
      assert.strictEqual(polled, 'third', 'waitFor must poll until the predicate is truthy');
      let abortedAttempts = 0;
      await assert.rejects(
        () =>
          harness.waitFor(
            async () => {
              abortedAttempts += 1;
              throw new Error('the app exited before runtime.json appeared');
            },
            { timeoutMs: 60_000, intervalMs: 10 },
          ),
        /app exited/,
        'a throwing predicate must abort waitFor immediately (WR-08)',
      );
      assert.strictEqual(abortedAttempts, 1, 'waitFor must not keep polling after a terminal error');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    console.log('PASS apiJson/httpRequest/waitFor verify health status, nonce text and polling');
  }

  // ── Windows-only runtime arm: source contract for what cannot run here ───
  {
    const source = fs.readFileSync(harnessPath, 'utf8');
    for (const marker of [
      'GUI_VERIFICATION=manual-uat',
      'CREATE EXTENSION IF NOT EXISTS vector',
      'USING hnsw',
      'ORDER BY embedding <->',
      'fs.rmSync(pwfile, { force: true })',
    ]) {
      assert.ok(source.includes(marker), `Windows runtime arm is missing: ${marker}`);
    }
    assert.match(
      source,
      /finally \{[\s\S]*?fs\.rmSync\(pwfile/,
      'the temporary initdb pwfile must be removed in a finally block',
    );
    assert.ok(!source.includes('/proc'), 'the harness must never read /proc');
    assert.ok(
      !/report\.pass\(\s*['"`][^'"`]*GUI/i.test(source),
      'the harness must never claim GUI PASS (only GUI_VERIFICATION=manual-uat)',
    );
    assert.ok(source.includes("report.pass('orphans'"), 'the harness must assert no orphan processes');
    assert.ok(source.includes('fs.closeSync(fd)'), 'the app log fd must be closed after spawn (WR-07)');
    assert.ok(
      source.includes('session.child = child'),
      'the spawned child must be registered for cleanup before any throwing check (WR-07)',
    );
    assert.ok(
      source.includes('the app exited before runtime.json appeared'),
      'the manifest wait must abort when the launched app exits (WR-08)',
    );
    console.log('PASS Windows-only runtime arm pins GUI honesty, pgvector/HNSW, pwfile cleanup and orphans');
  }
} finally {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\nsmoke-desktop-windows self-test: OK');
})().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
