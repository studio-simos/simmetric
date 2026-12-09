#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/coolify-ac6-check.cjs.
 *
 * A verifier that always prints PASS is worse than no verifier: the operator
 * would sign off a deploy that was never checked. Every check arm is proved
 * twice here — one payload that must PASS and one that must FAIL (or, for the
 * rate-limit arm, be reported INCONCLUSIVE rather than PASS).
 *
 * Docker-free and network-free: `node:http` serves fixtures on 127.0.0.1:0 and
 * the Docker-facing checks receive an injected `execImpl`. The real Coolify
 * instance is the operator's run, never this suite.
 */

const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');

const verifier = path.join(__dirname, 'coolify-ac6-check.cjs');
const {
  checkHealthz,
  checkWizardActive,
  checkWizardCompleted,
  checkDefaultCredentialRejected,
  checkInitializeClosed,
  checkRegisterClosed,
  resolvePostgresContainer,
  checkPostgresVersion,
  runPhase,
  main,
} = require(verifier);

const REGISTER_CLOSED_MESSAGE = 'Registration is disabled. Only admins can create users.';

const tests = [];
let failed = 0;

/**
 * Register one test. The runner below awaits each in order and reports one
 * line per test; a non-zero `failed` exits 1 so the shared runner sees a red.
 * @param {string} name
 * @param {() => Promise<void>|void} fn
 */
function test(name, fn) {
  tests.push([name, fn]);
}

/**
 * Start an in-process fixture server on an ephemeral port.
 * @param {import('node:http').RequestListener} handler
 * @returns {Promise<{server: import('node:http').Server, base: string}>}
 */
function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

/**
 * Run `fn` with a fixture server and always close it.
 * @param {import('node:http').RequestListener} handler
 * @param {(base: string) => Promise<any>} fn
 */
async function withServer(handler, fn) {
  const { server, base } = await startServer(handler);
  try {
    return await fn(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function assertStatus(actual, expected, label) {
  assert.strictEqual(
    actual && actual.status,
    expected,
    `${label}: expected ${expected}, got ${actual && actual.status}${actual && actual.detail ? ' (' + actual.detail + ')' : ''}`,
  );
}

// ---------------------------------------------------------------------------
// Task 1 — pre-phase checks: health, wizard mode, default-credential rejection
// ---------------------------------------------------------------------------

test('healthz: 200 {"status":"ok"} is PASS', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/healthz') return sendJson(res, 200, { status: 'ok' });
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(await checkHealthz(base, { fetchImpl: fetch }), 'PASS', 'healthz ok');
    },
  );
});

test('healthz: an added instanceNonce field still PASSes (no byte equality)', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/healthz') return sendJson(res, 200, { status: 'ok', instanceNonce: 'abc' });
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(await checkHealthz(base, { fetchImpl: fetch }), 'PASS', 'healthz nonce');
    },
  );
});

test('healthz: {"status":"degraded"} is FAIL', async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { status: 'degraded' }),
    async (base) => {
      assertStatus(await checkHealthz(base, { fetchImpl: fetch }), 'FAIL', 'healthz degraded');
    },
  );
});

test('healthz: HTTP 500 is FAIL and names the status', async () => {
  await withServer(
    (req, res) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('boom');
    },
    async (base) => {
      const actual = await checkHealthz(base, { fetchImpl: fetch });
      assertStatus(actual, 'FAIL', 'healthz 500');
      assert.match(actual.detail, /500/, 'healthz 500 detail must name the status');
    },
  );
});

test('wizard-active: {"setupWizardMode":"active"} is PASS', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/api/system/is-initialized') {
        return sendJson(res, 200, { initialized: false, setupWizardMode: 'active' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(await checkWizardActive(base, { fetchImpl: fetch }), 'PASS', 'wizard active');
    },
  );
});

test('wizard-active: "completed" in the pre phase is FAIL', async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { initialized: true, setupWizardMode: 'completed' }),
    async (base) => {
      assertStatus(await checkWizardActive(base, { fetchImpl: fetch }), 'FAIL', 'wizard completed in pre');
    },
  );
});

test('default-credential: 401 is PASS', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(
        await checkDefaultCredentialRejected(base, { fetchImpl: fetch }),
        'PASS',
        'default credential 401',
      );
    },
  );
});

