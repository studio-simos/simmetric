#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/smoke-desktop.cjs
 *
 * Headless proof of the packaged desktop boot path (TAURI-01, D-05, D-12).
 *
 * Runs *inside* the distro container as a non-root user, under
 * `dbus-run-session` + `xvfb-run` (the matrix supplies both; when DISPLAY is
 * unset this script re-execs itself under them). It launches the artifact,
 * waits for `<data>/runtime.json`, then drives the product's own endpoints:
 *
 *   1. GET  <nitro>/healthz                 — carries the per-process nonce
 *   2. GET  /api/system/is-initialized      — false on a fresh data dir
 *   3. POST /api/system/initialize          — the real `/setup` wizard payload
 *   4. GET  /api/system/is-initialized      — true afterwards
 *   5. login → project → workspace → upload → document `completed`
 *   6. vector proof: pgvector `chunk_vectors_384` + HNSW via the bundled
 *      psql on the trust socket, or the collector `/api/ingest/query` path
 *   7. air-gap / loopback / no-secret-in-argv assertions
 *   8. SIGTERM the app → every child and PostgreSQL are gone
 *
 * Zero dependencies. `main()` returns (a Promise of) the exit code; helpers
 * are exported for the network-free `--self-test`.
 *
 * Usage:
 *   node scripts/tauri/smoke-desktop.cjs --binary <path> --rag-provider pgvector|lancedb
 *   node scripts/tauri/smoke-desktop.cjs --self-test
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const APP_DIR_NAME = 'simmetric-chat';
const PG_MAJOR = '19';
const PG_SUPERUSER = 'simmetricchat';
const PG_DATABASE = 'simmetricchat';
const WIZARD = {
  username: 'desktopadmin',
  email: 'desktop@example.invalid',
  password: 'Desktop-Spike-1',
};
const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
const RUNTIME_TIMEOUT_MS = 240_000;
const DOCUMENT_TIMEOUT_MS = 240_000;
const SHUTDOWN_TIMEOUT_MS = 30_000;

/* ───────────────────────────── arg parsing ──────────────────────────── */

function parseArgs(argv) {
  const opts = { ragProvider: 'lancedb', selfTest: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--self-test') {
      opts.selfTest = true;
    } else if (arg === '--binary') {
      opts.binary = argv[(index += 1)];
    } else if (arg === '--rag-provider') {
      opts.ragProvider = argv[(index += 1)];
    } else if (arg === '--resource-root') {
      opts.resourceRoot = argv[(index += 1)];
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  if (opts.selfTest) return opts;
  if (!opts.binary) return { error: '--binary <path> is required' };
  if (!['lancedb', 'pgvector'].includes(opts.ragProvider)) {
    return { error: '--rag-provider must be lancedb or pgvector' };
  }
  return opts;
}

/* ───────────────────────────── small helpers ────────────────────────── */

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function isAlive(pid) {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const state = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0];
    return state !== 'Z';
  } catch {
    return false;
  }
}

function readEnviron(pid) {
  const out = {};
  try {
    const raw = fs.readFileSync(`/proc/${pid}/environ`);
    for (const entry of raw.toString('utf8').split('\0')) {
      if (!entry) continue;
      const equals = entry.indexOf('=');
      if (equals > 0) out[entry.slice(0, equals)] = entry.slice(equals + 1);
    }
  } catch {
    // A process that exited between the pid scan and the read is not an error.
  }
  return out;
}

function readCmdline(pid) {
  try {
    return fs
      .readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      .split('\0')
      .filter(Boolean)
      .join(' ');
  } catch {
    return '';
  }
}

function listPids() {
  return fs
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .map(Number);
}

function processBasename(pid) {
  const cmdline = readCmdline(pid);
  if (!cmdline) return '';
  return path.basename(cmdline.split(' ')[0]);
}

function findProcess({ basename, home }) {
  for (const pid of listPids()) {
    if (processBasename(pid) !== basename) continue;
    const env = readEnviron(pid);
    if (home && env.HOME !== home) continue;
    return pid;
  }
  return null;
}

function pgEnv(rgRoot) {
  const libDir = path.join(rgRoot, 'usr', 'lib', 'x86_64-linux-gnu');
  const pgLib = path.join(rgRoot, 'usr', 'lib', 'postgresql', PG_MAJOR, 'lib');
  const existing = process.env.LD_LIBRARY_PATH;
  return {
    ...process.env,
    LD_LIBRARY_PATH: [libDir, pgLib, existing].filter(Boolean).join(':'),
  };
}

function pgBin(rgRoot, name) {
  return path.join(rgRoot, 'usr', 'lib', 'postgresql', PG_MAJOR, 'bin', name);
}

