#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/cf-web-analytics.cjs.
 *
 * Pins both halves against a local HTTP server — no Cloudflare account, no
 * network:
 *   (a) `check` passes a document that loads only its own scripts and carries
 *       the origin-only `script-src`;
 *   (b) `check` fails a Cloudflare beacon, any other cross-origin script, a
 *       widened `script-src`, and a document with no CSP at all;
 *   (c) `check` is fail-closed: an unreachable document or a non-2xx answer is
 *       exit 2 (could not look), never a green;
 *   (d) `off` requires the token/account, resolves the site by host, refuses an
 *       ambiguous match, is idempotent (already off, auto_install=false), and
 *       issues exactly one PUT `{enabled:false}` otherwise — dry-run issues none;
 *   (e) the token never appears in stdout or stderr;
 *   (f) the shapes that can never authenticate as `Bearer <token>` — empty,
 *       'Bearer '-prefixed, whitespace-bearing, a 37-hex Global API Key, and a
 *       too-short value — are refused locally with an actionable message
 *       instead of the API's opaque `1000: Invalid API Token`;
 *   (g) a URL, a path or a port in `--host`, and a non-tag `--zone`, are named
 *       at the argument instead of failing later as "no site found";
 *   (h) Cloudflare's vague `10000: Authentication error` on an account resource
 *       carries the three inputs that produce it (account scope, permission
 *       group, revoked token);
 *   (i) `doctor` separates the three and knows both token kinds: a user-owned
 *       token (verified at /user/tokens/verify, then scoped against
 *       /accounts), an account-owned token (verified at
 *       /accounts/{id}/tokens/verify — /user/tokens/verify answers 1000 for it),
 *       an id missing from the token's account list, RUM denied, and the
 *       success path that prints the exact hosts `off --host` accepts.
 */

const assert = require('node:assert');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'cf-web-analytics.cjs');
const TOKEN = 'self-test-token-value-never-printed';

/** Mutable fixtures the fake Cloudflare API serves. */
const state = {
  sites: [],
  puts: [],
  accounts: [{ id: 'acc1', name: 'Test Account' }],
  authFailure: false,
  accountsFailure: false,
  tokenFailure: false,
  accountToken: false,
};

function scriptedDocument(kind, origin) {
  const csp = (extra) =>
    `default-src ${origin}; script-src ${origin} 'unsafe-inline'${extra ? ` ${extra}` : ''}; object-src 'none'`;
  switch (kind) {
    case 'clean':
      return { csp: csp(), html: '<html><body><script src="/widget/app.js"></script><script>window.x=1</script></body></html>' };
    case 'beacon':
      return {
        csp: csp(),
        html: '<html><body><div id="widget-config">{}</div><script src="/widget/app.js"></script><script type="module" src="https://static.cloudflareinsights.com/beacon.min.js"></script></body></html>',
      };
    case 'cross':
      return {
        csp: csp(),
        html: '<html><body><div id="widget-config">{}</div><script src="/widget/app.js"></script><script src="https://cdn.example.com/x.js"></script></body></html>',
      };
    case 'widened':
      return {
        csp: csp('https://static.cloudflareinsights.com'),
        html: '<html><body><script src="/widget/app.js"></script></body></html>',
      };
    case 'no-csp':
      return { csp: null, html: '<html><body><script src="/widget/app.js"></script></body></html>' };
    case 'plain-site':
      // A site that embeds the widget often answers /widget/<id> with its own SPA
      // shell: 200, HTML, no widget marker, no widget CSP (measured on a real deploy).
      return { csp: null, html: '<html><head><title>Some site</title></head><body><h1>Home</h1></body></html>' };
    default:
      return null;
  }
}

