#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/cf-web-analytics.cjs
 *
 * The two halves of the Phase 260 deploy prerequisite (WIDGET-02 /
 * T-260-03) that used to be a dashboard-only gesture:
 *
 *   check --url <widget document URL>   prove the DEPLOYED document carries no
 *                                       third-party script and no widened
 *                                       script-src. No credentials.
 *   off   --host <hostname>             disable Cloudflare Web Analytics for
 *                                       that hostname through the public API.
 *                                       Needs a token (see below).
 *
 * Why this exists: the loader document is served with a strict CSP whose
 * `script-src` is exactly the request origin plus `'unsafe-inline'`. Cloudflare
 * Web Analytics injects `static.cloudflareinsights.com` into that HTML, which
 * the policy blocks — the widget keeps working, but the embed logs a CSP
 * violation. Widening `script-src` is NOT a remedy (a test pins the directive),
 * so the only fix is turning the injection off. That toggle is account-scoped
 * (`/accounts/{account_id}/rum/site_info`), so it lives here instead of in the
 * widget's own documentation check.
 *
 * `check` is fail-closed by design: an unreachable document, a non-2xx answer,
 * or a document without a `Content-Security-Policy` header is NOT a pass — it
 * exits 2. A check that cannot see the thing it guards must never read green.
 *
 * Credentials (env only, never committed, never printed):
 *   CLOUDFLARE_API_TOKEN    API token carrying the **Account Settings** permission
 *                           group with EDIT (the RUM `site_info` API accepts
 *                           "Account Settings Read" for reads and "Account
 *                           Settings Write" for the update — Edit covers both).
 *                           Scope it to the one account below; no zone
 *                           permission is needed (sites are matched by host).
 *   CLOUDFLARE_ACCOUNT_ID   the account that owns the Web Analytics site
 *   CLOUDFLARE_API_BASE     optional; defaults to
 *                           https://api.cloudflare.com/client/v4 (test seam)
 *
 * Exit codes: 0 = ok · 1 = violation / refusal · 2 = could not check (fail closed)
 *
 * Usage:
 *   node scripts/cf-web-analytics.cjs check --url https://chat.example.com/widget/<id>
 *   node scripts/cf-web-analytics.cjs off --host chat.example.com --dry-run
 *   node scripts/cf-web-analytics.cjs off --host chat.example.com --zone <zone_tag>
 *
 * Zero dependencies (global fetch). Self-test: scripts/cf-web-analytics.test.cjs
 */

const CF_API_BASE_DEFAULT = 'https://api.cloudflare.com/client/v4';
const FETCH_TIMEOUT_MS = 10_000;
const MAX_PAGES = 20;
const PER_PAGE = 50;

function fail(message, code = 1) {
  process.stderr.write(`[cf-web-analytics] ${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token.startsWith('--')) {
      const key = token.slice(2);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        fail(`missing value for --${key}`);
      }
      args[key] = value;
      i += 1;
    } else {
      args._.push(token);
    }
  }
  return args;
}

// ---------------------------------------------------------------------------
// check — the deployed document must load nothing but its own scripts
// ---------------------------------------------------------------------------

/** Every `<script src>` in the document, resolved against the document URL. */
function collectScriptSources(html, baseUrl) {
  const sources = [];
  const tagPattern = /<script\b[^>]*>/gi;
  const srcPattern = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
  for (const [tag] of html.matchAll(tagPattern)) {
    const match = srcPattern.exec(tag);
    if (!match) continue; // inline script — permitted by 'unsafe-inline'
    const raw = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (raw === '') continue;
    let resolved;
    try {
      resolved = new URL(raw, baseUrl);
    } catch {
      sources.push({ raw, origin: null, reason: 'unparseable src' });
      continue;
    }
    sources.push({ raw, origin: resolved.origin, url: resolved.href });
  }
  return sources;
}

/**
 * `script-src` violations across every policy in the header.
 *
 * Multiple CSP headers are joined by fetch with ", " — CSP separates policies
 * with commas and directives with semicolons, so both levels are split here.
 * Only the documented shape is accepted: the request origin and
 * `'unsafe-inline'`. Any other source expression is drift.
 */
function collectCspViolations(cspHeader, documentOrigin) {
  const violations = [];
  if (!cspHeader) {
    return [{ directive: 'content-security-policy', token: '(missing)', reason: 'no CSP header on the document' }];
  }
  const allowed = new Set([documentOrigin, "'unsafe-inline'"]);
  const policies = cspHeader.split(',');
  let sawScriptSrc = false;
  for (const policy of policies) {
    for (const directive of policy.split(';')) {
      const parts = directive.trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) continue;
      if (parts[0].toLowerCase() !== 'script-src') continue;
      sawScriptSrc = true;
      for (const token of parts.slice(1)) {
        if (!allowed.has(token)) {
          violations.push({ directive: 'script-src', token, reason: 'source expression outside origin + unsafe-inline' });
        }
      }
    }
  }
  if (!sawScriptSrc) {
    violations.push({ directive: 'script-src', token: '(missing)', reason: 'no script-src directive on the document' });
  }
  return violations;
}

async function runCheck(args) {
  const url = args.url;
  if (!url) fail('check requires --url <document URL>');

  let response;
  try {
    response = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    // Cannot look is not a pass.
    fail(`could not fetch ${url}: ${error.message}`, 2);
  }
  if (!response.ok) {
    fail(`could not check ${url}: HTTP ${response.status}`, 2);
  }

  const documentUrl = response.url || url;
  let documentOrigin;
  try {
    documentOrigin = new URL(documentUrl).origin;
  } catch {
    fail(`could not parse the document URL ${documentUrl}`, 2);
  }

  const html = await response.text();

  // A 200 is not proof of WHICH document answered. The widget loader emits
  // `/widget/app.js` and `#widget-config`; the site that embeds the widget often
  // answers `/widget/<id>` with its own SPA shell (a real deployment does). Judging
  // that page's CSP would be a false accusation, so an unrecognised document is
  // "could not look" (exit 2), never a CSP or beacon verdict.
  const looksLikeWidget = /\/widget\/app\.js/.test(html) || /id=["']widget-config["']/.test(html);
  if (!looksLikeWidget) {
    const contentType = response.headers.get('content-type') || 'unknown content-type';
    fail(
      `the URL did not return the widget document — no "/widget/app.js" and no #widget-config marker ` +
        `(HTTP ${response.status}, ${contentType}, ${Buffer.byteLength(html)} bytes at ${documentUrl}).\n` +
        '  point --url at the WIDGET SERVICE origin that serves /widget/:widgetId, not at the site that embeds it.',
      2,
    );
  }

  const scripts = collectScriptSources(html, documentUrl);
  const crossOrigin = scripts.filter((script) => script.origin !== documentOrigin);
  const csp = response.headers.get('content-security-policy');
  const cspViolations = collectCspViolations(csp, documentOrigin);

  if (crossOrigin.length === 0 && cspViolations.length === 0) {
    process.stdout.write(
      `[cf-web-analytics] check OK — ${documentUrl}\n` +
        `  scripts: ${scripts.length} same-origin, 0 third-party\n` +
        `  script-src: ${documentOrigin} 'unsafe-inline'\n`,
    );
    return 0;
  }

  process.stderr.write(`[cf-web-analytics] check FAILED — ${documentUrl}\n`);
  for (const script of crossOrigin) {
    const beacon = /cloudflareinsights\.com/i.test(script.raw);
    process.stderr.write(
      `  third-party script${beacon ? ' (Cloudflare Web Analytics beacon)' : ''}: ${script.raw}\n`,
    );
  }
  for (const violation of cspViolations) {
    process.stderr.write(`  CSP ${violation.directive}: ${violation.token} — ${violation.reason}\n`);
  }
  process.stderr.write(
    '  remedy: turn Web Analytics off for this hostname (see docs/WIDGET.md),\n' +
      '  never widen script-src.\n',
  );
  return 1;
}

// ---------------------------------------------------------------------------
// off — disable the Web Analytics site that owns a hostname
// ---------------------------------------------------------------------------

function apiBase() {
  return (process.env.CLOUDFLARE_API_BASE || CF_API_BASE_DEFAULT).replace(/\/+$/, '');
}

/** A Cloudflare API call. The token never appears in an error or a log line. */
async function callCloudflare(pathname, init = {}) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const headers = { ...(init.headers || {}), Authorization: `Bearer ${token}` };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(`${apiBase()}${pathname}`, { ...init, headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (error) {
    throw new Error(`request to ${pathname} failed: ${error.message}`);
  }

  const body = await response.json().catch(() => null);
  if (!response.ok || !body || body.success === false) {
    const errors = Array.isArray(body?.errors) ? body.errors : [];
    const messages = errors.length > 0
      ? errors.map((entry) => `${entry.code}: ${entry.message}`).join('; ')
      : `HTTP ${response.status}`;
    // 1000 / 10000 on an account-scoped resource are Cloudflare's deliberately
    // vague authentication answers. Name the three inputs that produce them so
    // the fix does not require guessing (the values themselves stay unprinted).
    const authFailure = errors.some((entry) => entry.code === 1000 || entry.code === 10000);
    const hint = authFailure && pathname.startsWith('/accounts/')
      ? '\n  the token authenticated but is not authorized for this account resource:\n' +
        '   · the token\'s Account Resources must include CLOUDFLARE_ACCOUNT_ID\n' +
        '   · the token needs the Account Settings permission group with EDIT\n' +
        '   · a revoked/rotated token or a different account id produces the same answer'
      : '';
    const error = new Error(`${pathname} refused: ${messages}${hint}`);
    error.code = errors[0]?.code;
    error.status = response.status;
    throw error;
  }
  return body.result;
}

async function listSites(accountId) {
  const sites = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const batch = await callCloudflare(
      `/accounts/${encodeURIComponent(accountId)}/rum/site_info/list?per_page=${PER_PAGE}&page=${page}`,
    );
    if (!Array.isArray(batch)) return sites;
    sites.push(...batch);
    if (batch.length < PER_PAGE) return sites;
  }
  throw new Error(`more than ${MAX_PAGES * PER_PAGE} Web Analytics sites — narrow with --zone`);
}

/**
 * Reject the token SHAPES that can never authenticate as `Bearer <token>`.
 *
 * Cloudflare answers all of them with the same useless `1000: Invalid API
 * Token`, so the message has to come from here. Only shape facts are inspected
 * — the value itself is never echoed, sliced or logged.
 *
 * Returns a human-readable problem, or null when the shape is plausible.
 */
function tokenShapeProblem(token) {
  if (!token) {
    return 'CLOUDFLARE_API_TOKEN is empty — export it in THIS shell (the script never reads .env)';
  }
  if (/^Bearer\s+/i.test(token)) {
    return "CLOUDFLARE_API_TOKEN includes the 'Bearer ' prefix — pass the bare token value";
  }
  if (/\s/.test(token)) {
    return 'CLOUDFLARE_API_TOKEN contains whitespace or a line break — re-copy the bare value';
  }
  if (/^[0-9a-f]{37}$/i.test(token)) {
    return (
      'CLOUDFLARE_API_TOKEN looks like a Global API Key (37 hex chars), which is not a Bearer ' +
      'token — create an API Token with Account Settings: Edit (docs/WIDGET.md)'
    );
  }
  if (token.length < 20) {
    return `CLOUDFLARE_API_TOKEN is too short (${token.length} chars) — an API token is ~40; ` +
      'a Token ID is not a Token value';
  }
  return null;
}

/**
 * `--host` is matched by EXACT string equality against the Web Analytics site's
 * `host`, so a URL, a path or a port can never match and would fail later as
 * "no site found" — name the mistake at the argument instead.
 */
function hostShapeProblem(host) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(host)) {
    return `--host takes the bare hostname, not a URL — use --host ${host.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0]}`;
  }
  if (host.includes('/')) {
    return `--host takes the bare hostname, not a path — use --host ${host.split('/')[0]}`;
  }
  if (/\s/.test(host)) {
    return '--host must not contain whitespace';
  }
  if (host.includes(':')) {
    return `--host takes the hostname without a port — use --host ${host.split(':')[0]}`;
  }
  return null;
}

/**
 * Diagnose the three inputs separately, because Cloudflare answers all of them
 * with the same `10000: Authentication error`:
 *
 *   1. is the token a token at all?      GET /user/tokens/verify
 *   2. can it see that account?          GET /accounts
 *   3. can it read RUM for that account? GET /accounts/{id}/rum/site_info/list
 *
 * Step 2 is the one that separates "wrong account id" from "no account-level
 * permission": a token scoped to another account still authenticates (step 1
 * passes) but the account id is not in its account list.
 *
 * Success prints every Web Analytics host the account exposes — the exact
 * strings `off --host` matches against.
 */
async function runDoctor() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const shape = tokenShapeProblem(token);
  if (shape) fail(shape);
  if (!accountId) fail('doctor requires CLOUDFLARE_ACCOUNT_ID');

  const lines = [];
  const step = (ok, text) => lines.push(`${ok ? '✓' : '✗'} ${text}`);

  // Cloudflare has TWO token kinds with DIFFERENT verify endpoints: a user-owned
  // token (My Profile → API Tokens) verifies at /user/tokens/verify, an
  // account-owned one (the account's API Tokens page) at
  // /accounts/{id}/tokens/verify. Asking the wrong one answers `1000: Invalid API
  // Token` for a perfectly valid token, so both are tried before concluding.
  let tokenKind = null;
  let verified = null;
  try {
    verified = await callCloudflare('/user/tokens/verify');
    tokenKind = 'user-owned';
  } catch (userError) {
    if (userError.code !== 1000) {
      fail(`the token does not authenticate at all — ${userError.message}\n` + lines.join('\n'));
    }
    try {
      verified = await callCloudflare(`/accounts/${encodeURIComponent(accountId)}/tokens/verify`);
      tokenKind = 'account-owned';
    } catch (accountError) {
      process.stderr.write(`${lines.join('\n')}\n`);
      fail(
        'the token authenticates as neither a user-owned nor an account-owned token:\n' +
          `  /user/tokens/verify → ${userError.message.split('refused: ')[1] ?? userError.message}\n` +
          `  /accounts/{id}/tokens/verify → ${accountError.message.split('refused: ')[1] ?? accountError.message}\n` +
          '  re-create the token and copy its VALUE at creation time (Cloudflare shows it once).',
      );
    }
  }
  step(true, `token authenticates as ${tokenKind} (status ${verified?.status ?? 'unknown'})`);

  if (tokenKind === 'user-owned') {
    let accounts;
    try {
      accounts = await callCloudflare('/accounts?per_page=50&page=1');
    } catch (error) {
      process.stderr.write(`${lines.join('\n')}\n`);
      fail(
        `the token cannot list accounts — ${error.message}\n` +
          '  the token needs an ACCOUNT-level permission: Account Settings (Read or Edit).\n' +
          '  A token holding only zone permissions authenticates and still answers like this.',
      );
    }

    const visible = Array.isArray(accounts) ? accounts : [];
    const known = visible.some((entry) => entry && entry.id === accountId);
    step(known, known
      ? `account ${accountId} is among the ${visible.length} account(s) this token can see`
      : `account ${accountId} is NOT among the ${visible.length} account(s) this token can see: ` +
        `${visible.map((entry) => `${entry.id} (${entry.name ?? 'unnamed'})`).join(', ') || '(none)'}`);
    if (!known) {
      process.stderr.write(`${lines.join('\n')}\n`);
      fail(
        'the account id and the token scope disagree — copy the id from the dashboard URL\n' +
          '  (dash.cloudflare.com/<account_id>) or widen the token\'s Account Resources.',
      );
    }
  } else {
    step(true, 'account-owned token: it is bound to this account by construction (scope check skipped)');
  }

  let sites;
  try {
    sites = await listSites(accountId);
  } catch (error) {
    process.stderr.write(`${lines.join('\n')}\n`);
    fail(
      `the token sees the account but cannot read its Web Analytics sites — ${error.message}\n` +
        '  add the Account Settings permission group (Read is enough to list; EDIT to disable).',
    );
  }

  step(true, `Web Analytics sites readable (${sites.length})`);
  process.stdout.write(`${lines.join('\n')}\n`);
  if (sites.length === 0) {
    process.stdout.write('  no Web Analytics site exists for this account — nothing injects the beacon\n');
    return 0;
  }
  process.stdout.write('  hosts you can pass to `off --host`:\n');
  for (const site of sites) {
    process.stdout.write(
      `    ${site.host}  (zone ${site.zone_tag}, auto_install=${site.auto_install}, enabled=${site.enabled})\n`,
    );
  }
  return 0;
}