/** Parse one `ss -ltnpH` line. Returns null for noise. */
function parseSsLine(line) {
  const trimmed = String(line).trim();
  if (!trimmed.startsWith('LISTEN')) return null;
  const fields = trimmed.split(/\s+/);
  const local = fields[3];
  if (!local) return null;
  const separator = local.lastIndexOf(':');
  if (separator < 0) return null;
  const address = local.slice(0, separator);
  const port = Number(local.slice(separator + 1));
  const pids = [];
  for (const match of trimmed.matchAll(/pid=(\d+)/g)) pids.push(Number(match[1]));
  return { address, port, pids, raw: trimmed };
}

function listeningSockets() {
  const result = spawnSync('ss', ['-ltnpH'], { encoding: 'utf8', timeout: 15_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`ss exited ${result.status}: ${(result.stderr || '').trim()}`);
  }
  return String(result.stdout || '')
    .split('\n')
    .map(parseSsLine)
    .filter(Boolean);
}

function decodeRuntimeManifest(raw) {
  const parsed = JSON.parse(raw);
  for (const key of ['pgPort', 'apiPort', 'collectorPort', 'nitroPort', 'pgdata', 'pgSocketDir', 'nonce']) {
    if (parsed[key] === undefined || parsed[key] === null || parsed[key] === '') {
      throw new Error(`runtime.json is missing ${key}`);
    }
  }
  if (!Array.isArray(parsed.pids)) throw new Error('runtime.json pids must be an array');
  return parsed;
}

function buildMultipart(fields, file) {
  const boundary = `----SimmetricSmoke${crypto.randomBytes(12).toString('hex')}`;
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; ` +
        `filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      'utf8',
    ),
  );
  parts.push(file.content);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return { boundary, body: Buffer.concat(parts) };
}

function normalizeDocumentStatus(status) {
  if (status === 'completed' || status === 'processed') return 'completed';
  return String(status || 'unknown');
}

/** True when a listening socket belongs to one of our pids. */
function socketOwnedBy(socket, pids) {
  return socket.pids.some((pid) => pids.has(pid));
}

/* ───────────────────────────── HTTP client ──────────────────────────── */

function httpRequest({ port, method = 'GET', path: relPath, headers = {}, body = null, timeoutMs = 60_000 }) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: '127.0.0.1', port, method, path: relPath, headers, timeout: timeoutMs },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on('timeout', () => request.destroy(new Error(`request timed out after ${timeoutMs}ms`)));
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

/** One request through Nitro (the same-origin gateway) or the collector. */
async function apiJson({
  port,
  method = 'GET',
  path: relPath,
  token,
  json,
  rawBody,
  headers: extraHeaders = {},
  timeoutMs,
}) {
  const headers = { ...extraHeaders };
  let body = rawBody ?? null;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = Buffer.from(JSON.stringify(json), 'utf8');
    headers['Content-Length'] = String(body.length);
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await httpRequest({ port, method, path: relPath, headers, body, timeoutMs });
  const text = response.body.toString('utf8');
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, text, json: parsed };
}

/* ───────────────────────────── report model ─────────────────────────── */

function createReporter() {
  const results = [];
  return {
    pass(step, detail = '') {
      results.push({ step, result: 'PASS', detail });
      console.log(`PASS ${step}${detail ? `: ${detail}` : ''}`);
    },
    fail(step, detail) {
      results.push({ step, result: 'FAIL', detail });
      console.log(`FAIL ${step}: ${detail}`);
    },
    skip(step, reason) {
      results.push({ step, result: 'SKIP', detail: reason });
      console.log(`SKIP ${step}: ${reason}`);
    },
    ok() {
      return results.every((entry) => entry.result !== 'FAIL');
    },
    results,
  };
}

/* ───────────────────────────── preflight ────────────────────────────── */

function findPgCandidates(baseDir) {
  const candidates = [];
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return candidates;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pgRoot = path.join(baseDir, entry.name, 'pg');
    if (fs.existsSync(pgBin(pgRoot, 'postgres'))) candidates.push(pgRoot);
  }
  return candidates;
}

function resolveResourceRoot({ binary, resourceRoot, workDir }) {
  if (resourceRoot) {
    const candidates = findPgCandidates(resourceRoot);
    if (candidates.length !== 1) {
      throw new Error(`expected exactly one bundled pg under ${resourceRoot}, found ${candidates.length}`);
    }
    return path.dirname(candidates[0]);
  }

  if (binary.endsWith('.AppImage')) {
    const result = spawnSync(binary, ['--appimage-extract'], {
      cwd: workDir,
      encoding: 'utf8',
      timeout: 300_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`--appimage-extract exited ${result.status}: ${(result.stderr || '').trim()}`);
    }
    const extracted = path.join(workDir, 'squashfs-root');
    const candidates = findPgCandidates(path.join(extracted, 'usr', 'lib'));
    if (candidates.length !== 1) {
      throw new Error(
        `expected exactly one bundled pg under ${path.join(extracted, 'usr', 'lib')}, found ${candidates.length}`,
      );
    }
    return path.dirname(candidates[0]);
  }

  const candidates = findPgCandidates('/usr/lib');
  if (candidates.length !== 1) {
    throw new Error(`expected exactly one bundled pg under /usr/lib, found ${candidates.length}`);
  }
  return path.dirname(candidates[0]);
}

