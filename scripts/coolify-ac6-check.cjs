#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/coolify-ac6-check.cjs
 *
 * The machine half of the AC-6 checklist in docs/COOLIFY_TEMPLATE.md: a
 * zero-dependency verifier the operator runs against a deployed Coolify
 * Service. It proves the deploy reached a healthy state, that the setup wizard
 * is (pre) or is no longer (post) reachable, that no default credential works,
 * that the closed endpoints really are closed, and that the database really is
 * PostgreSQL 19 with pgvector 0.8.7.
 *
 * Invariants:
 *   - one named line per check (`PASS healthz`, `FAIL healthz (…)`), exit 1 on
 *     the first non-PASS result, exit 2 on a usage error;
 *   - a `429` from `authRateLimiter` is INCONCLUSIVE, never PASS;
 *   - a missing `docker` binary is a named FAIL, never a silent skip;
 *   - no Authorization header, no cookie printed, bodies truncated;
 *   - the only credential pair is the literal negative `admin/admin123`.
 *
 * Usage: node scripts/coolify-ac6-check.cjs --domain <url> --phase pre|post
 *          [--postgres-container <name>] [--json]
 * Exit 0 = AC6_OK · Exit 1 = at least one check did not PASS · 2 = usage error
 */

const { execFileSync } = require('node:child_process');

const USAGE =
  'Usage: node scripts/coolify-ac6-check.cjs --domain <url> --phase pre|post ' +
  '[--postgres-container <name>] [--json]';

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_BODY_CHARS = 200;
// loginSchema requires `username` (packages/shared/src/schemas/auth.schema.ts);
// sending `email` makes the route answer 400 before any credential comparison.
const DEFAULT_CREDENTIALS = { username: 'admin', password: 'admin123' };
const REGISTER_CLOSED_MESSAGE = 'Registration is disabled. Only admins can create users.';

/**
 * A usage error: bad flags, a bad domain, or an ambiguous container match.
 * `exitCode` is 2 so `main()` can distinguish it from a check failure.
 */
class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.exitCode = 2;
  }
}

/**
 * The result of one check. `toString()` returns the status token so callers
 * can compare loosely, while `detail` carries the reason on the printed line.
 * @param {'PASS'|'FAIL'|'INCONCLUSIVE'} status
 * @param {string|null} [detail]
 * @param {string|null} [name]  overrides the check name on the printed line
 * @returns {{status: string, detail: string|null, name: string|null, toString(): string}}
 */
function result(status, detail, name) {
  const value = {
    status,
    detail: detail || null,
    name: name || null,
    toString() {
      return status;
    },
  };
  return value;
}

/**
 * Truncate anything echoed to the console. Response bodies may carry more
 * than the operator needs; 200 characters is enough to read the status.
 * @param {string} text
 * @returns {string}
 */
function truncate(text) {
  const value = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  return value.length > MAX_BODY_CHARS ? value.slice(0, MAX_BODY_CHARS) + '…' : value;
}

/**
 * Build an absolute URL from the operator-supplied base. Never concatenate
 * strings: a base with a path or query must not leak into the check URL.
 * @param {string} base
 * @param {string} pathname
 * @returns {URL}
 */
function buildUrl(base, pathname) {
  try {
    return new URL(pathname, base);
  } catch {
    throw new UsageError('invalid --domain: ' + base);
  }
}

/**
 * Read and best-effort parse a response body. A non-JSON body is not an
 * exception here; each check decides whether that is a failure.
 * @param {Response} response
 * @returns {Promise<{text: string, body: any}>}
 */
async function readBody(response) {
  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { text: truncate(text), body };
}

/**
 * Fetch with the verifier's fixed posture: manual redirects (never follow a
 * Location an untrusted server chooses) and a timeout.
 * @param {string} base
 * @param {string} pathname
 * @param {object} [init]
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} [opts]
 * @returns {Promise<{response: Response, text: string, body: any}>}
 */
