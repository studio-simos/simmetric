#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Host-independent tests for scripts/tauri/smoke-desktop-macos.cjs (DESK-03,
 * D-06, D-07, D-09, D-10; research §Pattern 5, Pitfall 8/16). The harness
 * itself runs on a macOS runner; these checks pin its pure contracts on any
 * host:
 *
 *   - liveness through process.kill(pid, 0), never a proc pseudo-filesystem;
 *   - runtime.json decoding with optional/empty pgSocketDir;
 *   - `ps -axo pid=,comm=` parsing and name filtering;
 *   - dmg attach/detach argument builders;
 *   - macOS initdb/pg_ctl/psql argument builders (trust socket, builtin locale,
 *     no password in argv, short socket path guard);
 *   - fail-closed arg parsing, the non-darwin guard and --self-test mode.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const harnessPath = path.join(__dirname, 'tauri', 'smoke-desktop-macos.cjs');
const harness = require(harnessPath);

const fixtures = [];

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-smoke-macos-'));
  fixtures.push(dir);
  return dir;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const defaultArch = process.arch === 'arm64' ? 'arm64' : 'x64';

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
    assert.ok(!source.includes('/proc'), 'harness must never read /proc');
    assert.ok(source.includes('process.kill(pid, 0)'), 'liveness must use process.kill(pid, 0)');
    assert.ok(
      source.includes('GUI_VERIFICATION=manual-uat'),
      'harness must record GUI_VERIFICATION=manual-uat',
    );
    console.log('PASS isAlive uses process.kill(pid, 0), never /proc, and records GUI_VERIFICATION=manual-uat');
  }

  // ── runtime.json: optional/empty pgSocketDir, ports required ─────────────
  {
    const base = {
      pgPort: 5433,
      apiPort: 3001,
      collectorPort: 3002,
      nitroPort: 3000,
      pgdata: '/Users/runner/Library/Application Support/simmetric-chat/pgdata',
      nonce: 'nonce-value',
      pids: [101, 102, 103],
    };
    const absent = harness.decodeRuntimeManifest(JSON.stringify(base));
    assert.strictEqual(absent.nitroPort, 3000, 'nitroPort not decoded');
    assert.strictEqual(absent.pgSocketDir, undefined, 'absent pgSocketDir must stay absent');

    const empty = harness.decodeRuntimeManifest(JSON.stringify({ ...base, pgSocketDir: '' }));
    assert.strictEqual(empty.pgSocketDir, '', 'empty pgSocketDir must be accepted');

    const socket = harness.decodeRuntimeManifest(
      JSON.stringify({ ...base, pgSocketDir: '/tmp/sm-abc' }),
    );
    assert.strictEqual(socket.pgSocketDir, '/tmp/sm-abc', 'string pgSocketDir must be accepted');

    for (const [label, payload, pattern] of [
      ['malformed JSON', '{not-json', /invalid JSON|not valid JSON/],
      ['missing ports', JSON.stringify({ pgPort: 1 }), /missing/],
      ['non-numeric port', JSON.stringify({ ...base, apiPort: '3001' }), /missing apiPort/],
      ['missing nonce', JSON.stringify({ ...base, nonce: '' }), /missing nonce/],
      ['empty pids', JSON.stringify({ ...base, pids: [] }), /pids/],
      ['string pid', JSON.stringify({ ...base, pids: ['1'] }), /pids/],
      ['numeric pgSocketDir', JSON.stringify({ ...base, pgSocketDir: 42 }), /pgSocketDir/],
      ['null pgSocketDir', JSON.stringify({ ...base, pgSocketDir: null }), /pgSocketDir/],
    ]) {
      assert.throws(
        () => harness.decodeRuntimeManifest(payload),
        pattern,
        `decodeRuntimeManifest accepted ${label}`,
      );
    }
    console.log('PASS decodeRuntimeManifest accepts optional/empty pgSocketDir and rejects malformed manifests');
  }

  // ── parsePsOutput/matchingProcesses: ps -axo pid=,comm= lines ────────────
  {
    const entries = harness.parsePsOutput(
      '  101 /Applications/Simmetric Chat.app/Contents/MacOS/simmetric-node\n' +
        '  202 /tmp/Simmetric Chat.app/Contents/Resources/pg/bin/postgres\n' +
        '  303 /usr/bin/login\n' +
        '    junk line\n',
    );
    assert.deepStrictEqual(entries, [
      { pid: 101, name: 'simmetric-node' },
      { pid: 202, name: 'postgres' },
      { pid: 303, name: 'login' },
    ]);
    assert.deepStrictEqual(harness.matchingProcesses(entries), [
      { pid: 101, name: 'simmetric-node' },
      { pid: 202, name: 'postgres' },
    ]);
    assert.deepStrictEqual(harness.matchingProcesses(entries, ['postgres']), [
      { pid: 202, name: 'postgres' },
    ]);
    const source = fs.readFileSync(harnessPath, 'utf8');
    assert.ok(
      source.includes("'-axo', 'pid=,comm='"),
      'the harness must list processes with ps -axo pid=,comm=',
    );
    console.log('PASS parsePsOutput/matchingProcesses parse ps -axo pid=,comm= and filter node/postgres');
  }

  // ── dmg attach/detach argument builders ──────────────────────────────────
  {
    assert.deepStrictEqual(harness.dmgAttachArgs('/tmp/Simmetric Chat_x64.dmg', '/tmp/mnt'), [
      'attach',
      '-nobrowse',
      '-readonly',
      '-mountpoint',
      '/tmp/mnt',
      '/tmp/Simmetric Chat_x64.dmg',
    ]);
    assert.deepStrictEqual(harness.dmgDetachArgs('/tmp/mnt'), ['detach', '/tmp/mnt', '-force']);
    console.log('PASS dmgAttachArgs/dmgDetachArgs build readonly hdiutil attach and force detach');
  }

  // ── parseArgs: documented flags and fail-closed unknown flags ────────────
  {
    assert.deepStrictEqual(
      harness.parseArgs(['--bundle-dir', 'dist']),
      { selfTest: false, timeoutSeconds: 300, arch: defaultArch, bundleDir: 'dist' },
      '--bundle-dir not parsed',
    );
    assert.deepStrictEqual(
      harness.parseArgs(['--app', '/tmp/Simmetric Chat.app']),
      { selfTest: false, timeoutSeconds: 300, arch: defaultArch, app: '/tmp/Simmetric Chat.app' },
      '--app not parsed',
    );
    assert.deepStrictEqual(
      harness.parseArgs(['--bundle-dir', 'dist', '--arch', 'arm64']),
      { selfTest: false, timeoutSeconds: 300, arch: 'arm64', bundleDir: 'dist' },
      '--arch not parsed',
    );
    assert.deepStrictEqual(
      harness.parseArgs(['--bundle-dir', 'dist', '--timeout-seconds', '45']),
      { selfTest: false, timeoutSeconds: 45, arch: defaultArch, bundleDir: 'dist' },
      '--timeout-seconds not parsed',
    );
    const selfTestOpts = harness.parseArgs(['--self-test']);
    assert.strictEqual(selfTestOpts.selfTest, true, '--self-test not parsed');
    assert.strictEqual(selfTestOpts.timeoutSeconds, 300);
    assert.strictEqual(selfTestOpts.arch, defaultArch, 'default arch must follow process.arch');

    assert.throws(() => harness.parseArgs(['--bogus']), /unknown argument/, 'unknown flag accepted');
    assert.throws(
      () => harness.parseArgs(['--bundle-dir', 'dist', '--bogus']),
      /unknown argument/,
      'unknown flag accepted with bundle-dir',
    );
    assert.throws(() => harness.parseArgs(['--bundle-dir']), /requires a value/, 'missing value accepted');
    assert.throws(() => harness.parseArgs(['--app']), /requires a value/, 'missing app value accepted');
    assert.throws(
      () => harness.parseArgs(['--bundle-dir', 'dist', '--app', '/tmp/a.app']),
      /mutually exclusive/,
      '--bundle-dir and --app accepted together',
    );
    assert.throws(
      () => harness.parseArgs(['--bundle-dir', 'dist', '--arch', 'ppc']),
      /arm64 or x64/,
      'unknown arch accepted',
    );
    assert.throws(
      () => harness.parseArgs(['--bundle-dir', 'dist', '--timeout-seconds', '0']),
      /positive/,
      'zero timeout accepted',
    );
    assert.throws(
      () => harness.parseArgs(['--arch', 'arm64']),
      /required/,
      'missing bundle-dir/app accepted',
    );
    console.log('PASS parseArgs parses every documented flag and rejects unknown flags/conflicts');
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
      String(result.stdout).includes('smoke-desktop-macos self-test: OK'),
      '--self-test did not print its OK line',
    );
    assert.ok(!/FAIL|AssertionError/.test(`${result.stdout}${result.stderr}`), '--self-test reported a failure');
    console.log('PASS --self-test exits 0 with the OK marker');
  }

  // ── pg argument builders: trust socket, builtin locale, no password ──────
  {
    const initdb = harness.initdbArgs({ pgdata: 'D', shareDir: 'S', pwfile: 'P' });
    for (const required of [
      '--auth-local=trust',
      '--auth-host=scram-sha-256',
      '--locale-provider=builtin',
      '--builtin-locale=C.UTF-8',
      '--pwfile=P',
    ]) {
      assert.ok(initdb.includes(required), `initdbArgs missing ${required}`);
    }
    assert.ok(!initdb.includes('--locale=C.UTF-8'), 'macOS must not pass the libc C.UTF-8 locale');

    const start = harness.pgCtlStartArgs({
      pgdata: 'D',
      port: 5555,
      logFile: 'L',
      socketDir: '/tmp/sm-a',
    });
    const options = start[start.indexOf('-o') + 1];
    assert.ok(options.includes('unix_socket_directories=/tmp/sm-a'), 'start must set the socket dir');
    assert.ok(options.includes('listen_addresses=127.0.0.1'), 'start must listen on loopback');
    assert.ok(options.includes('-p 5555'), 'start must pass the port');
    assert.strictEqual(start[start.length - 1], 'start', 'start subcommand missing');
    assert.strictEqual(
      harness.maxSocketDirLength(54321),
      88,
      'the guard must leave room for /.s.PGSQL.<5-digit port> inside 103 bytes',
    );
    assert.strictEqual(
      harness.maxSocketDirLength(5432),
      89,
      'the guard must leave room for /.s.PGSQL.<4-digit port> inside 103 bytes',
    );
    const maxDir = harness.maxSocketDirLength(5555);
    const atLimit = `/${'a'.repeat(maxDir - 1)}`;
    assert.ok(
      harness.pgCtlStartArgs({
        pgdata: 'D',
        port: 5555,
        logFile: 'L',
        socketDir: atLimit,
      }).length > 0,
      'a socket directory at the sun_path limit must be accepted',
    );
    assert.throws(
      () =>
        harness.pgCtlStartArgs({
          pgdata: 'D',
          port: 5555,
          logFile: 'L',
          socketDir: `${atLimit}a`,
        }),
      /too long/,
      'overlong socket directory must fail closed',
    );

    const stop = harness.pgCtlStopArgs({ pgdata: 'D' });
    assert.deepStrictEqual(stop.slice(-2), ['fast', 'stop'], 'pgCtlStopArgs must end with fast stop');

    const psql = harness.psqlArgs({ socketDir: '/tmp/sm-a', port: 5555, sql: 'SELECT 1' });
    assert.strictEqual(psql[psql.indexOf('-h') + 1], '/tmp/sm-a', 'psql must use the Unix socket host');
    assert.ok(!psql.includes('127.0.0.1'), 'psql must not use loopback TCP');
    assert.ok(!psql.some((arg) => /PGPASSWORD|password/i.test(arg)), 'psql args must never carry a password');
    assert.ok(psql.includes('ON_ERROR_STOP=1'), 'psql must stop on error');
    console.log('PASS initdb/pg_ctl/psql builders use trust socket, builtin locale and never carry a password');
  }

  // ── main refuses to run the macOS smoke on a non-darwin host ──────────────
  if (process.platform !== 'darwin') {
    const result = spawnSync(process.execPath, [harnessPath, '--bundle-dir', makeFixture()], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.strictEqual(result.status, 2, `expected exit 2, got ${result.status}: ${result.stderr}`);
    assert.ok(
      String(result.stdout).includes('must run on darwin'),
      `non-darwin guard message missing from stdout: ${result.stdout}`,
    );
    console.log('PASS main refuses to run the macOS smoke on a non-darwin host');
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

      const missing = await harness.apiJson({ port, path: '/missing' });
      assert.strictEqual(missing.status, 404);

      const raw = await harness.httpRequest({ port, path: '/plain', method: 'GET' });
      assert.strictEqual(raw.status, 200);
      assert.strictEqual(raw.body.toString('utf8'), 'nonce-abc123');

      assert.strictEqual(
        await harness.waitFor(async () => 'ready', { timeoutMs: 200, intervalMs: 10 }),
        'ready',
      );
      assert.strictEqual(
        await harness.waitFor(async () => null, { timeoutMs: 60, intervalMs: 10 }),
        null,
        'waitFor must return null when the deadline expires',
      );
      let attempts = 0;
      assert.strictEqual(
        await harness.waitFor(async () => (++attempts >= 3 ? 'third' : null), {
          timeoutMs: 1000,
          intervalMs: 10,
        }),
        'third',
        'waitFor must poll until the predicate is truthy',
      );
      await assert.rejects(
        () =>
          harness.waitFor(
            async () => {
              throw new Error('the app exited before runtime.json appeared');
            },
            { timeoutMs: 60_000, intervalMs: 10 },
          ),
        /app exited/,
        'a throwing predicate must abort waitFor immediately',
      );
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    console.log('PASS apiJson/httpRequest/waitFor verify health status, nonce text and polling');
  }

  // ── darwin-only runtime arm: source contract for what cannot run here ───
  {
    const source = fs.readFileSync(harnessPath, 'utf8');
    for (const marker of [
      'GUI_VERIFICATION=manual-uat',
      'CREATE EXTENSION IF NOT EXISTS vector',
      'USING hnsw',
      'ORDER BY embedding <->',
      'fs.rmSync(pwfile, { force: true })',
      'mode: 0o600',
      "'--auth-local=trust'",
      "'--locale-provider=builtin'",
      "'--builtin-locale=C.UTF-8'",
      'unix_socket_directories=',
      'SIGTERM',
    ]) {
      assert.ok(source.includes(marker), `macOS smoke harness is missing: ${marker}`);
    }
    assert.match(
      source,
      /finally \{[\s\S]*?fs\.rmSync\(pwfile/,
      'the temporary initdb pwfile must be removed in a finally block',
    );
    assert.ok(
      !/report\.pass\(\s*['"`][^'"`]*GUI/i.test(source),
      'the harness must never claim GUI PASS (only GUI_VERIFICATION=manual-uat)',
    );
    assert.ok(source.includes("report.pass('orphans'"), 'the harness must assert no orphan processes');
    assert.ok(source.includes('fs.closeSync(fd)'), 'the app log fd must be closed after spawn');
    assert.ok(
      source.includes("fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'sm-home-'))"),
      'the smoke temp HOME must be short under the canonical /tmp for the macOS sun_path limit',
    );
    assert.ok(
      source.includes('function realTempDir'),
      'the smoke work dir must be created under the canonical temp path (no /var symlink)',
    );
    assert.ok(
      source.includes('session.child = child'),
      'the spawned child must be registered for cleanup before any throwing check',
    );
    assert.ok(
      source.includes('the app exited before runtime.json appeared'),
      'the manifest wait must abort when the launched app exits',
    );
    assert.ok(
      source.includes("path.join(tempHome, 'Library', 'Preferences')"),
      'the temp HOME must create Library/Preferences so default-keychain -s persists',
    );
    assert.ok(
      source.includes("['default-keychain', '-d', 'user', '-s', keychain]"),
      'the temp keychain must be selected as the user default inside the temp HOME',
    );
    assert.ok(
      source.includes('default-keychain did not stick'),
      'temp keychain setup must verify the default persisted with a fresh getter',
    );
    for (const exported of [
      'parseArgs',
      'isAlive',
      'decodeRuntimeManifest',
      'parsePsOutput',
      'matchingProcesses',
      'dmgAttachArgs',
      'dmgDetachArgs',
      'initdbArgs',
      'maxSocketDirLength',
      'pgCtlStartArgs',
      'pgCtlStopArgs',
      'psqlArgs',
      'httpRequest',
      'apiJson',
      'waitFor',
      'createReporter',
      'selfTest',
      'main',
    ]) {
      assert.ok(source.includes(`${exported},`), `harness must export ${exported}`);
    }
    console.log('PASS macOS smoke harness pins GUI honesty, pgvector/HNSW, socket trust, pwfile cleanup and orphans');
  }
} finally {
  for (const dir of fixtures) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

console.log('\ntauri-smoke-macos self-test: OK');
})().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error));
  process.exit(1);
});