/* ───────────────────────────── launch / wait ────────────────────────── */

function launchApp({ binary, home, logPath }) {
  const dataBase = path.join(home, '.local', 'share');
  const env = {
    ...process.env,
    HOME: home,
    XDG_DATA_HOME: dataBase,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_RUNTIME_DIR: path.join(home, '.run'),
  };
  fs.mkdirSync(env.XDG_CONFIG_HOME, { recursive: true, mode: 0o700 });
  fs.mkdirSync(env.XDG_CACHE_HOME, { recursive: true, mode: 0o700 });
  fs.mkdirSync(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 });
  if (binary.endsWith('.AppImage')) {
    env.APPIMAGE_EXTRACT_AND_RUN = '1';
  }
  // Headless Xvfb has no GPU and no compositor: force the software paths so
  // WebKitGTK builds a window instead of aborting on DMA-BUF/GL probing.
  if (!env.WEBKIT_DISABLE_DMABUF_RENDERER) env.WEBKIT_DISABLE_DMABUF_RENDERER = '1';
  if (!env.WEBKIT_DISABLE_COMPOSITING_MODE) env.WEBKIT_DISABLE_COMPOSITING_MODE = '1';
  if (!env.LIBGL_ALWAYS_SOFTWARE) env.LIBGL_ALWAYS_SOFTWARE = '1';
  if (!env.GDK_BACKEND) env.GDK_BACKEND = 'x11';
  if (!env.NO_AT_BRIDGE) env.NO_AT_BRIDGE = '1';
  const fd = fs.openSync(logPath, 'a');
  const child = spawn(binary, [], { env, detached: false, stdio: ['ignore', fd, fd] });
  child.on('error', () => {});
  return { child, env, dataRoot: path.join(dataBase, APP_DIR_NAME) };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs, intervalMs = 250, onTick }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    if (onTick) await onTick();
    await sleep(intervalMs);
  }
  return null;
}