test('default-credential: the login body carries username, never email', async () => {
  let seen = null;
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
          seen = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          sendJson(res, 401, { error: 'Invalid credentials' });
        });
        return undefined;
      }
      res.writeHead(404);
      res.end();
      return undefined;
    },
    async (base) => {
      assertStatus(
        await checkDefaultCredentialRejected(base, { fetchImpl: fetch }),
        'PASS',
        'default credential body shape',
      );
    },
  );
  assert.deepStrictEqual(seen, { username: 'admin', password: 'admin123' }, 'loginSchema requires username');
  assert.ok(!Object.prototype.hasOwnProperty.call(seen, 'email'), 'email is not a login field');
});

test('default-credential: a 200 (admin/admin123 authenticated) is FAIL and redacts the token', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 200, { token: 'leaked-in-test-only' });
      }
      res.writeHead(404);
      res.end();
      return undefined;
    },
    async (base) => {
      const actual = await checkDefaultCredentialRejected(base, { fetchImpl: fetch });
      assertStatus(actual, 'FAIL', 'default credential 200');
      assert.ok(!String(actual.detail).includes('leaked-in-test-only'), 'the minted token must be redacted');
      assert.match(actual.detail, /redacted/, 'the failure must say the body was redacted');
    },
  );
});

test('default-credential: 429 is INCONCLUSIVE, never PASS', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 429, { error: 'Too many authentication attempts, please try again later' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      const actual = await checkDefaultCredentialRejected(base, { fetchImpl: fetch });
      assertStatus(actual, 'INCONCLUSIVE', 'default credential 429');
      assert.match(actual.detail, /429/, 'INCONCLUSIVE detail must name the rate limit');
    },
  );
});

test('main: no arguments prints usage and returns 2', async () => {
  let usage = '';
  const origError = console.error;
  console.error = (line) => {
    usage += String(line) + '\n';
  };
  let code;
  try {
    code = await main([]);
  } finally {
    console.error = origError;
  }
  assert.strictEqual(code, 2, 'missing --domain must exit 2');
  assert.match(usage, /Usage: node scripts\/coolify-ac6-check\.cjs/, 'usage line must be printed');
});

test('main: an unknown flag returns 2', async () => {
  const origError = console.error;
  console.error = () => {};
  let code;
  try {
    code = await main(['--domain', 'http://127.0.0.1:1', '--phase', 'pre', '--nope']);
  } finally {
    console.error = origError;
  }
  assert.strictEqual(code, 2, 'unknown flag must exit 2');
});

test('runPhase pre: three named lines in order and exit 0', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/healthz') return sendJson(res, 200, { status: 'ok' });
      if (req.url === '/api/system/is-initialized') {
        return sendJson(res, 200, { initialized: false, setupWizardMode: 'active' });
      }
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      const lines = [];
      const code = await runPhase(base, 'pre', { fetchImpl: fetch, log: (line) => lines.push(line) });
      assert.strictEqual(code, 0, 'all-green pre phase must exit 0');
      assert.deepStrictEqual(lines, ['PASS healthz', 'PASS wizard-active', 'PASS default-credential']);
    },
  );
});

test('runPhase pre: one FAIL line means exit 1', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/healthz') return sendJson(res, 200, { status: 'degraded' });
      if (req.url === '/api/system/is-initialized') {
        return sendJson(res, 200, { initialized: false, setupWizardMode: 'active' });
      }
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      const lines = [];
      const code = await runPhase(base, 'pre', { fetchImpl: fetch, log: (line) => lines.push(line) });
      assert.strictEqual(code, 1, 'a non-PASS check must exit 1');
      assert.match(lines[0], /^FAIL healthz /, 'healthz line must be a named FAIL');
      assert.strictEqual(lines.length, 3, 'every check still prints one line');
    },
  );
});

// ---------------------------------------------------------------------------
// Task 2 — post-phase checks, container discovery, PostgreSQL/pgvector parsing
// ---------------------------------------------------------------------------

test('wizard-completed: "completed" in the post phase is PASS', async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { initialized: true, setupWizardMode: 'completed' }),
    async (base) => {
      assertStatus(await checkWizardCompleted(base, { fetchImpl: fetch }), 'PASS', 'wizard completed');
    },
  );
});

test('wizard-completed: "active" in the post phase is FAIL', async () => {
  await withServer(
    (req, res) => sendJson(res, 200, { initialized: false, setupWizardMode: 'active' }),
    async (base) => {
      assertStatus(await checkWizardCompleted(base, { fetchImpl: fetch }), 'FAIL', 'wizard active in post');
    },
  );
});

test('initialize-closed: 404 {"error":"Not found"} is PASS', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/system/initialize') {
        return sendJson(res, 404, { error: 'Not found' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(await checkInitializeClosed(base, { fetchImpl: fetch }), 'PASS', 'initialize closed');
    },
  );
});