async function runOff(args) {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const shape = tokenShapeProblem(token);
  if (shape) fail(shape);
  if (!accountId) fail('off requires CLOUDFLARE_ACCOUNT_ID');
  if (!args.host) fail('off requires --host <hostname served by the widget origin>');
  const hostProblem = hostShapeProblem(args.host);
  if (hostProblem) fail(hostProblem);
  if (args.zone && !/^[0-9a-f]{32}$/i.test(args.zone)) {
    fail('--zone takes the 32-hex zone tag (found on the zone overview page), not a zone name');
  }

  let sites;
  try {
    sites = await listSites(accountId);
  } catch (error) {
    fail(error.message);
  }

  const matches = sites.filter(
    (site) => site && site.host === args.host && (!args.zone || site.zone_tag === args.zone),
  );
  if (matches.length === 0) {
    fail(`no Web Analytics site found for host ${args.host}${args.zone ? ` (zone ${args.zone})` : ''}`);
  }
  if (matches.length > 1) {
    fail(
      `${matches.length} Web Analytics sites match host ${args.host} — disambiguate with --zone <zone_tag>`,
    );
  }

  const site = matches[0];
  const identity = `site ${site.site_id} (host ${site.host}, zone ${site.zone_tag})`;

  // auto_install false means the snippet is never injected on its own: the
  // prerequisite already holds and the API rejects `enabled` without it.
  if (site.auto_install !== true) {
    process.stdout.write(
      `[cf-web-analytics] nothing to do — ${identity} has auto_install=false (no automatic injection)\n`,
    );
    return 0;
  }
  if (site.enabled === false) {
    process.stdout.write(`[cf-web-analytics] already off — ${identity}\n`);
    return 0;
  }
  if (args.dryRun) {
    process.stdout.write(`[cf-web-analytics] would disable — ${identity}\n`);
    return 0;
  }

  let updated;
  try {
    updated = await callCloudflare(
      `/accounts/${encodeURIComponent(accountId)}/rum/site_info/${encodeURIComponent(site.site_id)}`,
      { method: 'PUT', body: JSON.stringify({ enabled: false }) },
    );
  } catch (error) {
    fail(error.message);
  }

  if (!updated || updated.enabled !== false) {
    fail(`the API accepted the update but the site still reads enabled (${identity})`);
  }
  process.stdout.write(`[cf-web-analytics] disabled — ${identity}\n`);
  return 0;
}

// ---------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  if (command === 'check') process.exit(await runCheck(args));
  if (command === 'off') process.exit(await runOff(args));
  if (command === 'doctor') process.exit(await runDoctor());
  fail(
    'usage:\n' +
      '  node scripts/cf-web-analytics.cjs check --url <widget document URL>\n' +
      '  node scripts/cf-web-analytics.cjs off --host <bare-hostname> [--zone <zone_tag>] [--dry-run]\n' +
      '  node scripts/cf-web-analytics.cjs doctor\n' +
      '  (--host is matched exactly: no scheme, no path, no port)',
    args.help ? 0 : 1,
  );
}

main().catch((error) => fail(error?.message || String(error)));