function tailLog(file, lines = 30) {
  try {
    const content = fs.readFileSync(file, 'utf8').trim().split('\n');
    return content.slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/* ───────────────────────────── main smoke ───────────────────────────── */

async function runSmoke(opts) {
  const report = createReporter();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-smoke-'));
  const home = path.join(workDir, 'home');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const appLog = path.join(workDir, 'app.log');
  let child = null;
  let appPid = null;
  let manifest = null;
  let resourceDir = null;
  let dataRoot = null;
  let token = null;
  let workspace = null;

  const allPids = () => {
    const set = new Set(manifest ? manifest.pids : []);
    if (appPid) set.add(appPid);
    try {
      const postmaster = Number(
        fs.readFileSync(path.join(manifest.pgdata, 'postmaster.pid'), 'utf8').split('\n')[0],
      );
      if (postmaster) set.add(postmaster);
    } catch {
      // No postmaster.pid means PostgreSQL is not running.
    }
    return set;
  };

  try {
    // ── preflight ─────────────────────────────────────────────────────────
    if (typeof process.getuid === 'function' && process.getuid() === 0) {
      report.fail('non-root', 'the smoke must run as the desktop user, not root');
      return 1;
    }
    report.pass('non-root', `uid ${typeof process.getuid === 'function' ? process.getuid() : 'n/a'}`);
    report.pass('node-runtime', process.version);

    if (!fs.existsSync(opts.binary)) {
      report.fail('artifact', `binary not found: ${opts.binary}`);
      return 1;
    }
    resourceDir = resolveResourceRoot({ binary: opts.binary, resourceRoot: opts.resourceRoot, workDir });
    const pgRoot = path.join(resourceDir, 'pg');
    report.pass('resource-dir', resourceDir);

    // The readiness probe must run on a genuinely fresh cluster: no data dir
    // and no application database before launch, so the shell's
    // wait_ready → ensure_database order is the only path that can succeed.
    const freshDataRoot = path.join(home, '.local', 'share', APP_DIR_NAME);
    if (fs.existsSync(freshDataRoot)) {
      report.fail('fresh-data-dir', `${freshDataRoot} exists before launch`);
      return 1;
    }
    report.pass('fresh-data-dir', `${freshDataRoot} absent before launch`);

    // ── launch ────────────────────────────────────────────────────────────
    const launched = launchApp({ binary: opts.binary, home, logPath: appLog });
    child = launched.child;
    dataRoot = launched.dataRoot;
    const runtimePath = path.join(dataRoot, 'runtime.json');
    manifest = await waitFor(
      async () => {
        if (child.exitCode !== null || child.signalCode !== null) return null;
        try {
          const stat = fs.statSync(runtimePath);
          if ((stat.mode & 0o777) !== 0o600) return null;
          return decodeRuntimeManifest(fs.readFileSync(runtimePath, 'utf8'));
        } catch {
          return null;
        }
      },
      { timeoutMs: RUNTIME_TIMEOUT_MS, intervalMs: 500 },
    );
    if (!manifest) {
      report.fail('runtime-manifest', `runtime.json never appeared; ${tailLog(appLog, 20) || 'no app log'}`);
      return 1;
    }
    const runtimeMode = fs.statSync(runtimePath).mode & 0o777;
    report.pass(
      'runtime-manifest',
      `mode 0${runtimeMode.toString(8)}, ${manifest.pids.length} sidecars, pgdata ${manifest.pgdata}`,
    );

    appPid =
      findProcess({ basename: 'simmetric-chat', home }) ||
      findProcess({ basename: 'AppRun', home }) ||
      child.pid;
    report.pass('app-process', `pid ${appPid}`);

    // The collector loads the ONNX model from this cache with remote models
    // disabled; a missing HF_CACHE_DIR sends transformers.js to the package's
    // own models dir and the first ingest fails air-gapped.
    const expectedModels = path.join(dataRoot, 'models');
    const envProblems = [];
    for (const pid of manifest.pids) {
      const env = readEnviron(pid);
      if (env.HF_CACHE_DIR !== expectedModels) {
        envProblems.push(`pid ${pid}: HF_CACHE_DIR=${env.HF_CACHE_DIR ?? 'unset'}`);
      }
    }
    if (envProblems.length > 0) {
      report.fail('hf-cache-env', `${envProblems.join(' | ')} (expected ${expectedModels})`);
      return 1;
    }
    report.pass('hf-cache-env', expectedModels);

    const nitro = manifest.nitroPort;
    const apiPort = manifest.apiPort;

    // ── 1. readiness nonce through Nitro ─────────────────────────────────
    const health = await apiJson({ port: nitro, path: '/healthz' });
    const nonceSeen =
      health.status === 200 && String(health.text).includes(manifest.nonce);
    if (!nonceSeen) {
      report.fail('healthz-nonce', `GET /healthz -> ${health.status}: ${health.text.slice(0, 160)}`);
      return 1;
    }
    report.pass('healthz-nonce', 'Nitro echoes the per-process nonce');

    // ── 2. fresh install ─────────────────────────────────────────────────
    const before = await apiJson({ port: nitro, path: '/api/system/is-initialized' });
    if (before.status !== 200 || before.json?.initialized !== false) {
      report.fail('is-initialized-false', `GET /api/system/is-initialized -> ${before.status}: ${before.text.slice(0, 160)}`);
      return 1;
    }
    report.pass('is-initialized-false');

    // The server calls app.listen() first and derives setup_wizard_mode in the
    // listen callback's async boot chain (seedConfigDefaults →
    // ensureSetupWizardMode). `/api/system/initialize` gates strictly on the
    // stored "active", while is-initialized falls back to "active" for the
    // empty pre-derivation row — so an immediate POST 404s. Wait for the
    // derived value the way the wizard page does.
    const wizardReady = await waitFor(
      async () => {
        const response = await apiJson({ port: nitro, path: '/api/system/is-initialized' });
        return response.status === 200 &&
          response.json?.initialized === false &&
          response.json?.setupWizardMode === 'active'
          ? response
          : null;
      },
      { timeoutMs: 60_000, intervalMs: 500 },
    );
    if (!wizardReady) {
      report.fail('wizard-mode-active', 'setup_wizard_mode never derived "active"');
      return 1;
    }
    report.pass('wizard-mode-active');

    // ── 3. wizard: POST /api/system/initialize ───────────────────────────
    const serverEnviron = readEnviron(manifest.pids[1]);
    const databaseUrl = serverEnviron?.DATABASE_URL;
    if (!databaseUrl) {
      report.fail('wizard-initialize', 'could not read DATABASE_URL from the API sidecar /proc environ');
      return 1;
    }
    const initializeRequest = {
      port: nitro,
      method: 'POST',
      path: '/api/system/initialize',
      // The server gates the one mutating bootstrap call on the per-launch
      // SETUP TOKEN (SIM_SETUP_TOKEN), which the shell passes in the window
      // URL fragment and never echoes on any health endpoint. The headless
      // harness reads it from the server sidecar's /proc environ (same user),
      // exactly as it reads DATABASE_URL.
      headers: { 'x-sim-instance-nonce': serverEnviron?.SIM_SETUP_TOKEN ?? '' },
      json: {
        username: WIZARD.username,
        email: WIZARD.email,
        password: WIZARD.password,
        config: {
          LLM_PROVIDER: 'ollama',
          OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
          EMBEDDING_PROVIDER: 'local',
          EMBEDDING_MODEL,
          VECTOR_DB_PROVIDER: opts.ragProvider,
          VECTOR_DB_URL: databaseUrl,
        },
      },
    };
    // The async boot chain may still be writing system config when the first
    // request lands; a transient 5xx from that window is retried, not hidden.
    let init = null;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      init = await apiJson(initializeRequest);
      if (init.status < 500) break;
      if (attempt < 3) await sleep(2000);
    }
    if (init.status !== 200 && init.status !== 201) {
      const serverLog = tailLog(path.join(dataRoot, 'logs', 'server.log'), 15);
      report.fail(
        'wizard-initialize',
        `POST /api/system/initialize -> ${init.status}: ${init.text.slice(0, 200)}${serverLog ? `\n${serverLog}` : ''}`,
      );
      return 1;
    }
    report.pass('wizard-initialize', `status ${init.status}`);

    // ── 4. initialized afterwards ────────────────────────────────────────
    const after = await apiJson({ port: nitro, path: '/api/system/is-initialized' });
    if (after.status !== 200 || after.json?.initialized !== true) {
      report.fail('is-initialized-true', `GET /api/system/is-initialized -> ${after.status}: ${after.text.slice(0, 160)}`);
      return 1;
    }
    report.pass('is-initialized-true');

    // ── 5. login / project / workspace / upload ──────────────────────────
    const login = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/auth/login',
      json: { username: WIZARD.username, password: WIZARD.password },
    });
    token = login.json?.token;
    if (login.status !== 200 || !token) {
      report.fail('login', `POST /api/auth/login -> ${login.status}: ${login.text.slice(0, 160)}`);
      return 1;
    }
    report.pass('login');

    const project = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/projects',
      token,
      json: { name: 'Desktop Spike', description: 'TAURI-01 evidence' },
    });
    const projectId = project.json?.id;
    if ((project.status !== 200 && project.status !== 201) || !projectId) {
      report.fail('project-create', `POST /api/projects -> ${project.status}: ${project.text.slice(0, 160)}`);
      return 1;
    }
    report.pass('project-create');

    const workspaceName = 'Spike Workspace';
    const workspaceResponse = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/workspaces',
      token,
      json: { projectId, name: workspaceName, embeddingModel: EMBEDDING_MODEL },
    });
    workspace = workspaceResponse.json;
    if ((workspaceResponse.status !== 200 && workspaceResponse.status !== 201) || !workspace?.id) {
      report.fail('workspace-create', `POST /api/workspaces -> ${workspaceResponse.status}: ${workspaceResponse.text.slice(0, 160)}`);
      return 1;
    }
    report.pass('workspace-create');

    const marker = 'simmetric desktop spike retrieval marker';
    const fileContent = Buffer.from(`${marker}\nThe desktop bundle ingests this file without Docker.\n`, 'utf8');
    const multipart = buildMultipart(
      { workspaceId: workspace.id },
      { field: 'file', filename: 'spike.txt', contentType: 'text/plain', content: fileContent },
    );
    const upload = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/documents/upload',
      token,
      rawBody: multipart.body,
      headers: {
        'Content-Type': `multipart/form-data; boundary=${multipart.boundary}`,
        'Content-Length': String(multipart.body.length),
      },
    });
    const documentId = upload.json?.id;
    if (upload.status !== 201 || !documentId) {
      report.fail('document-upload', `POST /api/documents/upload -> ${upload.status}: ${upload.text.slice(0, 200)}`);
      return 1;
    }
    report.pass('document-upload');

    let document = null;
    try {
      document = await waitFor(
        async () => {
          const response = await apiJson({ port: nitro, path: `/api/documents/${documentId}`, token });
          if (response.status !== 200) return null;
          const status = normalizeDocumentStatus(response.json?.status);
          if (status === 'completed') return response.json;
          if (status === 'failed' || status === 'cancelled') {
            throw new Error(
              `document ${status}: ${response.json?.statusMessage || response.text.slice(0, 200)}`,
            );
          }
          return null;
        },
        { timeoutMs: DOCUMENT_TIMEOUT_MS, intervalMs: 1500 },
      );
    } catch (error) {
      const collectorLog = tailLog(path.join(dataRoot, 'logs', 'collector.log'), 20);
      report.fail('document-completed', `${error.message}${collectorLog ? `\n${collectorLog}` : ''}`);
      return 1;
    }
    if (!document) {
      report.fail('document-completed', `document ${documentId} never reached completed`);
      return 1;
    }
    report.pass('document-completed', `chunks ${document.chunkCount ?? 'n/a'}`);

    // ── 6a. PostgreSQL cluster facts ─────────────────────────────────────
    const pgdata = manifest.pgdata;
    const version = fs.readFileSync(path.join(pgdata, 'PG_VERSION'), 'utf8').trim();
    if (version !== PG_MAJOR) {
      report.fail('pg-version', `PG_VERSION is ${version}, expected ${PG_MAJOR}`);
      return 1;
    }
    report.pass('pg-version', `PostgreSQL ${version}`);

    const stat = fs.statSync(pgdata);
    const mode = stat.mode & 0o777;
    const uid = typeof process.getuid === 'function' ? process.getuid() : stat.uid;
    if (mode !== 0o700 || stat.uid !== uid) {
      report.fail('pg-ownership', `mode 0${mode.toString(8)} uid ${stat.uid}, expected 0700 and uid ${uid}`);
      return 1;
    }
    report.pass('pg-ownership', 'mode 0700, owned by the desktop user');

    // ── 6b. Fedora library closure (ldd) ─────────────────────────────────
    const lddFailures = [];
    for (const name of ['postgres', 'initdb', 'psql']) {
      const binary = pgBin(pgRoot, name);
      const result = spawnSync('ldd', [binary], {
        encoding: 'utf8',
        env: pgEnv(pgRoot),
        timeout: 20_000,
      });
      const output = `${result.stdout || ''}${result.stderr || ''}`;
      if (result.status !== 0 || /not found/.test(output)) {
        const missing = output
          .split('\n')
          .filter((line) => line.includes('not found'))
          .join('; ');
        lddFailures.push(`${name}: ${missing || `ldd exit ${result.status}`}`);
      }
    }
    if (lddFailures.length > 0) {
      report.fail('pg-closure', lddFailures.join(' | '));
      return 1;
    }
    report.pass('pg-closure', 'postgres/initdb/psql resolve every soname');

    // ── 6c. vector proof ─────────────────────────────────────────────────
    const psql = (sql) => {
      const result = spawnSync(
        pgBin(pgRoot, 'psql'),
        [
          '-h', manifest.pgSocketDir,
          '-p', String(manifest.pgPort),
          '-U', PG_SUPERUSER,
          '-d', PG_DATABASE,
          '-tAc', sql,
        ],
        { encoding: 'utf8', env: pgEnv(pgRoot), timeout: 30_000 },
      );
      if (result.status !== 0) {
        throw new Error(`psql exited ${result.status}: ${(result.stderr || '').trim()}`);
      }
      return String(result.stdout || '').trim();
    };

    if (opts.ragProvider === 'pgvector') {
      const extension = psql(
        "SELECT extname || ' ' || extversion FROM pg_extension WHERE extname = 'vector'",
      );
      if (!extension.startsWith('vector ')) {
        report.fail('pg-extension', `CREATE EXTENSION vector not present (got ${JSON.stringify(extension)})`);
        return 1;
      }
      report.pass('pg-extension', extension);

      const count = Number(psql('SELECT count(*) FROM chunk_vectors_384'));
      if (!Number.isFinite(count) || count < 1) {
        report.fail('pg-vector-table', `chunk_vectors_384 holds ${count} rows`);
        return 1;
      }
      report.pass('pg-vector-table', `${count} rows`);

      const hnsw = psql(
        "SELECT indexname FROM pg_indexes WHERE tablename = 'chunk_vectors_384' " +
          "AND indexdef ILIKE '%using hnsw%'",
      );
      if (!hnsw) {
        report.fail('pg-hnsw', 'no HNSW index on chunk_vectors_384');
        return 1;
      }
      report.pass('pg-hnsw', hnsw);
    } else {
      report.skip('pg-extension', 'lancedb arm does not use pgvector');
      report.skip('pg-vector-table', 'lancedb arm does not use pgvector');
      report.skip('pg-hnsw', 'lancedb arm does not use pgvector');
    }

    // ── 6d. RAG retrieval through the collector query path ───────────────
    const collectorEnv = readEnviron(manifest.pids[0]);
    const collectorSecret = collectorEnv.COLLECTOR_SECRET;
    if (!collectorSecret) {
      report.fail('rag-search', 'COLLECTOR_SECRET missing from the collector /proc environ');
      return 1;
    }
    const query = await apiJson({
      port: manifest.collectorPort,
      method: 'POST',
      path: '/api/ingest/query',
      headers: { 'X-Collector-Secret': collectorSecret },
      json: { query: marker, workspaceId: workspace.id, workspaceName, limit: 5, embeddingModel: EMBEDDING_MODEL },
    });
    const hits = Array.isArray(query.json?.results) ? query.json.results.length : 0;
    if (query.status !== 200 || hits < 1) {
      report.fail('rag-search', `POST /api/ingest/query -> ${query.status}: ${query.text.slice(0, 200)}`);
      return 1;
    }
    report.pass('rag-search', `${hits} hits (${query.json.dimension}-dim)`);

    // ── 7a. model cache ──────────────────────────────────────────────────
    const modelsDir = path.join(dataRoot, 'models');
    const modelEntries = fs.readdirSync(modelsDir);
    if (modelEntries.length === 0 || !fs.existsSync(path.join(modelsDir, 'MANIFEST.json'))) {
      report.fail('models-cache', `${modelsDir} is empty or missing MANIFEST.json`);
      return 1;
    }
    report.pass('models-cache', `${modelEntries.length} entries`);

    // ── 7b. air-gap env on every sidecar ─────────────────────────────────
    const airgapFailures = [];
    for (const pid of manifest.pids) {
      const env = readEnviron(pid);
      if (env.HF_ALLOW_REMOTE_MODELS !== 'false') {
        airgapFailures.push(`pid ${pid}: HF_ALLOW_REMOTE_MODELS=${env.HF_ALLOW_REMOTE_MODELS ?? 'unset'}`);
      }
      if (env.HF_CACHE_DIR !== modelsDir) {
        airgapFailures.push(`pid ${pid}: HF_CACHE_DIR=${env.HF_CACHE_DIR ?? 'unset'}`);
      }
    }
    if (airgapFailures.length > 0) {
      report.fail('airgap-env', airgapFailures.join(' | '));
      return 1;
    }
    report.pass('airgap-env');

    // ── 7c. loopback only ────────────────────────────────────────────────
    const pids = allPids();
    const ourSockets = listeningSockets().filter((socket) => socketOwnedBy(socket, pids));
    const external = ourSockets.filter((socket) => socket.address !== '127.0.0.1');
    if (ourSockets.length === 0) {
      report.fail('loopback', 'no listening sockets observed for the app pids (ss returned no owner)');
      return 1;
    }
    if (external.length > 0) {
      report.fail(
        'loopback',
        `non-loopback listeners: ${external.map((socket) => `${socket.address}:${socket.port}`).join(', ')}`,
      );
      return 1;
    }
    report.pass('loopback', `${ourSockets.length} listeners, all 127.0.0.1`);

    // ── 7d. no secret in argv ────────────────────────────────────────────
    const secretValues = new Set();
    for (const pid of pids) {
      const env = readEnviron(pid);
      for (const [key, value] of Object.entries(env)) {
        if (/(SECRET|TOKEN|PASSWORD|API_KEY|ENCRYPTION_KEY|DATABASE_URL)/i.test(key) && value.length >= 6) {
          secretValues.add(value);
        }
      }
    }
    const argvLeaks = [];
    for (const pid of pids) {
      const cmdline = readCmdline(pid);
      if (!cmdline) continue;
      if (/(PASSWORD|SECRET|TOKEN|API_KEY)=/i.test(cmdline)) {
        argvLeaks.push(`pid ${pid}: name=value assignment`);
      }
      for (const value of secretValues) {
        if (cmdline.includes(value)) argvLeaks.push(`pid ${pid}: env value present in cmdline`);
      }
    }
    if (argvLeaks.length > 0) {
      report.fail('no-secret-argv', argvLeaks.join(' | '));
      return 1;
    }
    report.pass('no-secret-argv', `${secretValues.size} secret values checked`);

    // ── 8. SIGTERM shutdown ──────────────────────────────────────────────
    const beforeShutdown = [...allPids()];
    try {
      process.kill(appPid, 'SIGTERM');
    } catch (error) {
      report.fail('shutdown', `could not SIGTERM pid ${appPid}: ${error.message}`);
      return 1;
    }
    const gone = await waitFor(async () => beforeShutdown.every((pid) => !isAlive(pid)), {
      timeoutMs: SHUTDOWN_TIMEOUT_MS,
      intervalMs: 250,
    });
    const survivors = beforeShutdown.filter((pid) => isAlive(pid));
    let pgStatus = null;
    try {
      pgStatus = spawnSync(pgBin(pgRoot, 'pg_ctl'), ['-D', pgdata, 'status'], {
        encoding: 'utf8',
        env: pgEnv(pgRoot),
        timeout: 15_000,
      });
    } catch {
      pgStatus = null;
    }
    if (!gone || survivors.length > 0 || !pgStatus || pgStatus.status === 0) {
      report.fail(
        'shutdown',
        `survivors: ${survivors.join(', ') || 'none'}; pg_ctl status exit ${pgStatus ? pgStatus.status : 'n/a'}`,
      );
      return 1;
    }
    report.pass('shutdown', 'app, sidecars and PostgreSQL exited within 30s');

    if (!report.ok()) return 1;
    console.log('SMOKE_OK');
    return 0;
  } finally {
    // Best-effort cleanup: never leave an orphan even on a failed assertion.
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }
    if (manifest) {
      for (const pid of allPids()) {
        if (!isAlive(pid)) continue;
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
      try {
        spawnSync(pgBin(path.join(resourceDir, 'pg'), 'pg_ctl'), ['-D', manifest.pgdata, '-m', 'immediate', 'stop'], {
          env: pgEnv(path.join(resourceDir, 'pg')),
          timeout: 15_000,
        });
      } catch {
        // Nothing to stop.
      }
    }
  }
}