async function request(base, pathname, init, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const url = buildUrl(base, pathname);
  const response = await fetchImpl(url, {
    ...(init || {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeoutMs || DEFAULT_TIMEOUT_MS),
  });
  const { text, body } = await readBody(response);
  return { response, text, body };
}

/**
 * POST a JSON body. Shared by the three POST checks so the content type and
 * the absence of any Authorization header live in one place.
 * @param {string} base
 * @param {string} pathname
 * @param {unknown} payload
 * @param {object} opts
 */
function postJson(base, pathname, payload, opts) {
  return request(
    base,
    pathname,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    },
    opts,
  );
}

/**
 * GET /healthz — HTTP 200 and parsed `status === "ok"`. Byte equality is
 * wrong: SIM_INSTANCE_NONCE adds an `instanceNonce` field to a healthy body.
 * @param {string} base
 * @param {{fetchImpl?: typeof fetch, timeoutMs?: number}} [opts]
 */
async function checkHealthz(base, opts = {}) {
  let response;
  let text;
  let body;
  try {
    ({ response, text, body } = await request(base, '/healthz', undefined, opts));
  } catch (err) {
    if (err instanceof UsageError) throw err;
    return result('FAIL', 'request failed: ' + truncate(err && err.message));
  }
  if (response.status !== 200) {
    return result('FAIL', 'expected HTTP 200, got ' + response.status);
  }
  if (!body || typeof body !== 'object') {
    return result('FAIL', 'non-JSON body: ' + text);
  }
  if (body.status !== 'ok') {
    return result('FAIL', 'expected status "ok", got ' + JSON.stringify(body.status));
  }
  return result('PASS');
}

/**
 * GET /api/system/is-initialized and compare `setupWizardMode`.
 * @param {string} base
 * @param {'active'|'completed'} expected
 * @param {object} opts
 */
async function checkWizardMode(base, expected, opts = {}) {
  let response;
  let text;
  let body;
  try {
    ({ response, text, body } = await request(base, '/api/system/is-initialized', undefined, opts));
  } catch (err) {
    if (err instanceof UsageError) throw err;
    return result('FAIL', 'request failed: ' + truncate(err && err.message));
  }
  if (response.status !== 200) {
    return result('FAIL', 'expected HTTP 200, got ' + response.status + ' — ' + text);
  }
  if (!body || typeof body !== 'object') {
    return result('FAIL', 'non-JSON body: ' + text);
  }
  if (body.setupWizardMode !== expected) {
    return result(
      'FAIL',
      'expected setupWizardMode "' + expected + '", got ' + JSON.stringify(body.setupWizardMode),
    );
  }
  return result('PASS');
}

/**
 * Pre-phase wizard check: the wizard must still be reachable.
 * @param {string} base
 * @param {object} [opts]
 */
function checkWizardActive(base, opts = {}) {
  return checkWizardMode(base, 'active', opts);
}

/**
 * Post-phase wizard check: the wizard must be closed.
 * @param {string} base
 * @param {object} [opts]
 */
function checkWizardCompleted(base, opts = {}) {
  return checkWizardMode(base, 'completed', opts);
}

/**
 * POST /api/auth/login with the literal `admin`/`admin123` pair that must NOT
 * authenticate on a fresh instance. A 429 from `authRateLimiter` means the
 * check could not be concluded — report INCONCLUSIVE, never PASS.
 * @param {string} base
 * @param {object} [opts]
 */
async function checkDefaultCredentialRejected(base, opts = {}) {
  let response;
  let text;
  try {
    ({ response, text } = await postJson(base, '/api/auth/login', DEFAULT_CREDENTIALS, opts));
  } catch (err) {
    if (err instanceof UsageError) throw err;
    return result('FAIL', 'request failed: ' + truncate(err && err.message));
  }
  if (response.status === 429) {
    return result('INCONCLUSIVE', '429 rate limit; re-run later');
  }
  if (response.status === 401) {
    return result('PASS');
  }
  // Never echo an auth response body: a misbehaving instance that answers 200
  // would put a minted JWT in the operator's output (and into 266-UAT.md).
  return result('FAIL', 'expected 401, got ' + response.status + ' (auth body redacted)');
}

