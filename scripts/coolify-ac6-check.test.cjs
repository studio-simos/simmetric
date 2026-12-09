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
  checkDefaultCredentialRejected,
  runPhase,
  main,
} = require(verifier);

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

test('default-credential: a 200 (admin/admin123 authenticated) is FAIL', async () => {
  await withServer(
    (req, res) => {
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        return sendJson(res, 200, { token: 'leaked-in-test-only' });
      }
      res.writeHead(404);
      res.end();
    },
    async (base) => {
      assertStatus(
        await checkDefaultCredentialRejected(base, { fetchImpl: fetch }),
        'FAIL',
        'default credential 200',
      );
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