/* ───────────────────────────── self-test ────────────────────────────── */

function selfTest() {
  let failures = 0;

  function check(label, fn) {
    try {
      fn();
      console.log(`PASS ${label}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${label}: ${error.message}`);
    }
  }

  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  check('parse-ss-loopback', () => {
    const parsed = parseSsLine(
      'LISTEN 0 511 127.0.0.1:34567 0.0.0.0:* users:(("node",pid=42,fd=20))',
    );
    assert(parsed && parsed.address === '127.0.0.1' && parsed.port === 34567, 'loopback not parsed');
    assert(parsed.pids.length === 1 && parsed.pids[0] === 42, 'pid not parsed');
  });

  check('parse-ss-wildcard', () => {
    const parsed = parseSsLine('LISTEN 0 511 0.0.0.0:3000 0.0.0.0:* users:(("node",pid=7,fd=8))');
    assert(parsed && parsed.address === '0.0.0.0', 'wildcard not parsed');
    const v6 = parseSsLine('LISTEN 0 511 [::]:3000 [::]:* users:(("node",pid=7,fd=8))');
    assert(v6 && v6.address === '[::]', 'IPv6 wildcard not parsed');
  });

  check('socket-owner', () => {
    const socket = { pids: [3, 4] };
    assert(socketOwnedBy(socket, new Set([4, 5])), 'owned socket rejected');
    assert(!socketOwnedBy(socket, new Set([9])), 'foreign socket accepted');
  });

  check('multipart-body', () => {
    const built = buildMultipart(
      { workspaceId: 'ws-1' },
      { field: 'file', filename: 'a.txt', contentType: 'text/plain', content: Buffer.from('hello') },
    );
    const text = built.body.toString('utf8');
    assert(text.includes('name="workspaceId"'), 'field missing');
    assert(text.includes('filename="a.txt"'), 'filename missing');
    assert(text.includes('hello'), 'content missing');
    assert(text.startsWith(`--${built.boundary}`), 'boundary missing');
  });

  check('runtime-manifest', () => {
    const manifest = decodeRuntimeManifest(
      JSON.stringify({
        pgPort: 1,
        apiPort: 2,
        collectorPort: 3,
        nitroPort: 4,
        pgdata: '/d',
        pgSocketDir: '/d/sock',
        nonce: 'n',
        pids: [10, 11, 12],
      }),
    );
    assert(manifest.nitroPort === 4, 'port not decoded');
    let threw = false;
    try {
      decodeRuntimeManifest(JSON.stringify({ pgPort: 1 }));
    } catch {
      threw = true;
    }
    assert(threw, 'incomplete manifest accepted');
  });

  check('pg-env-and-paths', () => {
    const root = path.resolve('/opt/app/pg');
    const env = pgEnv(root);
    assert(env.LD_LIBRARY_PATH.includes(path.join(root, 'usr/lib/x86_64-linux-gnu')), 'lib dir missing');
    assert(env.LD_LIBRARY_PATH.includes(path.join(root, 'usr/lib/postgresql/19/lib')), 'pg lib missing');
    assert(pgBin(root, 'psql').endsWith(path.join('postgresql', '19', 'bin', 'psql')), 'psql path wrong');
  });

  check('find-pg-candidates', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-smoke-selftest-'));
    const lib = path.join(root, 'usr', 'lib');
    const good = path.join(lib, 'simmetric-chat', 'pg', 'usr', 'lib', 'postgresql', '19', 'bin');
    fs.mkdirSync(good, { recursive: true });
    fs.writeFileSync(path.join(good, 'postgres'), '');
    const candidates = findPgCandidates(lib);
    assert(candidates.length === 1, `expected 1 candidate, got ${candidates.length}`);
    assert(candidates[0].endsWith(path.join('simmetric-chat', 'pg')), 'wrong candidate');
    fs.rmSync(root, { recursive: true, force: true });
  });

  check('document-status', () => {
    assert(normalizeDocumentStatus('completed') === 'completed', 'completed rejected');
    assert(normalizeDocumentStatus('processed') === 'completed', 'processed synonym rejected');
    assert(normalizeDocumentStatus('failed') === 'failed', 'failed not preserved');
  });

  if (failures > 0) return 1;
  console.log('\nsmoke-desktop self-test: OK');
  return 0;
}