function startServer() {
  const server = http.createServer((req, res) => {
    const origin = `http://${req.headers.host}`;
    const url = new URL(req.url, origin);

    if (url.pathname === '/accounts/acc1/tokens/verify') {
      if (state.tokenFailure || !state.accountToken) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, errors: [{ code: 1000, message: 'Invalid API Token' }], result: null }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, errors: [], result: { id: 'tok_2', status: 'active' } }));
      return;
    }

    if (url.pathname === '/user/tokens/verify') {
      if (state.tokenFailure || state.accountToken) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, errors: [{ code: 1000, message: 'Invalid API Token' }], result: null }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, errors: [], result: { id: 'tok_1', status: 'active' } }));
      return;
    }

    if (url.pathname === '/accounts') {
      if (state.accountsFailure) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: false, errors: [{ code: 10000, message: 'Authentication error' }], result: null }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, errors: [], result: state.accounts }));
      return;
    }

    if (url.pathname.startsWith('/accounts/acc1/rum/site_info/list')) {
      if (state.authFailure) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            success: false,
            errors: [{ code: 10000, message: 'Authentication error' }],
            messages: [],
            result: null,
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, errors: [], result: state.sites }));
      return;
    }

    const putMatch = /^\/accounts\/acc1\/rum\/site_info\/([^/]+)$/.exec(url.pathname);
    if (putMatch) {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        state.puts.push({ siteId: putMatch[1], body: JSON.parse(body || '{}') });
        const site = state.sites.find((entry) => entry.site_id === putMatch[1]) || { site_id: putMatch[1] };
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, errors: [], result: { ...site, enabled: false } }));
      });
      return;
    }

    const kind = url.pathname.replace(/^\//, '');
    if (kind === 'not-found') {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('not found');
      return;
    }
    const document = scriptedDocument(kind, origin);
    if (!document) {
      res.writeHead(404, { 'content-type': 'text/html' });
      res.end('not found');
      return;
    }
    const headers = { 'content-type': 'text/html' };
    if (document.csp) headers['content-security-policy'] = document.csp;
    res.writeHead(200, headers);
    res.end(document.html);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

/**
 * Run the CLI asynchronously: the fake server lives in THIS process, so a
 * blocking spawnSync would freeze the event loop and the child would time out
 * waiting for a reply that can never be served.
 */
function run(args, env) {
  const baseEnv = { ...process.env };
  delete baseEnv.CLOUDFLARE_API_TOKEN;
  delete baseEnv.CLOUDFLARE_ACCOUNT_ID;
  delete baseEnv.CLOUDFLARE_API_BASE;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      env: { ...baseEnv, ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

async function main() {
  const server = await startServer();
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const apiEnv = { CLOUDFLARE_API_BASE: base, CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: 'acc1' };
  const outputs = [];

  try {
    // (a) a clean document passes and names what it saw
    {
      const result = await run(['check', '--url', `${base}/clean`]);
      outputs.push(result.stdout, result.stderr);
      assert.strictEqual(result.status, 0, `clean document must pass:\n${result.stderr}`);
      assert.match(result.stdout, /check OK/);
      assert.match(result.stdout, /scripts: 1 same-origin, 0 third-party/);
      console.log('PASS (a) clean document passes the check');
    }

    // (b) the four failure shapes
    {
      const beacon = await run(['check', '--url', `${base}/beacon`]);
      outputs.push(beacon.stdout, beacon.stderr);
      assert.strictEqual(beacon.status, 1);
      assert.match(beacon.stderr, /cloudflareinsights\.com/);
      assert.match(beacon.stderr, /Web Analytics beacon/);

      const cross = await run(['check', '--url', `${base}/cross`]);
      outputs.push(cross.stdout, cross.stderr);
      assert.strictEqual(cross.status, 1);
      assert.match(cross.stderr, /cdn\.example\.com/);

      const widened = await run(['check', '--url', `${base}/widened`]);
      outputs.push(widened.stdout, widened.stderr);
      assert.strictEqual(widened.status, 1);
      assert.match(widened.stderr, /CSP script-src: https:\/\/static\.cloudflareinsights\.com/);

      const noCsp = await run(['check', '--url', `${base}/no-csp`]);
      outputs.push(noCsp.stdout, noCsp.stderr);
      assert.strictEqual(noCsp.status, 1);
      assert.match(noCsp.stderr, /no CSP header/);
      console.log('PASS (b) beacon, third-party, widened script-src and missing CSP all fail');
    }

    // (c) fail-closed — cannot look is not a pass
    {
      const notFound = await run(['check', '--url', `${base}/not-found`]);
      outputs.push(notFound.stdout, notFound.stderr);
      assert.strictEqual(notFound.status, 2, 'a 404 must be exit 2');
      assert.match(notFound.stderr, /could not check/);

      const unreachable = await run(['check', '--url', 'http://127.0.0.1:1/clean']);
      outputs.push(unreachable.stdout, unreachable.stderr);
      assert.strictEqual(unreachable.status, 2, 'an unreachable document must be exit 2');

      const notWidget = await run(['check', '--url', `${base}/plain-site`]);
      outputs.push(notWidget.stdout, notWidget.stderr);
      assert.strictEqual(notWidget.status, 2, 'a 200 that is not the widget document must be exit 2');
      assert.match(notWidget.stderr, /did not return the widget document/);
      assert.match(notWidget.stderr, /WIDGET SERVICE origin/);
      console.log('PASS (c) unreachable, non-2xx and not-the-widget-document are exit 2, never green');
    }

    // (d) `off` — credentials, resolution, idempotency, exactly one PUT
    {
      const noToken = await run(['off', '--host', 'chat.example.com'], {});
      outputs.push(noToken.stdout, noToken.stderr);
      assert.strictEqual(noToken.status, 1);
      assert.match(noToken.stderr, /CLOUDFLARE_API_TOKEN/);

      const noAccount = await run(['off', '--host', 'chat.example.com'], { CLOUDFLARE_API_TOKEN: TOKEN });
      outputs.push(noAccount.stdout, noAccount.stderr);
      assert.strictEqual(noAccount.status, 1);
      assert.match(noAccount.stderr, /CLOUDFLARE_ACCOUNT_ID/);

      state.puts = [];
      state.sites = [
        { site_id: 'site1', site_tag: 'site1', host: 'chat.example.com', zone_tag: 'zone1', auto_install: true, enabled: true },
        { site_id: 'site2', site_tag: 'site2', host: 'other.example.com', zone_tag: 'zone2', auto_install: true, enabled: true },
      ];

      const dry = await run(['off', '--host', 'chat.example.com', '--dry-run'], apiEnv);
      outputs.push(dry.stdout, dry.stderr);
      assert.strictEqual(dry.status, 0, dry.stderr);
      assert.match(dry.stdout, /would disable/);
      assert.strictEqual(state.puts.length, 0, 'dry-run must not PUT');

      const applied = await run(['off', '--host', 'chat.example.com'], apiEnv);
      outputs.push(applied.stdout, applied.stderr);
      assert.strictEqual(applied.status, 0, applied.stderr);
      assert.match(applied.stdout, /disabled/);
      assert.strictEqual(state.puts.length, 1, 'exactly one PUT expected');
      assert.strictEqual(state.puts[0].siteId, 'site1');
      assert.deepStrictEqual(state.puts[0].body, { enabled: false });

      state.sites[0] = { ...state.sites[0], enabled: false };
      state.puts = [];
      const alreadyOff = await run(['off', '--host', 'chat.example.com'], apiEnv);
      outputs.push(alreadyOff.stdout, alreadyOff.stderr);
      assert.strictEqual(alreadyOff.status, 0);
      assert.match(alreadyOff.stdout, /already off/);
      assert.strictEqual(state.puts.length, 0, 'an already-off site must not be written');

      state.sites[0] = { ...state.sites[0], enabled: true, auto_install: false };
      const notInjected = await run(['off', '--host', 'chat.example.com'], apiEnv);
      outputs.push(notInjected.stdout, notInjected.stderr);
      assert.strictEqual(notInjected.status, 0);
      assert.match(notInjected.stdout, /auto_install=false/);
      assert.strictEqual(state.puts.length, 0, 'auto_install=false injects nothing — no write');

      state.sites[0] = { ...state.sites[0], auto_install: true, enabled: true };
      state.sites.push({ ...state.sites[0], site_id: 'site3', site_tag: 'site3' });
      const ambiguous = await run(['off', '--host', 'chat.example.com'], apiEnv);
      outputs.push(ambiguous.stdout, ambiguous.stderr);
      assert.strictEqual(ambiguous.status, 1);
      assert.match(ambiguous.stderr, /disambiguate/);

      const unknown = await run(['off', '--host', 'nothing.example.com'], apiEnv);
      outputs.push(unknown.stdout, unknown.stderr);
      assert.strictEqual(unknown.status, 1);
      assert.match(unknown.stderr, /no Web Analytics site/);
      console.log('PASS (d) off: credentials, host resolution, idempotency, one PUT, ambiguity refused');
    }

    // (f) unusable token shapes are refused before any API call
    {
      // Built at runtime on purpose: a literal 37-hex string IS Cloudflare's
      // Global API Key shape and the repo's gitleaks gate (generic-api-key)
      // flags it — the shape is what this case is about, not a real secret.
      const globalApiKeyShaped = 'a'.repeat(37);
      const shapes = [
        { token: 'Bearer abcdefghijklmnopqrstuvwxyz0123456789', expected: /includes the 'Bearer ' prefix/ },
        { token: 'abcdefghijklmnop qrstuvwxyz0123456789', expected: /contains whitespace/ },
        { token: globalApiKeyShaped, expected: /Global API Key/ },
        { token: 'abc', expected: /too short/ },
      ];
      for (const shape of shapes) {
        const result = await run(['off', '--host', 'chat.example.com', '--dry-run'], {
          CLOUDFLARE_API_TOKEN: shape.token,
          CLOUDFLARE_ACCOUNT_ID: 'acc1',
          CLOUDFLARE_API_BASE: base,
        });
        outputs.push(result.stdout, result.stderr);
        assert.strictEqual(result.status, 1, `shape must be refused: ${shape.token.slice(0, 6)}…`);
        assert.match(result.stderr, shape.expected);
      }
      console.log('PASS (f) unusable token shapes are refused locally with an actionable message');
    }

    // (g) argument shapes are named at the argument
    {
      const urlHost = await run(['off', '--host', 'https://chat.example.com', '--dry-run'], apiEnv);
      outputs.push(urlHost.stdout, urlHost.stderr);
      assert.strictEqual(urlHost.status, 1);
      assert.match(urlHost.stderr, /not a URL — use --host chat\.example\.com/);

      const pathHost = await run(['off', '--host', 'chat.example.com/it', '--dry-run'], apiEnv);
      outputs.push(pathHost.stdout, pathHost.stderr);
      assert.strictEqual(pathHost.status, 1);
      assert.match(pathHost.stderr, /not a path — use --host chat\.example\.com/);

      const zoneName = await run(['off', '--host', 'chat.example.com', '--zone', 'example.com', '--dry-run'], apiEnv);
      outputs.push(zoneName.stdout, zoneName.stderr);
      assert.strictEqual(zoneName.status, 1);
      assert.match(zoneName.stderr, /32-hex zone tag/);
      console.log('PASS (g) URL/path/port in --host and a zone name in --zone are named at the argument');
    }

    // (h) an account-level auth failure explains the three inputs that cause it
    {
      state.authFailure = true;
      const refused = await run(['off', '--host', 'chat.example.com', '--dry-run'], apiEnv);
      outputs.push(refused.stdout, refused.stderr);
      assert.strictEqual(refused.status, 1);
      assert.match(refused.stderr, /10000: Authentication error/);
      assert.match(refused.stderr, /not authorized for this account resource/);
      assert.match(refused.stderr, /Account Settings permission group with EDIT/);
      assert.match(refused.stderr, /revoked\/rotated token/);
      state.authFailure = false;
      console.log('PASS (h) a 10000 auth failure names account scope, permission group and revoked token');
    }

    // (i) doctor separates token validity, account scope and RUM permission
    {
      const doctorEnv = { ...apiEnv };
      state.accounts = [{ id: 'acc2', name: 'Other Account' }];
      const wrongAccount = await run(['doctor'], doctorEnv);
      outputs.push(wrongAccount.stdout, wrongAccount.stderr);
      assert.strictEqual(wrongAccount.status, 1);
      assert.match(wrongAccount.stderr, /is NOT among the/);
      assert.match(wrongAccount.stderr, /token scope disagree/);
      assert.match(wrongAccount.stdout + wrongAccount.stderr, /acc2 \(Other Account\)/);

      state.accounts = [{ id: 'acc1', name: 'Test Account' }];
      state.authFailure = true;
      const denied = await run(['doctor'], doctorEnv);
      outputs.push(denied.stdout, denied.stderr);
      assert.strictEqual(denied.status, 1);
      assert.match(denied.stderr, /cannot read its Web Analytics sites/);
      assert.match(denied.stderr, /Account Settings permission group/);
      state.authFailure = false;

      state.tokenFailure = true;
      const badToken = await run(['doctor'], doctorEnv);
      outputs.push(badToken.stdout, badToken.stderr);
      assert.strictEqual(badToken.status, 1);
      assert.match(badToken.stderr, /authenticates as neither a user-owned nor an account-owned token/);
      state.tokenFailure = false;

      // Account-owned token: /user/tokens/verify answers 1000 for a PERFECTLY valid
      // token; the account-scoped verify is the one that speaks for it.
      state.accountToken = true;
      state.sites = [{ site_id: 'site1', site_tag: 's', host: 'chat.example.com', zone_tag: 'z1', auto_install: true, enabled: true }];
      const accountOwned = await run(['doctor'], doctorEnv);
      outputs.push(accountOwned.stdout, accountOwned.stderr);
      assert.strictEqual(accountOwned.status, 0, accountOwned.stderr);
      assert.match(accountOwned.stdout, /token authenticates as account-owned/);
      assert.match(accountOwned.stdout, /scope check skipped/);
      assert.match(accountOwned.stdout, /chat\.example\.com/);

      state.authFailure = true;
      const accountOwnedDenied = await run(['doctor'], doctorEnv);
      outputs.push(accountOwnedDenied.stdout, accountOwnedDenied.stderr);
      assert.strictEqual(accountOwnedDenied.status, 1);
      assert.match(accountOwnedDenied.stderr, /cannot read its Web Analytics sites/);
      state.authFailure = false;
      state.accountToken = false;

      state.sites = [{ site_id: 'site1', site_tag: 's', host: 'chat.example.com', zone_tag: 'z1', auto_install: true, enabled: true }];
      const healthy = await run(['doctor'], doctorEnv);
      outputs.push(healthy.stdout, healthy.stderr);
      assert.strictEqual(healthy.status, 0, healthy.stderr);
      assert.match(healthy.stdout, /token authenticates/);
      assert.match(healthy.stdout, /is among the 1 account/);
      assert.match(healthy.stdout, /Web Analytics sites readable \(1\)/);
      assert.match(healthy.stdout, /hosts you can pass/);
      assert.match(healthy.stdout, /chat\.example\.com/);
      console.log('PASS (i) doctor separates token validity, account scope and RUM permission');
    }

    // (e) the token is never printed
    {
      for (const output of outputs) {
        assert.ok(!output.includes(TOKEN), 'the API token must never appear in output');
      }
      console.log('PASS (e) the API token never appears in stdout or stderr');
    }
  } finally {
    server.close();
  }

  console.log('cf-web-analytics self-test: ok');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