test('initialize-closed: a 200 is FAIL', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/system/initialize') {
        return sendJson(res, 200, { token: 'should-not-exist' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(await checkInitializeClosed(base, { fetchImpl: fetch }), 'FAIL', 'initialize open');
    },
  );
});

test('initialize-closed: a 404 with a different body is FAIL', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/system/initialize') {
        return sendJson(res, 404, { error: 'Already initialized' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(
        await checkInitializeClosed(base, { fetchImpl: fetch }),
        'FAIL',
        'initialize wrong 404 body',
      );
    },
  );
});

test('register-closed: 403 with the exact message is PASS', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/register') {
        return sendJson(res, 403, { error: REGISTER_CLOSED_MESSAGE });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(await checkRegisterClosed(base, { fetchImpl: fetch }), 'PASS', 'register closed');
    },
  );
});

test('register-closed: a 201 is FAIL', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/register') {
        return sendJson(res, 201, { user: { id: 'created' } });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(await checkRegisterClosed(base, { fetchImpl: fetch }), 'FAIL', 'register open');
    },
  );
});

test('register-closed: a different 403 body is FAIL (exact-message contract)', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/register') {
        return sendJson(res, 403, { error: 'Forbidden' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(
        await checkRegisterClosed(base, { fetchImpl: fetch }),
        'FAIL',
        'register wrong message',
      );
    },
  );
});

test('register-closed: 429 is INCONCLUSIVE, never PASS', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/register') {
        return sendJson(res, 429, { error: 'Too many authentication attempts, please try again later' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      const actual = await checkRegisterClosed(base, { fetchImpl: fetch });
      assertStatus(actual, 'INCONCLUSIVE', 'register 429');
      assert.match(actual.detail, /429/, 'INCONCLUSIVE detail must name the rate limit');
    },
  );
});

test('postgres-version: 19.3 and 0.8.7 is PASS', async () => {
  const calls = [];
  const execImpl = (bin, args) => {
    calls.push([bin, ...args]);
    const sql = args[args.length - 1];
    if (sql === 'SHOW server_version;') return '19.3\n';
    if (sql.includes('extversion')) return '0.8.7\n';
    throw new Error('unexpected SQL: ' + sql);
  };
  assertStatus(await checkPostgresVersion('simmetricchat-postgres-1', { execImpl }), 'PASS', 'pg 19.3/0.8.7');
  assert.strictEqual(calls[0][0], 'docker', 'the binary is docker');
  assert.deepStrictEqual(calls[0].slice(1, 4), ['exec', 'simmetricchat-postgres-1', 'psql']);
});

test('postgres-version: PostgreSQL 18.4 is FAIL', async () => {
  const execImpl = (bin, args) => {
    const sql = args[args.length - 1];
    if (sql === 'SHOW server_version;') return '18.4\n';
    return '0.8.7\n';
  };
  const actual = await checkPostgresVersion('pg', { execImpl });
  assertStatus(actual, 'FAIL', 'pg 18.4');
  assert.match(actual.detail, /18\.4/, 'detail must show the observed version');
});

test('postgres-version: pgvector 0.8.6 is FAIL', async () => {
  const execImpl = (bin, args) => {
    const sql = args[args.length - 1];
    if (sql === 'SHOW server_version;') return '19.3\n';
    return '0.8.6\n';
  };
  const actual = await checkPostgresVersion('pg', { execImpl });
  assertStatus(actual, 'FAIL', 'pgvector 0.8.6');
  assert.match(actual.detail, /0\.8\.6/, 'detail must show the observed extversion');
});

test('postgres-version: ENOENT is a named FAIL for docker, never a skip', async () => {
  const execImpl = () => {
    const err = new Error('spawn docker ENOENT');
    err.code = 'ENOENT';
    throw err;
  };
  const actual = await checkPostgresVersion('pg', { execImpl });
  assertStatus(actual, 'FAIL', 'docker missing');
  assert.strictEqual(actual.name, 'docker', 'the named line must be docker');
  assert.match(actual.detail, /binary not found on PATH/);
});

test('postgres-version: a container name with a shell metacharacter is rejected before exec', async () => {
  let called = false;
  const execImpl = () => {
    called = true;
    return '19.3\n';
  };
  assert.throws(
    () => checkPostgresVersion('pg; rm -rf /', { execImpl }),
    (err) => err && err.exitCode === 2,
    'a metacharacter container name must raise a usage error (exit 2)',
  );
  assert.strictEqual(called, false, 'execImpl must not run for an unsafe container name');
});