/**
 * POST /api/system/initialize — after setup the outer gate answers 404 with
 * exactly `{"error":"Not found"}`. Both the status and the body are required.
 * @param {string} base
 * @param {object} [opts]
 */
async function checkInitializeClosed(base, opts = {}) {
  let response;
  let text;
  let body;
  try {
    ({ response, text, body } = await postJson(base, '/api/system/initialize', {}, opts));
  } catch (err) {
    if (err instanceof UsageError) throw err;
    return result('FAIL', 'request failed: ' + truncate(err && err.message));
  }
  if (response.status !== 404) {
    return result('FAIL', 'expected 404, got ' + response.status + ' (auth body redacted)');
  }
  if (!body || typeof body !== 'object' || body.error !== 'Not found') {
    // The initialize route can mint a token on success; report the shape only.
    return result('FAIL', 'expected {"error":"Not found"}, got a different body');
  }
  return result('PASS');
}

/**
 * POST /api/auth/register with `{}` — a closed instance answers 403 with the
 * byte-exact informative message. `register` shares `authRateLimiter` with
 * login, so a 429 is INCONCLUSIVE, never PASS.
 * @param {string} base
 * @param {object} [opts]
 */
async function checkRegisterClosed(base, opts = {}) {
  let response;
  let text;
  let body;
  try {
    ({ response, text, body } = await postJson(base, '/api/auth/register', {}, opts));
  } catch (err) {
    if (err instanceof UsageError) throw err;
    return result('FAIL', 'request failed: ' + truncate(err && err.message));
  }
  if (response.status === 429) {
    return result('INCONCLUSIVE', '429 rate limit; re-run later');
  }
  if (response.status !== 403) {
    return result('FAIL', 'expected 403, got ' + response.status + (text ? ' — ' + text : ''));
  }
  if (!body || typeof body !== 'object' || body.error !== REGISTER_CLOSED_MESSAGE) {
    return result('FAIL', 'unexpected 403 body: ' + text);
  }
  return result('PASS');
}

/**
 * Format one check result as the single line the operator copies into the UAT
 * registry. The name override lets a failure name `docker` instead of the
 * check that could not run.
 * @param {string} name
 * @param {{status: string, detail: string|null, name: string|null}} value
 * @returns {string}
 */
function formatLine(name, value) {
  const label = value.name || name;
  return value.status + ' ' + label + (value.detail ? ' (' + value.detail + ')' : '');
}

// A container name comes from argv or from `docker ps`; it reaches
// `execFileSync` as an argument, never a shell string, but it is still
// validated so a stray metacharacter cannot be mistaken for a supported name.
const CONTAINER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const POSTGRES_SERVICE_FILTER = 'label=com.docker.compose.service=postgres';
const POSTGRES_USER = 'simmetricchat';
const POSTGRES_DB = 'simmetricchat';
const PG_MAJOR = '19';
const PGVECTOR_VERSION = '0.8.7';

/**
 * Reject a container name before it reaches Docker. A usage error (exit 2)
 * is the only safe outcome for an unusable name.
 * @param {unknown} name
 */
function assertSafeContainerName(name) {
  if (typeof name !== 'string' || !CONTAINER_NAME_RE.test(name)) {
    throw new UsageError('invalid --postgres-container: ' + JSON.stringify(name));
  }
}

/** First non-empty line of a stderr blob, truncated for the printed line. */
function firstLine(text) {
  const line = String(text || '')
    .split('\n')
    .map((value) => value.trim())
    .find(Boolean);
  return line ? truncate(line) : '';
}

/**
 * Run a Docker command through the injected exec. Returns a discriminated
 * result instead of throwing: ENOENT is named for the caller, never a skip.
 * @param {Function} execImpl
 * @param {string[]} args
 * @returns {{ok: true, stdout: string}|{ok: false, detail?: string, dockerMissing?: boolean}}
 */
