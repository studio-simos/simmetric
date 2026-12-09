#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/upgrade-smoke.cjs
 *
 * TAURI-03/TAURI-04 evidence: install-over-install preserves every user row and
 * migrations are idempotent over the same data tree.
 *
 * Host mode (the plan-gate run):
 *   node scripts/tauri/upgrade-smoke.cjs [--artifact-a <deb>] [--artifact-b <deb>]
 *
 * `--artifact-b` defaults to `--artifact-a`, and `--artifact-a` defaults to the
 * newest .deb under `src-tauri/target/release/bundle/deb`. The same verified
 * artifact is allowed and is the default for this phase.
 *
 * In a fresh `ubuntu:22.04` container it:
 *   1. installs A as root (`dpkg -i`), creates a non-root user, boots A as that
 *      user, completes `/setup`, creates a project + workspace and uploads a
 *      document, then stops A (SIGTERM) and asserts no orphan;
 *   2. installs B over A (`dpkg -i`), boots B as the same user against the SAME
 *      data dir, asserts the workspace and document still exist and
 *      `/api/system/is-initialized` is still true;
 *   3. runs `prisma migrate deploy` once more and asserts it reports
 *      "No pending migrations" and `_prisma_migrations` has no duplicate rows;
 *   4. stops B and asserts PostgreSQL and every child are gone.
 *
 * It prints `UPGRADE_OK` only on success. Phase mode (`--phase 1|2`) is the
 * in-container half, driven by the generated bash script; it is not a public
 * entry point. Zero dependencies; `--self-test` covers the argument/report
 * parsing without Docker.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const {
  buildMultipart,
  decodeRuntimeManifest,
  normalizeDocumentStatus,
  pgBin,
  pgEnv,
  findPgCandidates,
} = require('./smoke-desktop.cjs');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BUNDLE_DEB = path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'bundle', 'deb');
const CONTAINER_HARNESS = '/work/scripts/tauri/upgrade-smoke.cjs';
const APP_DIR_NAME = 'simmetric-chat';
const PG_SUPERUSER = 'simmetricchat';
const PG_DATABASE = 'simmetricchat';
const WIZARD = {
  username: 'desktopadmin',
  email: 'desktop@example.invalid',
  password: 'Desktop-Upgrade-1',
};
const EMBEDDING_MODEL = 'Xenova/all-MiniLM-L6-v2';
const RUNTIME_TIMEOUT_MS = 300_000;
const DOCUMENT_TIMEOUT_MS = 300_000;
const SHUTDOWN_TIMEOUT_MS = 30_000;

/* ───────────────────────────── arg parsing ──────────────────────────── */

function parseArgs(argv) {
  const opts = { selfTest: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--self-test') {
      opts.selfTest = true;
    } else if (arg === '--artifact-a') {
      opts.artifactA = argv[(index += 1)];
    } else if (arg === '--artifact-b') {
      opts.artifactB = argv[(index += 1)];
    } else if (arg === '--phase') {
      opts.phase = argv[(index += 1)];
    } else if (arg === '--binary') {
      opts.binary = argv[(index += 1)];
    } else if (arg === '--home') {
      opts.home = argv[(index += 1)];
    } else if (arg === '--state') {
      opts.stateFile = argv[(index += 1)];
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }

  if (opts.phase !== undefined) {
    if (opts.phase !== '1' && opts.phase !== '2') return { error: '--phase must be 1 or 2' };
    if (!opts.binary) return { error: '--binary <path> is required in phase mode' };
    if (!opts.home) return { error: '--home <path> is required in phase mode' };
    if (!opts.stateFile) return { error: '--state <path> is required in phase mode' };
    return opts;
  }

  if (opts.selfTest) return opts;
  // Host mode: the same verified artifact is allowed and is the default.
  if (opts.artifactA && !opts.artifactB) opts.artifactB = opts.artifactA;
  return opts;
}