/* ───────────────────────────── re-exec wrapper ──────────────────────── */

function reexecUnderXvfb(argv) {
  const inner = [process.execPath, __filename, ...argv].map(shellQuote).join(' ');
  const command =
    "printf '\\n' | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1 || true; " +
    `exec xvfb-run -a ${inner}`;
  const result = spawnSync('dbus-run-session', ['--', 'bash', '-c', command], {
    stdio: 'inherit',
    env: { ...process.env, SIM_SMOKE_WRAPPED: '1' },
  });
  if (result.error) {
    console.error(result.error.message);
    return 1;
  }
  return result.status ?? 1;
}

/* ───────────────────────────── entrypoint ───────────────────────────── */

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(opts.error);
    return 2;
  }
  if (opts.selfTest) return selfTest();
  const wrapped = process.env.SIM_SMOKE_WRAPPED;
  if (!process.env.DISPLAY && !wrapped) {
    return reexecUnderXvfb(argv);
  }
  return runSmoke(opts);
}

module.exports = {
  main,
  parseArgs,
  parseSsLine,
  decodeRuntimeManifest,
  buildMultipart,
  normalizeDocumentStatus,
  findPgCandidates,
  pgEnv,
  pgBin,
  socketOwnedBy,
  selfTest,
};

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(error && error.stack ? error.stack : String(error));
      process.exit(1);
    },
  );
}