function runDocker(execImpl, args) {
  try {
    const out = execImpl('docker', args, { encoding: 'utf8', timeout: 15000 });
    if (out && typeof out === 'object' && 'status' in out) {
      if (out.status !== 0) {
        return { ok: false, detail: firstLine(out.stderr) || 'exit ' + out.status };
      }
      return { ok: true, stdout: String(out.stdout || '') };
    }
    return { ok: true, stdout: String(out == null ? '' : out) };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, dockerMissing: true };
    return { ok: false, detail: truncate(err && err.message) };
  }
}

/**
 * Discover the PostgreSQL container. Coolify generates `container_name`, so
 * the template omits it; the Compose label is the stable identity. More than
 * one match is ambiguous and must be resolved with the explicit flag.
 * @param {{execImpl?: Function}} [opts]
 * @returns {{status: string, container?: string, detail: string|null, name: string|null}}
 */
function resolvePostgresContainer(opts = {}) {
  const execImpl = opts.execImpl || execFileSync;
  const listed = runDocker(execImpl, [
    'ps',
    '--filter',
    POSTGRES_SERVICE_FILTER,
    '--format',
    '{{.Names}}',
  ]);
  if (!listed.ok) {
    if (listed.dockerMissing) return result('FAIL', 'binary not found on PATH', 'docker');
    return result('FAIL', listed.detail, 'postgres-container');
  }
  const names = listed.stdout
    .split('\n')
    .map((value) => value.trim())
    .filter(Boolean);
  if (names.length === 0) {
    return result(
      'FAIL',
      'no running postgres container (' + POSTGRES_SERVICE_FILTER + '); pass --postgres-container <name>',
      'postgres-container',
    );
  }
  if (names.length > 1) {
    throw new UsageError(
      'multiple postgres containers found (' +
        names.join(', ') +
        '); pass --postgres-container <name>',
    );
  }
  return { status: 'PASS', container: names[0], detail: null, name: null };
}

/**
 * Check PostgreSQL 19 and pgvector 0.8.7 on the deployed container. Two
 * `psql -tAc` queries through `docker exec` with an argument array.
 * @param {string} container
 * @param {{execImpl?: Function}} [opts]
 * @returns {{status: string, detail: string|null, name: string|null}}
 */
function checkPostgresVersion(container, opts = {}) {
  assertSafeContainerName(container);
  const execImpl = opts.execImpl || execFileSync;
  const psqlArgs = ['exec', container, 'psql', '-U', POSTGRES_USER, '-d', POSTGRES_DB, '-tAc'];

  const version = runDocker(execImpl, psqlArgs.concat('SHOW server_version;'));
  if (!version.ok) {
    if (version.dockerMissing) return result('FAIL', 'binary not found on PATH', 'docker');
    return result('FAIL', version.detail);
  }
  const rawVersion = version.stdout.trim();
  const major = (rawVersion.match(/^(\d+)/) || [])[1];
  if (major !== PG_MAJOR) {
    return result('FAIL', 'expected PostgreSQL major ' + PG_MAJOR + ', got ' + (rawVersion || '(empty)'));
  }

  const ext = runDocker(
    execImpl,
    psqlArgs.concat("SELECT extversion FROM pg_extension WHERE extname='vector';"),
  );
  if (!ext.ok) {
    if (ext.dockerMissing) return result('FAIL', 'binary not found on PATH', 'docker');
    return result('FAIL', ext.detail);
  }
  const extVersion = ext.stdout.trim();
  if (extVersion !== PGVECTOR_VERSION) {
    return result('FAIL', 'expected pgvector ' + PGVECTOR_VERSION + ', got ' + (extVersion || '(empty)'));
  }

  return result('PASS');
}

/**
 * Run the check set for a phase, in order, printing one line per check.
 * Every check runs even after a failure so the operator sees the whole
 * picture; the return code is 1 when any check is not PASS.
 * @param {string} base
 * @param {'pre'|'post'} phase
 * @param {object} [opts]
 * @returns {Promise<number>} 0 when every check PASSed, 1 otherwise
 */