/** Newest .deb in the bundle, or null. */
function findDefaultArtifact(dir = BUNDLE_DEB) {
  let names;
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith('.deb'));
  } catch {
    return null;
  }
  if (names.length === 0) return null;
  return names
    .map((name) => path.join(dir, name))
    .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime)[0].file;
}

/** Resolve A/B, defaulting B to A and A to the newest bundle .deb. */
function resolveArtifacts(opts) {
  const a = opts.artifactA || findDefaultArtifact();
  if (!a) throw new Error(`no .deb under ${BUNDLE_DEB}; pass --artifact-a`);
  const b = opts.artifactB || a;
  for (const [label, file] of [
    ['A', a],
    ['B', b],
  ]) {
    if (!fs.existsSync(file)) throw new Error(`artifact ${label} not found: ${file}`);
    if (!file.endsWith('.deb')) throw new Error(`artifact ${label} must be a .deb: ${file}`);
  }
  return { a, b };
}

/* ───────────────────────────── report parsing ───────────────────────── */

/** Extract the one idempotency fact that matters from a `migrate deploy` run. */
function parseMigrateOutput(text) {
  const value = String(text || '');
  return {
    noPending: /No pending migrations to apply\./i.test(value),
    applied: /Applying migration|All migrations have been successfully applied/i.test(value),
  };
}

/** Assert the phase-1 state file carries everything phase 2 must re-read. */
function validateState(state) {
  for (const key of ['dataRoot', 'pgdata', 'workspaceId', 'documentId', 'marker']) {
    if (!state || state[key] === undefined || state[key] === null || state[key] === '') {
      throw new Error(`upgrade state is missing ${key}`);
    }
  }
  return state;
}

/* ───────────────────────────── process helpers ──────────────────────── */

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
  return cmdline ? path.basename(cmdline.split(' ')[0]) : '';
}

function findProcess({ basename, home }) {
  for (const pid of listPids()) {
    if (processBasename(pid) !== basename) continue;
    if (home && readEnviron(pid).HOME !== home) continue;
    return pid;
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, { timeoutMs, intervalMs = 250 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs);
  }
  return null;
}