test('resolvePostgresContainer: one match returns the name', async () => {
  const execImpl = () => 'simmetricchat-postgres-abc\n';
  const resolved = await resolvePostgresContainer({ execImpl });
  assert.strictEqual(resolved.status, 'PASS', 'one match is PASS');
  assert.strictEqual(resolved.container, 'simmetricchat-postgres-abc');
});

test('resolvePostgresContainer: zero matches is a named FAIL asking for the flag', async () => {
  const execImpl = () => '\n';
  const resolved = await resolvePostgresContainer({ execImpl });
  assert.strictEqual(resolved.status, 'FAIL');
  assert.match(resolved.detail, /--postgres-container/, 'detail must tell the operator the flag');
});

test('resolvePostgresContainer: two matches exits 2 listing both names', async () => {
  const execImpl = () => 'pg-one\npg-two\n';
  assert.throws(
    () => resolvePostgresContainer({ execImpl }),
    (err) => err && err.exitCode === 2 && /pg-one/.test(err.message) && /pg-two/.test(err.message),
    'more than one container must be a usage error listing both',
  );
});

test('resolvePostgresContainer: ENOENT during discovery is a named docker FAIL', async () => {
  const execImpl = () => {
    const err = new Error('spawn docker ENOENT');
    err.code = 'ENOENT';
    throw err;
  };
  const resolved = await resolvePostgresContainer({ execImpl });
  assert.strictEqual(resolved.status, 'FAIL');
  assert.strictEqual(resolved.name, 'docker');
  assert.match(resolved.detail, /binary not found on PATH/);
});

test('runPhase post: six named lines in order and exit 0', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/healthz') return sendJson(res, 200, { status: 'ok' });
      if (req.url === '/api/system/is-initialized') {
        return sendJson(res, 200, { initialized: true, setupWizardMode: 'completed' });
      }
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }
      if (req.method === 'POST' && req.url === '/api/system/initialize') {
        return sendJson(res, 404, { error: 'Not found' });
      }
      if (req.method === 'POST' && req.url === '/api/auth/register') {
        return sendJson(res, 403, { error: REGISTER_CLOSED_MESSAGE });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      const lines = [];
      const execImpl = (bin, args) => {
        const sql = args[args.length - 1];
        return sql === 'SHOW server_version;' ? '19.3\n' : '0.8.7\n';
      };
      const code = await runPhase(base, 'post', {
        fetchImpl: fetch,
        log: (line) => lines.push(line),
        postgresContainer: 'simmetricchat-postgres-1',
        execImpl,
      });
      assert.strictEqual(code, 0, 'all-green post phase must exit 0');
      assert.deepStrictEqual(lines, [
        'PASS healthz',
        'PASS wizard-completed',
        'PASS default-credential',
        'PASS initialize-closed',
        'PASS register-closed',
        'PASS postgres-version',
      ]);
    },
  );
});

test('runPhase post: a FAIL line means exit 1 and every check still prints', async () => {
  await withServer(
    (req, res) => {
      if (req.url === '/healthz') return sendJson(res, 200, { status: 'ok' });
      if (req.url === '/api/system/is-initialized') {
        return sendJson(res, 200, { initialized: true, setupWizardMode: 'completed' });
      }
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 401, { error: 'Invalid credentials' });
      }
      if (req.method === 'POST' && req.url === '/api/system/initialize') {
        return sendJson(res, 404, { error: 'Not found' });
      }
      if (req.method === 'POST' && req.url === '/api/auth/register') {
        return sendJson(res, 403, { error: REGISTER_CLOSED_MESSAGE });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      const lines = [];
      const execImpl = (bin, args) => {
        const sql = args[args.length - 1];
        return sql === 'SHOW server_version;' ? '18.4\n' : '0.8.7\n';
      };
      const code = await runPhase(base, 'post', {
        fetchImpl: fetch,
        log: (line) => lines.push(line),
        postgresContainer: 'simmetricchat-postgres-1',
        execImpl,
      });
      assert.strictEqual(code, 1, 'a non-PASS check must exit 1');
      assert.strictEqual(lines.length, 6, 'every check still prints one line');
      assert.match(lines[5], /^FAIL postgres-version /);
    },
  );
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

(async () => {
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log('PASS ' + name);
    } catch (err) {
      failed += 1;
      console.log('✗ FAIL ' + name + ': ' + (err && err.message ? err.message : String(err)));
    }
  }
  console.log('');
  console.log(`${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
})();