async function runPhase(base, phase, opts = {}) {
  if (phase !== 'pre' && phase !== 'post') {
    throw new UsageError('--phase must be pre or post');
  }
  const checks = [];
  checks.push(['healthz', () => checkHealthz(base, opts)]);
  if (phase === 'pre') {
    checks.push(['wizard-active', () => checkWizardActive(base, opts)]);
  } else {
    checks.push(['wizard-completed', () => checkWizardCompleted(base, opts)]);
  }
  checks.push(['default-credential', () => checkDefaultCredentialRejected(base, opts)]);
  if (phase === 'post') {
    checks.push(['initialize-closed', () => checkInitializeClosed(base, opts)]);
    checks.push(['register-closed', () => checkRegisterClosed(base, opts)]);
    checks.push([
      'postgres-version',
      async () => {
        let container = opts.postgresContainer;
        if (!container) {
          const resolved = await resolvePostgresContainer(opts);
          if (resolved.status !== 'PASS') return resolved;
          container = resolved.container;
        }
        return checkPostgresVersion(container, opts);
      },
    ]);
  }

  const log = opts.log || ((line) => console.log(line));
  const results = [];
  let failed = false;

  for (const [name, run] of checks) {
    let value;
    try {
      value = await run();
    } catch (err) {
      if (err instanceof UsageError) throw err;
      value = result('FAIL', 'check threw: ' + truncate(err && err.message));
    }
    if (value.status !== 'PASS') failed = true;
    results.push({ name, status: value.status, detail: value.detail, label: value.name || name });
    if (!opts.json) log(formatLine(name, value));
  }

  if (opts.json) {
    log(JSON.stringify({ phase, ok: !failed, results }, null, 2));
  }

  return failed ? 1 : 0;
}

/**
 * Parse argv. Any missing/unknown/invalid flag raises a UsageError so `main`
 * can print the usage line and exit 2.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const args = { json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--json') {
      args.json = true;
    } else if (flag === '--domain' || flag === '--phase' || flag === '--postgres-container') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(flag + ' requires a value');
      }
      i += 1;
      if (flag === '--domain') args.domain = value;
      else if (flag === '--phase') args.phase = value;
      else args.postgresContainer = value;
    } else {
      throw new UsageError('unknown argument: ' + flag);
    }
  }
  if (!args.domain) throw new UsageError('--domain is required');
  if (args.phase !== 'pre' && args.phase !== 'post') {
    throw new UsageError('--phase must be pre or post');
  }
  let parsed;
  try {
    parsed = new URL(args.domain);
  } catch {
    throw new UsageError('invalid --domain: ' + args.domain);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new UsageError('invalid --domain: ' + args.domain);
  }
  return args;
}

/**
 * CLI entry point.
 * @param {string[]} [argv] defaults to process.argv.slice(2)
 * @returns {Promise<number>} process exit code
 */
async function main(argv) {
  let args;
  try {
    args = parseArgs(argv || process.argv.slice(2));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      console.error(USAGE);
      return 2;
    }
    throw err;
  }

  try {
    return await runPhase(args.domain, args.phase, {
      json: args.json,
      postgresContainer: args.postgresContainer,
    });
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      console.error(USAGE);
      return 2;
    }
    throw err;
  }
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error(err && err.stack ? err.stack : String(err));
      process.exit(1);
    });
}

module.exports = {
  UsageError,
  result,
  truncate,
  buildUrl,
  request,
  postJson,
  checkHealthz,
  checkWizardMode,
  checkWizardActive,
  checkWizardCompleted,
  checkDefaultCredentialRejected,
  checkInitializeClosed,
  checkRegisterClosed,
  assertSafeContainerName,
  runDocker,
  resolvePostgresContainer,
  checkPostgresVersion,
  formatLine,
  runPhase,
  parseArgs,
  main,
  USAGE,
  DEFAULT_CREDENTIALS,
  REGISTER_CLOSED_MESSAGE,
};