function tailLog(file, lines = 20) {
  try {
    return fs.readFileSync(file, 'utf8').trim().split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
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
          resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    request.on('timeout', () => request.destroy(new Error(`request timed out after ${timeoutMs}ms`)));
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

async function apiJson({ port, method = 'GET', path: relPath, token, json, rawBody, headers: extraHeaders = {}, timeoutMs }) {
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

/* ───────────────────────────── launch / pids ────────────────────────── */

function launchApp({ binary, home, logPath }) {
  const dataBase = path.join(home, '.local', 'share');
  const env = {
    ...process.env,
    HOME: home,
    XDG_DATA_HOME: dataBase,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_RUNTIME_DIR: path.join(home, '.run'),
    WEBKIT_DISABLE_DMABUF_RENDERER: process.env.WEBKIT_DISABLE_DMABUF_RENDERER || '1',
    WEBKIT_DISABLE_COMPOSITING_MODE: process.env.WEBKIT_DISABLE_COMPOSITING_MODE || '1',
    LIBGL_ALWAYS_SOFTWARE: process.env.LIBGL_ALWAYS_SOFTWARE || '1',
    GDK_BACKEND: process.env.GDK_BACKEND || 'x11',
    NO_AT_BRIDGE: process.env.NO_AT_BRIDGE || '1',
  };
  for (const key of ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR']) {
    fs.mkdirSync(env[key], { recursive: true, mode: 0o700 });
  }
  const fd = fs.openSync(logPath, 'a');
  const child = spawn(binary, [], { env, stdio: ['ignore', fd, fd] });
  child.on('error', () => {});
  return { child, env, dataRoot: path.join(dataBase, APP_DIR_NAME) };
}

function allPids(manifest, appPid) {
  const set = new Set(manifest ? manifest.pids : []);
  if (appPid) set.add(appPid);
  try {
    const postmaster = Number(fs.readFileSync(path.join(manifest.pgdata, 'postmaster.pid'), 'utf8').split('\n')[0]);
    if (postmaster) set.add(postmaster);
  } catch {
    // No postmaster.pid means PostgreSQL is not running.
  }
  return set;
}

/** Locate the bundled `pg` dir after a .deb install. */
function resolvePgRoot() {
  const candidates = findPgCandidates('/usr/lib');
  if (candidates.length !== 1) {
    throw new Error(`expected exactly one bundled pg under /usr/lib, found ${candidates.length}`);
  }
  return candidates[0];
}

/** Run the shipped `prisma migrate deploy` once more, in-process. */
function runMigrateDeploy({ manifest }) {
  const pgRoot = resolvePgRoot();
  const serverDir = path.join(path.dirname(pgRoot), 'server');
  const cli = path.join(serverDir, 'node_modules', 'prisma', 'build', 'index.js');
  if (!fs.existsSync(cli)) return { status: 127, output: `Prisma CLI missing at ${cli}` };

  const databaseUrl = readEnviron(manifest.pids[1])?.DATABASE_URL;
  if (!databaseUrl) return { status: 1, output: 'DATABASE_URL missing from the API sidecar environ' };

  const env = { ...pgEnv(pgRoot), DATABASE_URL: databaseUrl };
  const engineDir = path.join(serverDir, 'prisma-engine');
  let engines = [];
  try {
    engines = fs.readdirSync(engineDir).filter((name) => name.startsWith('schema-engine-'));
  } catch {
    engines = [];
  }
  if (engines.length === 1) {
    env.PRISMA_SCHEMA_ENGINE_BINARY = path.join(engineDir, engines[0]);
  }

  const result = spawnSync(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd: serverDir,
    env,
    encoding: 'utf8',
    timeout: 180_000,
  });
  return { status: result.status, output: `${result.stdout || ''}${result.stderr || ''}` };
}

/** `count(*)`, `count(DISTINCT migration_name)` from `_prisma_migrations`. */
function migrationRowCounts({ manifest }) {
  const pgRoot = resolvePgRoot();
  const args = [
    '-h', manifest.pgSocketDir,
    '-p', String(manifest.pgPort),
    '-U', PG_SUPERUSER,
    '-d', PG_DATABASE,
    '-tAc',
    'SELECT count(*), count(DISTINCT migration_name) FROM _prisma_migrations',
  ];
  const result = spawnSync(pgBin(pgRoot, 'psql'), args, {
    env: pgEnv(pgRoot),
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || '').trim() };
  }
  const [total, distinct] = String(result.stdout || '').trim().split('|').map(Number);
  if (!Number.isFinite(total) || !Number.isFinite(distinct)) {
    return { ok: false, error: `unexpected psql output: ${JSON.stringify(result.stdout)}` };
  }
  return { ok: true, total, distinct };
}

function pgCtlStatus({ manifest }) {
  const pgRoot = resolvePgRoot();
  const result = spawnSync(pgBin(pgRoot, 'pg_ctl'), ['-D', manifest.pgdata, 'status'], {
    env: pgEnv(pgRoot),
    encoding: 'utf8',
    timeout: 15_000,
  });
  return result.status;
}

/* ───────────────────────────── phase 1 ───────────────────────────────── */

async function waitForRuntime({ child, runtimePath }) {
  return waitFor(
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
}

async function stopAndAssert({ manifest, appPid, phase }) {
  const before = [...allPids(manifest, appPid)];
  try {
    process.kill(appPid, 'SIGTERM');
  } catch (error) {
    return `phase${phase}: could not SIGTERM pid ${appPid}: ${error.message}`;
  }
  const gone = await waitFor(async () => before.every((pid) => !isAlive(pid)), {
    timeoutMs: SHUTDOWN_TIMEOUT_MS,
    intervalMs: 250,
  });
  if (!gone) return `phase${phase}: survivors ${before.filter((pid) => isAlive(pid)).join(',')}`;
  if (pgCtlStatus({ manifest }) === 0) return `phase${phase}: PostgreSQL is still running after shutdown`;
  return null;
}

async function phaseOne(opts) {
  const fail = (message) => {
    console.error(`UPGRADE_FAIL ${message}`);
    return 1;
  };
  const home = opts.home;
  const appLog = path.join(home, 'phase1-app.log');
  let child = null;
  let manifest = null;
  let appPid = null;
  let dataRoot = null;
  try {
    // A fresh data dir has no runtime.json; clear any leftover so the wait
    // below can only succeed once A itself writes the manifest.
    fs.rmSync(path.join(home, '.local', 'share', APP_DIR_NAME, 'runtime.json'), { force: true });
    const launched = launchApp({ binary: opts.binary, home, logPath: appLog });
    child = launched.child;
    dataRoot = launched.dataRoot;
    manifest = await waitForRuntime({ child, runtimePath: path.join(dataRoot, 'runtime.json') });
    if (!manifest) return fail(`phase1: runtime.json never appeared; ${tailLog(appLog, 20) || 'no app log'}`);
    appPid = findProcess({ basename: 'simmetric-chat', home }) || child.pid;
    const nitro = manifest.nitroPort;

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
    if (!wizardReady) return fail('phase1: setup_wizard_mode never derived "active"');

    const databaseUrl = readEnviron(manifest.pids[1])?.DATABASE_URL;
    if (!databaseUrl) return fail('phase1: DATABASE_URL missing from the API sidecar environ');

    const init = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/system/initialize',
      // A rebuilt artifact gates the first-run bootstrap on the per-launch
      // nonce (the shell injects it into the window URL fragment). The 265-04
      // artifact predates that gate and ignores the header, so sending it is
      // safe for both.
      headers: { 'x-sim-instance-nonce': manifest.nonce },
      json: {
        username: WIZARD.username,
        email: WIZARD.email,
        password: WIZARD.password,
        config: {
          LLM_PROVIDER: 'ollama',
          OLLAMA_BASE_URL: 'http://127.0.0.1:11434',
          EMBEDDING_PROVIDER: 'local',
          EMBEDDING_MODEL,
          VECTOR_DB_PROVIDER: 'lancedb',
          VECTOR_DB_URL: databaseUrl,
        },
      },
    });
    if (init.status !== 200 && init.status !== 201) {
      return fail(`phase1: initialize -> ${init.status}: ${init.text.slice(0, 200)}`);
    }

    const login = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/auth/login',
      json: { username: WIZARD.username, password: WIZARD.password },
    });
    const token = login.json?.token;
    if (login.status !== 200 || !token) return fail(`phase1: login -> ${login.status}`);

    const project = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/projects',
      token,
      json: { name: 'Upgrade Smoke', description: 'TAURI-03 evidence' },
    });
    const projectId = project.json?.id;
    if ((project.status !== 200 && project.status !== 201) || !projectId) {
      return fail(`phase1: project -> ${project.status}: ${project.text.slice(0, 160)}`);
    }

    const workspaceResponse = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/workspaces',
      token,
      json: { projectId, name: 'Upgrade Workspace', embeddingModel: EMBEDDING_MODEL },
    });
    const workspace = workspaceResponse.json;
    if ((workspaceResponse.status !== 200 && workspaceResponse.status !== 201) || !workspace?.id) {
      return fail(`phase1: workspace -> ${workspaceResponse.status}: ${workspaceResponse.text.slice(0, 160)}`);
    }

    const marker = 'simmetric upgrade smoke retrieval marker';
    const fileContent = Buffer.from(`${marker}\nThis row must survive install-over-install.\n`, 'utf8');
    const multipart = buildMultipart(
      { workspaceId: workspace.id },
      { field: 'file', filename: 'upgrade.txt', contentType: 'text/plain', content: fileContent },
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
      return fail(`phase1: upload -> ${upload.status}: ${upload.text.slice(0, 200)}`);
    }

    const document = await waitFor(
      async () => {
        const response = await apiJson({ port: nitro, path: `/api/documents/${documentId}`, token });
        if (response.status !== 200) return null;
        return normalizeDocumentStatus(response.json?.status) === 'completed' ? response.json : null;
      },
      { timeoutMs: DOCUMENT_TIMEOUT_MS, intervalMs: 1500 },
    );
    if (!document) return fail(`phase1: document ${documentId} never reached completed`);

    const state = {
      dataRoot,
      pgdata: manifest.pgdata,
      workspaceId: workspace.id,
      workspaceName: 'Upgrade Workspace',
      documentId,
      marker,
    };
    fs.writeFileSync(opts.stateFile, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });

    const stopError = await stopAndAssert({ manifest, appPid, phase: 1 });
    if (stopError) return fail(stopError);

    console.log('PHASE1_OK');
    return 0;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
}

/* ───────────────────────────── phase 2 ───────────────────────────────── */

async function phaseTwo(opts) {
  const fail = (message) => {
    console.error(`UPGRADE_FAIL ${message}`);
    return 1;
  };
  const home = opts.home;
  const appLog = path.join(home, 'phase2-app.log');
  const state = validateState(JSON.parse(fs.readFileSync(opts.stateFile, 'utf8')));
  let child = null;
  let manifest = null;
  let appPid = null;
  try {
    // The previous shutdown left A's runtime.json behind. It carries A's
    // now-closed ephemeral ports, so trusting it would point phase 2 at a dead
    // socket. Remove it: only B writing a fresh manifest can satisfy the wait.
    fs.rmSync(path.join(state.dataRoot, 'runtime.json'), { force: true });
    const launched = launchApp({ binary: opts.binary, home, logPath: appLog });
    child = launched.child;
    if (path.resolve(launched.dataRoot) !== path.resolve(state.dataRoot)) {
      return fail(`phase2: data root changed ${launched.dataRoot} != ${state.dataRoot}`);
    }
    manifest = await waitForRuntime({ child, runtimePath: path.join(launched.dataRoot, 'runtime.json') });
    if (!manifest) return fail(`phase2: runtime.json never appeared; ${tailLog(appLog, 20) || 'no app log'}`);
    if (path.resolve(manifest.pgdata) !== path.resolve(state.pgdata)) {
      return fail(`phase2: pgdata changed ${manifest.pgdata} != ${state.pgdata}`);
    }
    appPid = findProcess({ basename: 'simmetric-chat', home }) || child.pid;
    const nitro = manifest.nitroPort;

    const initialized = await apiJson({ port: nitro, path: '/api/system/is-initialized' });
    if (initialized.status !== 200 || initialized.json?.initialized !== true) {
      return fail(`phase2: is-initialized -> ${initialized.status}: ${initialized.text.slice(0, 160)}`);
    }

    const login = await apiJson({
      port: nitro,
      method: 'POST',
      path: '/api/auth/login',
      json: { username: WIZARD.username, password: WIZARD.password },
    });
    const token = login.json?.token;
    if (login.status !== 200 || !token) return fail(`phase2: login -> ${login.status}`);

    // The workspace must still be addressable by its id.
    const workspaceResponse = await apiJson({ port: nitro, path: `/api/workspaces/${state.workspaceId}`, token });
    let workspaceFound =
      workspaceResponse.status === 200 &&
      (workspaceResponse.json?.id === state.workspaceId ||
        workspaceResponse.json?.workspace?.id === state.workspaceId);
    if (!workspaceFound) {
      const list = await apiJson({ port: nitro, path: '/api/workspaces', token });
      const workspaces = Array.isArray(list.json) ? list.json : list.json?.workspaces || [];
      workspaceFound = workspaces.some((entry) => entry.id === state.workspaceId);
    }
    if (!workspaceFound) return fail('phase2: workspace did not survive the reinstall');

    // The document must still exist and still be ingested.
    const document = await apiJson({ port: nitro, path: `/api/documents/${state.documentId}`, token });
    if (document.status !== 200) return fail(`phase2: document -> ${document.status}: ${document.text.slice(0, 160)}`);
    if (document.json?.id && document.json.id !== state.documentId) {
      return fail(`phase2: document id changed ${document.json.id} != ${state.documentId}`);
    }
    if (normalizeDocumentStatus(document.json?.status) !== 'completed') {
      return fail(`phase2: document status is ${document.json?.status}, expected completed`);
    }

    // B's boot already ran `migrate deploy` a second time; run it once more
    // explicitly and prove idempotency, then prove no duplicate rows landed.
    const migrate = runMigrateDeploy({ manifest });
    if (migrate.status !== 0) {
      return fail(`phase2: migrate deploy exit ${migrate.status}: ${migrate.output.slice(0, 240)}`);
    }
    if (!parseMigrateOutput(migrate.output).noPending) {
      return fail(`phase2: second migrate deploy did not report "No pending migrations": ${migrate.output.slice(0, 240)}`);
    }
    const counts = migrationRowCounts({ manifest });
    if (!counts.ok) return fail(`phase2: could not read _prisma_migrations: ${counts.error}`);
    if (counts.total === 0) return fail('phase2: _prisma_migrations is empty');
    if (counts.total !== counts.distinct) {
      return fail(`phase2: duplicate migration rows (${counts.total} rows, ${counts.distinct} distinct)`);
    }

    const stopError = await stopAndAssert({ manifest, appPid, phase: 2 });
    if (stopError) return fail(stopError);

    console.log('PHASE2_OK');
    return 0;
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
}

async function runPhase(opts) {
  try {
    return opts.phase === '1' ? await phaseOne(opts) : await phaseTwo(opts);
  } catch (error) {
    console.error(
      `UPGRADE_FAIL phase${opts.phase}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

/* ───────────────────────────── host orchestration ──────────────────── */

function assertDocker() {
  const result = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      `docker is not available: ${result.error ? result.error.message : (result.stderr || '').trim()}`,
    );
  }
}

/** Generated bash run inside a fresh ubuntu:22.04 container. */
function containerScript(aPath, bPath) {
  return `set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
echo "[upgrade] ubuntu:22.04 runtime packages"
apt-get update -qq
apt-get install -y -qq --no-install-recommends \\
  libwebkit2gtk-4.1-0 libgtk-3-0 xvfb dbus gnome-keyring iproute2 ca-certificates
useradd -m -u 1000 desktop

install_artifact() {
  local deb="$1"
  dpkg -i "$deb" >/tmp/dpkg.log 2>&1 || { cat /tmp/dpkg.log; apt-get -f install -y -qq; }
}

echo "[upgrade] install A"
install_artifact ${JSON.stringify(aPath)}

NODE_BIN="$(command -v simmetric-node || true)"
[ -n "\${NODE_BIN}" ] || { echo "UPGRADE_FAIL embedded simmetric-node missing after A"; exit 9; }
APP_BIN=/usr/bin/simmetric-chat
[ -x "\${APP_BIN}" ] || { echo "UPGRADE_FAIL app binary \${APP_BIN} missing"; exit 9; }
HARNESS=${JSON.stringify(CONTAINER_HARNESS)}
[ -r "\${HARNESS}" ] || { echo "UPGRADE_FAIL harness missing at \${HARNESS}"; exit 9; }
STATE=/home/desktop/upgrade-state.json

write_session() {
  local phase="$1"
  local out="$2"
  cat > "$out" <<EOS
#!/bin/bash
printf '\\n' | gnome-keyring-daemon --unlock --components=secrets >/dev/null 2>&1 || true
exec xvfb-run -a "\${NODE_BIN}" "\${HARNESS}" --phase \${phase} --binary "\${APP_BIN}" --home /home/desktop --state "\${STATE}"
EOS
  chmod +x "$out"
}
write_session 1 /home/desktop/session-1.sh
write_session 2 /home/desktop/session-2.sh
chown -R desktop:desktop /home/desktop

run_phase() {
  local phase="$1"
  local out="$2"
  echo "PHASE_BEGIN \${phase}"
  set +e
  runuser -u desktop -- env HOME=/home/desktop XDG_DATA_HOME=/home/desktop/.local/share \\
    dbus-run-session -- bash "\${out}"
  rc=$?
  set -e
  echo "PHASE_END \${phase} \${rc}"
  pkill -u desktop -f simmetric-chat >/dev/null 2>&1 || true
  pkill -u desktop -f simmetric-node >/dev/null 2>&1 || true
  pkill -u desktop -f postgres >/dev/null 2>&1 || true
  sleep 2
  return "\${rc}"
}

echo "[upgrade] phase 1: boot A, /setup, workspace, upload, stop"
run_phase 1 /home/desktop/session-1.sh

echo "[upgrade] install B over A"
install_artifact ${JSON.stringify(bPath)}
chown -R desktop:desktop /home/desktop

echo "[upgrade] phase 2: boot B on the same data dir, assert, re-migrate, stop"
run_phase 2 /home/desktop/session-2.sh

echo "UPGRADE_OK"
`;
}

function runUpgrade(opts) {
  assertDocker();
  if (!fs.existsSync(path.join(REPO_ROOT, 'package.json'))) {
    throw new Error(`REPO_ROOT does not look like the repository: ${REPO_ROOT}`);
  }
  const { a, b } = resolveArtifacts(opts);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-upgrade-'));
  const scriptPath = path.join(temp, 'upgrade.sh');
  const aDir = path.dirname(a);
  const bDir = path.dirname(b);
  const sameDir = path.resolve(aDir) === path.resolve(bDir);
  const aPath = `/artifacts-a/${path.basename(a)}`;
  const bPath = sameDir ? `/artifacts-a/${path.basename(b)}` : `/artifacts-b/${path.basename(b)}`;
  fs.writeFileSync(scriptPath, containerScript(aPath, bPath), { mode: 0o644 });

  const mounts = [
    `${REPO_ROOT}:/work:ro`,
    `${aDir}:/artifacts-a:ro`,
    `${scriptPath}:/run/upgrade.sh:ro`,
  ];
  if (!sameDir) mounts.push(`${bDir}:/artifacts-b:ro`);

  const args = ['run', '--rm', '--security-opt', 'label=disable'];
  for (const mount of mounts) args.push('-v', mount);
  args.push('ubuntu:22.04', 'bash', '/run/upgrade.sh');

  console.log(`[upgrade] A ${path.basename(a)}  B ${path.basename(b)}${sameDir ? ' (same artifact)' : ''}`);
  const logFile = path.join(temp, 'container.log');
  const fd = fs.openSync(logFile, 'w');
  const result = spawnSync('docker', args, { stdio: ['ignore', fd, fd], timeout: 3_600_000 });
  fs.closeSync(fd);
  const stdout = fs.readFileSync(logFile, 'utf8');
  process.stdout.write(stdout);
  fs.rmSync(temp, { recursive: true, force: true });

  if (result.error) throw result.error;
  if (stdout.includes('UPGRADE_FAIL')) {
    const line = stdout.split('\n').find((entry) => entry.includes('UPGRADE_FAIL'));
    throw new Error(line.trim());
  }
  if (result.status !== 0 || !stdout.includes('UPGRADE_OK')) {
    throw new Error(`container exited ${result.status} without UPGRADE_OK`);
  }
  return 0;
}

/* ───────────────────────────── self-test ─────────────────────────────── */

function selfTest() {
  let failures = 0;
  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const check = (label, fn) => {
    try {
      fn();
      console.log(`PASS ${label}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${label}: ${error.message}`);
    }
  };

  check('artifact-b-defaults-to-artifact-a', () => {
    const opts = parseArgs(['--artifact-a', '/tmp/a.deb']);
    assert(opts.artifactB === '/tmp/a.deb', `B did not default to A: ${opts.artifactB}`);
  });

  check('explicit-artifact-b-is-kept', () => {
    const opts = parseArgs(['--artifact-a', '/tmp/a.deb', '--artifact-b', '/tmp/b.deb']);
    assert(opts.artifactA === '/tmp/a.deb' && opts.artifactB === '/tmp/b.deb', 'explicit B lost');
  });

  check('unknown-argument-is-rejected', () => {
    const opts = parseArgs(['--artifact-a', '/tmp/a.deb', '--nope']);
    assert(opts.error && /unknown argument/.test(opts.error), 'unknown argument accepted');
  });

  check('phase-mode-requires-binary-home-and-state', () => {
    assert(parseArgs(['--phase', '1']).error, 'phase without --binary accepted');
    const partial = parseArgs(['--phase', '1', '--binary', '/app', '--home', '/h']);
    assert(partial.error && /--state/.test(partial.error), 'phase without --state accepted');
  });

  check('phase-mode-rejects-an-unknown-phase', () => {
    const opts = parseArgs(['--phase', '3', '--binary', '/app', '--home', '/h', '--state', '/s']);
    assert(opts.error && /phase must be 1 or 2/.test(opts.error), 'phase 3 accepted');
  });

  check('resolve-artifacts-same-artifact-default', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-upgrade-selftest-'));
    const deb = path.join(root, 'app_0.1.0_amd64.deb');
    fs.writeFileSync(deb, 'not a real package');
    const resolved = resolveArtifacts({ artifactA: deb });
    assert(resolved.a === deb && resolved.b === deb, 'same-artifact default lost');
    fs.rmSync(root, { recursive: true, force: true });
  });

  check('resolve-artifacts-rejects-a-missing-artifact', () => {
    let threw = false;
    try {
      resolveArtifacts({ artifactA: '/nonexistent/missing.deb' });
    } catch (error) {
      threw = /not found/.test(error.message);
    }
    assert(threw, 'missing artifact accepted');
  });

  check('parse-migrate-output-detects-no-pending', () => {
    assert(parseMigrateOutput('No pending migrations to apply.').noPending, 'no-pending missed');
    assert(
      !parseMigrateOutput('Applying migration `20260101_init`').noPending,
      'first migration misread as no-pending',
    );
    assert(parseMigrateOutput('Applying migration `20260101_init`').applied, 'applied missed');
  });

  check('validate-state-requires-every-field', () => {
    const good = {
      dataRoot: '/d',
      pgdata: '/d/pgdata',
      workspaceId: 'w',
      documentId: 'doc',
      marker: 'm',
    };
    validateState(good);
    let threw = false;
    try {
      validateState({ dataRoot: '/d' });
    } catch (error) {
      threw = /missing/.test(error.message);
    }
    assert(threw, 'incomplete state accepted');
  });

  check('container-script-installs-twice-and-asserts-phases', () => {
    const script = containerScript('/artifacts-a/a.deb', '/artifacts-a/a.deb');
    assert((script.match(/dpkg -i/g) || []).length === 1, 'the dpkg invocation must live in one helper');
    assert((script.match(/install_artifact /g) || []).length === 2, 'expected exactly two install_artifact calls');
    assert(script.includes('PHASE_BEGIN'), 'phase marker missing');
    assert(script.includes('UPGRADE_OK'), 'success marker missing');
    assert(script.includes('--phase '), 'phase invocation missing');
    for (const phase of ['1', '2']) {
      assert(script.includes(`write_session ${phase}`), `session ${phase} not written`);
      assert(script.includes(`run_phase ${phase}`), `phase ${phase} not run`);
    }
  });

  if (failures > 0) return 1;
  console.log('\nupgrade-smoke self-test: OK');
  return 0;
}

/* ───────────────────────────── entrypoint ───────────────────────────── */

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.error) {
    console.error(opts.error);
    return 2;
  }
  if (opts.selfTest) return selfTest();
  if (opts.phase !== undefined) return runPhase(opts);
  try {
    return runUpgrade(opts);
  } catch (error) {
    console.error(`[upgrade] ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

module.exports = {
  main,
  parseArgs,
  findDefaultArtifact,
  resolveArtifacts,
  parseMigrateOutput,
  validateState,
  containerScript,
  selfTest,
  REPO_ROOT,
  BUNDLE_DEB,
  CONTAINER_HARNESS,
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
