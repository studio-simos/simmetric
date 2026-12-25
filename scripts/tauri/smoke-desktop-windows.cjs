#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/smoke-desktop-windows.cjs
 *
 * Clean-machine smoke proof for the Windows NSIS installer (DESK-02, D-12,
 * D-14, Pitfall 15/16).
 *
 * Two arms, both against the installed payload:
 *
 *   (a) shell arm — silent NSIS install (`/S`, optional `/D=`), launch the
 *       installed `simmetric-chat.exe`, poll `%APPDATA%\simmetric-chat\
 *       runtime.json` for ports/pids/nonce, verify the Nitro, API and
 *       collector health endpoints echo the nonce, then request an orderly
 *       close (WM_CLOSE via taskkill without `/F`) and assert no
 *       `simmetric-node.exe` or `postgres.exe` orphan remains.
 *   (b) runtime arm — invoke the installed `initdb.exe`, `pg_ctl.exe` and
 *       `psql.exe` to create a throwaway cluster in the harness temp
 *       directory, run `CREATE EXTENSION vector`, create an HNSW index on a
 *       `vector(3)` column and run a vector query. The test-only superuser
 *       password is generated in memory, passed to initdb through a temporary
 *       `--pwfile` inside the temp directory (removed in `finally`) and to
 *       psql through `PGPASSWORD` in the child environment only — never argv,
 *       never logs, never `runtime.json`.
 *
 * The WebView2 GUI content and the offline WebView2 install cannot be proven
 * by this headless harness: it always records `GUI_VERIFICATION=manual-uat`
 * and never claims GUI proof (D-12, Pitfall 15).
 *
 * Zero dependencies. `main()` returns (a Promise of) the exit code; helpers
 * are exported for the host-independent `--self-test`.
 *
 * Usage:
 *   node scripts/tauri/smoke-desktop-windows.cjs --bundle-dir dist
 *   node scripts/tauri/smoke-desktop-windows.cjs --installer <setup.exe> [--install-dir <dir>]
 *   node scripts/tauri/smoke-desktop-windows.cjs --self-test
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const APP_DIR_NAME = 'simmetric-chat';
const PRODUCT_NAME = 'Simmetric Chat';
const PG_MAJOR = '19';
const PG_SUPERUSER = 'simmetricchat';
const SHUTDOWN_TIMEOUT_MS = 30_000;
const ORPHAN_TIMEOUT_MS = 15_000;
const DEFAULT_TIMEOUT_SECONDS = 300;
const PROCESS_NAMES = ['simmetric-node.exe', 'postgres.exe'];

/* ───────────────────────────── arg parsing ──────────────────────────── */

function parseArgs(argv) {
  const opts = { selfTest: false, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS };
  const valueOf = (index, flag) => {
    const value = argv[index];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${flag} requires a value`);
    }
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--self-test') {
      opts.selfTest = true;
    } else if (arg === '--bundle-dir') {
      opts.bundleDir = valueOf((index += 1), arg);
    } else if (arg === '--installer') {
      opts.installer = valueOf((index += 1), arg);
    } else if (arg === '--install-dir') {
      opts.installDir = valueOf((index += 1), arg);
    } else if (arg === '--resource-root') {
      opts.resourceRoot = valueOf((index += 1), arg);
    } else if (arg === '--timeout') {
      const raw = valueOf((index += 1), arg);
      const seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error('--timeout must be a positive number of seconds');
      }
      opts.timeoutSeconds = seconds;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (opts.selfTest) return opts;
  if (!opts.installer && !opts.bundleDir) {
    throw new Error('either --installer <path> or --bundle-dir <dir> is required');
  }
  return opts;
}

/* ───────────────────────────── pure helpers ─────────────────────────── */

/**
 * Liveness through `process.kill(pid, 0)`: EPERM means the process exists but
 * belongs to someone else (still alive), ESRCH means it is gone (Pitfall 16).
 */
function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === 'EPERM');
  }
}

/** Silent NSIS arguments. `/D=` (when given) must be last and unquoted. */
function installerArgs(installDir) {
  if (installDir === undefined || installDir === null || String(installDir).trim() === '') {
    return ['/S'];
  }
  return ['/S', `/D=${installDir}`];
}

/**
 * Decode `runtime.json`. The Windows shell records `pgSocketDir` as an empty
 * string and has no Unix socket directory, so the key is optional and may be
 * absent or empty (Pitfall 16, OQ6).
 */
function decodeRuntimeManifest(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`runtime.json is not valid JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('runtime.json must be a JSON object');
  }
  for (const key of ['pgPort', 'apiPort', 'collectorPort', 'nitroPort']) {
    const value = parsed[key];
    if (!Number.isInteger(value) || value <= 0 || value > 65535) {
      throw new Error(`runtime.json is missing ${key}`);
    }
  }
  for (const key of ['pgdata', 'nonce']) {
    if (typeof parsed[key] !== 'string' || parsed[key].trim() === '') {
      throw new Error(`runtime.json is missing ${key}`);
    }
  }
  if (!Array.isArray(parsed.pids) || parsed.pids.length === 0) {
    throw new Error('runtime.json pids must be a non-empty array');
  }
  for (const pid of parsed.pids) {
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new Error('runtime.json pids must be positive integers');
    }
  }
  if (
    parsed.pgSocketDir !== undefined &&
    parsed.pgSocketDir !== null &&
    typeof parsed.pgSocketDir !== 'string'
  ) {
    throw new Error('runtime.json pgSocketDir must be a string when present');
  }
  return parsed;
}

/** Parse `tasklist /FO CSV /NH` output for one image name. */
function parseTasklistCsv(output, expectedName) {
  const entries = [];
  for (const line of String(output || '').split(/\r?\n/)) {
    const match = line.match(/^"([^"]+)","(\d+)"/);
    if (!match) continue;
    const name = match[1];
    const pid = Number(match[2]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (expectedName && name.toLowerCase() !== expectedName.toLowerCase()) continue;
    entries.push({ name, pid });
  }
  return entries;
}

function initdbArgs({ pgdata, shareDir, pwfile }) {
  return [
    '-D', pgdata,
    '-U', PG_SUPERUSER,
    '--auth-local=scram-sha-256',
    '--auth-host=scram-sha-256',
    `--pwfile=${pwfile}`,
    '--encoding=UTF8',
    '--locale-provider=builtin',
    '--builtin-locale=C.UTF-8',
    '--no-instructions',
    '-L', shareDir,
  ];
}

function pgCtlStartArgs({ pgdata, port, logFile }) {
  return [
    '-D', pgdata,
    '-l', logFile,
    '-o', `-c listen_addresses=127.0.0.1 -p ${port}`,
    '-w', '-t', '60',
    'start',
  ];
}

function pgCtlStopArgs({ pgdata, mode = 'fast' }) {
  return ['-D', pgdata, '-m', mode, '-w', '-t', '30', 'stop'];
}

/** `psql` argv: the password never appears here — only PGPASSWORD env. */
function psqlArgs({ port, database = 'postgres', sql }) {
  return [
    '-h', '127.0.0.1',
    '-p', String(port),
    '-U', PG_SUPERUSER,
    '-d', database,
    '-v', 'ON_ERROR_STOP=1',
    '-tAc', sql,
  ];
}

/** Path env for the installed PostgreSQL tools (DLLs resolve from bin/lib). */
function pgEnv(resourceRoot) {
  const binDir = path.join(resourceRoot, 'pg', 'bin');
  const libDir = path.join(resourceRoot, 'pg', 'lib');
  const env = { ...process.env };
  delete env.Path;
  env.PATH = [binDir, libDir, env.PATH || process.env.PATH || '']
    .filter(Boolean)
    .join(path.delimiter);
  return env;
}

/* ───────────────────────────── HTTP / polling ───────────────────────── */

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

async function apiJson({ port, path: relPath, method = 'GET', timeoutMs = 30_000 }) {
  const response = await httpRequest({ port, method, path: relPath, timeoutMs });
  const text = response.body.toString('utf8');
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, text, json };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Poll `predicate` until it returns a truthy value or `timeoutMs` expires.
 * A thrown predicate error propagates immediately (an explicit abort signal
 * for terminal failures such as an app that exited during boot, WR-08).
 */
async function waitFor(predicate, { timeoutMs, intervalMs = 500 }) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(intervalMs);
  }
  return null;
}

/* ───────────────────────────── reporter ─────────────────────────────── */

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
    info(step, detail = '') {
      results.push({ step, result: 'INFO', detail });
      console.log(`${step}${detail ? `: ${detail}` : ''}`);
    },
    ok() {
      return results.every((entry) => entry.result !== 'FAIL');
    },
    results,
  };
}

/* ───────────────────────────── process checks ───────────────────────── */

function listNamedProcesses(names = PROCESS_NAMES) {
  const found = [];
  for (const name of names) {
    const result = spawnSync(
      'tasklist',
      ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', timeout: 30_000 },
    );
    if (result.error) {
      throw new Error(`tasklist is required to inspect processes: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(
        `tasklist exited ${result.status}: ${(result.stderr || result.stdout || '').trim()}`,
      );
    }
    found.push(...parseTasklistCsv(result.stdout, name));
  }
  return found;
}

function findFileRecursive(rootDir, predicate) {
  const queue = [rootDir];
  const found = [];
  while (queue.length > 0) {
    const dir = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) queue.push(full);
      else if (entry.isFile() && predicate(entry.name)) found.push(full);
    }
  }
  return found.sort();
}

function locateInstaller(opts) {
  if (opts.installer) {
    const resolved = path.resolve(opts.installer);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`installer not found: ${resolved}`);
    }
    return resolved;
  }
  const found = findFileRecursive(path.resolve(opts.bundleDir), (name) => name.endsWith('-setup.exe'));
  if (found.length !== 1) {
    throw new Error(
      `expected exactly one *-setup.exe under ${opts.bundleDir}, found ${found.length}` +
        (found.length ? ` (${found.map((p) => path.basename(p)).join(', ')})` : ''),
    );
  }
  return found[0];
}

function findInstallRoot(rootDir) {
  const queue = [rootDir];
  while (queue.length > 0) {
    const dir = queue.shift();
    if (
      fs.existsSync(path.join(dir, 'simmetric-chat.exe')) &&
      fs.existsSync(path.join(dir, 'MANIFEST.json'))
    ) {
      return dir;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) queue.push(path.join(dir, entry.name));
    }
  }
  return null;
}

function runChecked(label, command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: 180_000,
    ...options,
  });
  if (result.error) throw new Error(`${label}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(
      `${label} exited ${String(result.status)}: ${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  return result;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function tailLog(file, lines = 25) {
  try {
    const content = fs.readFileSync(file, 'utf8').trim().split('\n');
    return content.slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/** Tail the shell's boot logs (initdb/postgres) so a boot failure is actionable. */
function bootLogsTail(dataRoot) {
  const logs = [
    ['initdb.log', 20],
    ['postgres.log', 10],
  ]
    .map(([name, lines]) => {
      const tail = tailLog(path.join(dataRoot, 'logs', name), lines);
      return tail ? `\n--- ${name} ---\n${tail}` : '';
    })
    .join('');
  return logs;
}

/* ───────────────────────────── arm (a): shell ───────────────────────── */

async function checkHealth({ port, healthPath, nonce, label, report }) {
  let response;
  try {
    response = await apiJson({ port, path: healthPath });
  } catch (error) {
    report.fail(label, `${healthPath} request failed: ${error.message}`);
    return false;
  }
  const matched = response.status === 200 && String(response.text).includes(nonce);
  if (!matched) {
    report.fail(label, `${healthPath} -> ${response.status}, nonce match ${matched}`);
    return false;
  }
  report.pass(label, `${healthPath} echoes the per-process nonce`);
  return true;
}

function requestGracefulClose(pid) {
  // taskkill without /F posts WM_CLOSE to the process's windows; the Tauri
  // shell turns the window close into ExitRequested -> BootState::shutdown().
  const result = spawnSync('taskkill', ['/PID', String(pid)], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.error) {
    return { ok: false, detail: result.error.message };
  }
  return {
    ok: result.status === 0,
    detail: (result.stdout || result.stderr || '').trim(),
  };
}

function requestCloseMainWindow(pid) {
  const script =
    `$p = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue; ` +
    "if ($p -and $p.CloseMainWindow()) { Write-Output 'closed' } else { exit 3 }";
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  const closed = !result.error && result.status === 0 && String(result.stdout || '').trim() === 'closed';
  return { ok: closed, detail: (result.stderr || '').trim() };
}

function readPostmasterPid(pgdata) {
  try {
    const pid = Number(fs.readFileSync(path.join(pgdata, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** Best-effort forced cleanup for shell, sidecars and the app's PostgreSQL. */
function cleanupShellProcesses(child, manifest, fallbackPgdata = null) {
  const pids = new Set();
  if (child && Number.isInteger(child.pid)) pids.add(child.pid);
  if (manifest) {
    for (const pid of manifest.pids || []) pids.add(pid);
  }
  const pgdata = (manifest && manifest.pgdata) || fallbackPgdata;
  if (pgdata) {
    const postmaster = readPostmasterPid(pgdata);
    if (postmaster) pids.add(postmaster);
  }
  for (const pid of pids) {
    if (!isAlive(pid)) continue;
    try {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        encoding: 'utf8',
        timeout: 30_000,
      });
    } catch {
      // Already gone.
    }
  }
}

async function runShellArm({
  exePath,
  appDataRoot,
  timeoutMs,
  report,
  workDir,
  appLogPath,
  session,
}) {
  const dataRoot = path.join(appDataRoot, APP_DIR_NAME);
  if (fs.existsSync(dataRoot)) {
    report.fail('fresh-data-dir', `${dataRoot} exists before launch on a fresh runner`);
    return { appPid: null, manifest: null };
  }
  report.pass('fresh-data-dir', `${dataRoot} absent before launch`);

  const preexisting = listNamedProcesses();
  if (preexisting.length > 0) {
    report.fail(
      'clean-machine-processes',
      `pre-existing processes: ${preexisting.map((entry) => `${entry.name}:${entry.pid}`).join(', ')}`,
    );
    return { appPid: null, manifest: null };
  }
  report.pass('clean-machine-processes', 'no simmetric-node.exe or postgres.exe before install/launch');

  const fd = fs.openSync(appLogPath, 'a');
  let child;
  try {
    child = spawn(exePath, [], { env: process.env, detached: false, stdio: ['ignore', fd, fd] });
  } finally {
    // The child inherited its own duplicate of the log fd; close the parent's
    // so a thrown spawn cannot leak it (WR-07).
    fs.closeSync(fd);
  }
  let spawnError = null;
  child.on('error', (error) => {
    spawnError = error;
  });
  const pgdata = path.join(dataRoot, 'pgdata');
  if (session) {
    // Register cleanup state as soon as it exists so an exception after spawn
    // still lets runSmoke's finally kill the app, sidecars and PostgreSQL
    // (WR-07).
    session.child = child;
    session.pgdata = pgdata;
  }
  const runtimePath = path.join(dataRoot, 'runtime.json');
  let manifest = null;
  try {
    manifest = await waitFor(
      async () => {
        if (spawnError) {
          throw new Error(`the app failed to launch: ${spawnError.message}`);
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          // Throw so waitFor aborts immediately instead of burning the full
          // timeout on a crash-on-launch (WR-08).
          const reason =
            child.exitCode !== null ? `exit ${child.exitCode}` : `signal ${child.signalCode}`;
          throw new Error(
            `the app exited before runtime.json appeared (${reason}); ${tailLog(appLogPath, 20) || 'no app log'}`,
          );
        }
        try {
          return decodeRuntimeManifest(fs.readFileSync(runtimePath, 'utf8'));
        } catch {
          return null;
        }
      },
      { timeoutMs, intervalMs: 500 },
    );
  } catch (error) {
    report.fail('runtime-manifest', `${error.message}${bootLogsTail(dataRoot)}`);
    return { appPid: child.pid, manifest: null, child };
  }
  if (!manifest) {
    report.fail(
      'runtime-manifest',
      `runtime.json never appeared; ${tailLog(appLogPath, 20) || 'no app log'}${bootLogsTail(dataRoot)}`,
    );
    return { appPid: child.pid, manifest: null, child };
  }
  if (session) session.manifest = manifest;
  report.pass(
    'runtime-manifest',
    `${manifest.pids.length} sidecars, pgdata ${manifest.pgdata}`,
  );

  const live = manifest.pids.filter((pid) => isAlive(pid));
  if (live.length !== manifest.pids.length) {
    report.fail('sidecar-pids', `runtime.json pids alive ${live.length}/${manifest.pids.length}`);
    return { appPid: child.pid, manifest, child };
  }
  report.pass('sidecar-pids', `${live.length} sidecar pids alive`);

  const nodeProcesses = listNamedProcesses(['simmetric-node.exe']);
  const postgresProcesses = listNamedProcesses(['postgres.exe']);
  if (nodeProcesses.length < manifest.pids.length || postgresProcesses.length < 1) {
    report.fail(
      'installed-processes',
      `simmetric-node.exe ${nodeProcesses.length}, postgres.exe ${postgresProcesses.length}`,
    );
  } else {
    report.pass(
      'installed-processes',
      `simmetric-node.exe ${nodeProcesses.length}, postgres.exe ${postgresProcesses.length}`,
    );
  }

  const nitroOk = await checkHealth({
    port: manifest.nitroPort,
    healthPath: '/healthz',
    nonce: manifest.nonce,
    label: 'healthz-nitro',
    report,
  });
  const apiOk = await checkHealth({
    port: manifest.apiPort,
    healthPath: '/healthz',
    nonce: manifest.nonce,
    label: 'healthz-server',
    report,
  });
  const collectorOk = await checkHealth({
    port: manifest.collectorPort,
    healthPath: '/api/health',
    nonce: manifest.nonce,
    label: 'healthz-collector',
    report,
  });
  if (!nitroOk || !apiOk || !collectorOk) {
    return { appPid: child.pid, manifest, child };
  }

  // The WebView2 GUI content and the offline WebView2 install are not
  // exercised by this harness; record manual UAT honestly (never GUI PASS).
  report.info(
    'GUI_VERIFICATION=manual-uat',
    'runtime arm only; WebView2 GUI and offline WebView2 install require dated manual Windows UAT',
  );

  // ── orderly shutdown ────────────────────────────────────────────────
  const postmasterPid = readPostmasterPid(manifest.pgdata);
  const trackedPids = [child.pid, ...manifest.pids, postmasterPid].filter(
    (pid) => Number.isInteger(pid) && pid > 0,
  );

  const windowClose = requestCloseMainWindow(child.pid);
  if (!windowClose.ok) {
    requestGracefulClose(child.pid);
  }
  const allGone = await waitFor(
    async () => trackedPids.every((pid) => !isAlive(pid)),
    { timeoutMs: SHUTDOWN_TIMEOUT_MS, intervalMs: 250 },
  );
  if (!allGone) {
    const survivors = trackedPids.filter((pid) => isAlive(pid));
    report.fail('orderly-shutdown', `survivors after WM_CLOSE: ${survivors.join(', ')}`);
  } else {
    report.pass('orderly-shutdown', 'window close stopped shell, sidecars and PostgreSQL');
  }

  // No orphan installed processes may remain.
  const orphans = await waitFor(
    async () => {
      const remaining = listNamedProcesses();
      return remaining.length === 0 ? [] : null;
    },
    { timeoutMs: ORPHAN_TIMEOUT_MS, intervalMs: 500 },
  );
  if (orphans === null) {
    const remaining = listNamedProcesses();
    report.fail(
      'orphans',
      `processes survived shutdown: ${remaining.map((entry) => `${entry.name}:${entry.pid}`).join(', ')}`,
    );
  } else {
    report.pass('orphans', 'no simmetric-node.exe or postgres.exe remains');
  }

  return { appPid: child.pid, manifest, child };
}

/* ───────────────────────────── arm (b): runtime ─────────────────────── */

async function runRuntimeArm({ payloadRoot, workDir, report }) {
  const pgRoot = path.join(payloadRoot, 'pg');
  const binDir = path.join(pgRoot, 'bin');
  const shareDir = path.join(pgRoot, 'share');
  const initdb = path.join(binDir, 'initdb.exe');
  const pgctl = path.join(binDir, 'pg_ctl.exe');
  const psql = path.join(binDir, 'psql.exe');
  for (const required of [initdb, pgctl, psql]) {
    if (!fs.existsSync(required)) {
      report.fail('runtime-pg-tools', `missing installed tool ${required}`);
      return;
    }
  }
  report.pass('runtime-pg-tools', 'installed initdb.exe, pg_ctl.exe, psql.exe present');

  const pgdata = path.join(workDir, 'pgdata');
  const pgLog = path.join(workDir, 'runtime-postgres.log');
  const pwfile = path.join(workDir, 'pg-init-pw.txt');
  // Test-only superuser password: memory -> temp --pwfile -> removed in
  // finally. It never reaches argv, logs or runtime.json.
  const password = crypto.randomBytes(24).toString('base64url');
  const env = pgEnv(payloadRoot);
  let started = false;
  let postmasterPid = null;
  let port = null;

  const runSql = (sql) => {
    const result = spawnSync(psql, psqlArgs({ port, sql }), {
      encoding: 'utf8',
      env: { ...env, PGPASSWORD: password },
      timeout: 60_000,
    });
    if (result.error) throw new Error(`psql: ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(`psql exited ${String(result.status)}: ${(result.stderr || result.stdout || '').trim()}`);
    }
    return String(result.stdout || '').trim();
  };

  try {
    fs.writeFileSync(pwfile, password, { mode: 0o600 });
    runChecked('initdb.exe', initdb, initdbArgs({ pgdata, shareDir, pwfile }), { env });
    report.pass('runtime-initdb', 'throwaway PostgreSQL 19 cluster initialised');

    port = await getFreePort();
    // stdio ignored: the postmaster pg_ctl spawns inherits the runner's pipe
    // handles on Windows, so spawnSync would wait for EOF until it times out
    // (ETIMEDOUT) even though pg_ctl -w returned after the server was ready.
    runChecked('pg_ctl.exe start', pgctl, pgCtlStartArgs({ pgdata, port, logFile: pgLog }), {
      env,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    started = true;
    postmasterPid = readPostmasterPid(pgdata);
    const version = fs.readFileSync(path.join(pgdata, 'PG_VERSION'), 'utf8').trim();
    if (version !== PG_MAJOR) {
      report.fail('runtime-pg-start', `PG_VERSION is ${version}, expected ${PG_MAJOR}`);
      return;
    }
    report.pass('runtime-pg-start', `PostgreSQL ${version} on 127.0.0.1:${port}`);

    runSql('CREATE EXTENSION IF NOT EXISTS vector');
    const extension = runSql(
      "SELECT extname || ' ' || extversion FROM pg_extension WHERE extname = 'vector'",
    );
    if (!extension.startsWith('vector ')) {
      report.fail('runtime-pgvector', `CREATE EXTENSION vector not present (got ${JSON.stringify(extension)})`);
      return;
    }
    report.pass('runtime-pgvector', `CREATE EXTENSION vector -> ${extension}`);

    runSql('CREATE TABLE smoke_vectors (id serial PRIMARY KEY, embedding vector(3))');
    runSql("INSERT INTO smoke_vectors (embedding) VALUES ('[1,0,0]'), ('[0,1,0]'), ('[0,0,1]')");
    runSql('CREATE INDEX smoke_vectors_hnsw ON smoke_vectors USING hnsw (embedding vector_l2_ops)');
    const hnsw = runSql(
      "SELECT indexname FROM pg_indexes WHERE tablename = 'smoke_vectors' " +
        "AND indexdef ILIKE '%using hnsw%'",
    );
    if (!hnsw) {
      report.fail('runtime-hnsw', 'no HNSW index on smoke_vectors.embedding');
      return;
    }
    report.pass('runtime-hnsw', hnsw);

    const nearest = runSql("SELECT id FROM smoke_vectors ORDER BY embedding <-> '[1,0,0]' LIMIT 1");
    if (nearest !== '1') {
      report.fail('runtime-vector-query', `nearest neighbour id ${JSON.stringify(nearest)}, expected "1"`);
      return;
    }
    report.pass('runtime-vector-query', 'ORDER BY embedding <-> query returned id 1');

    runChecked('pg_ctl.exe stop', pgctl, pgCtlStopArgs({ pgdata, mode: 'fast' }), { env });
    started = false;
    if (postmasterPid !== null && isAlive(postmasterPid)) {
      report.fail('runtime-pg-stop', `postmaster pid ${postmasterPid} still alive after fast stop`);
    } else {
      report.pass('runtime-pg-stop', 'throwaway cluster stopped cleanly');
    }
  } catch (error) {
    report.fail('runtime-arm', error.message);
  } finally {
    if (started) {
      try {
        spawnSync(pgctl, pgCtlStopArgs({ pgdata, mode: 'immediate' }), {
          encoding: 'utf8',
          env,
          timeout: 30_000,
        });
      } catch {
        // Best effort on a failed run.
      }
      if (postmasterPid !== null && isAlive(postmasterPid)) {
        spawnSync('taskkill', ['/PID', String(postmasterPid), '/T', '/F'], {
          encoding: 'utf8',
          timeout: 15_000,
        });
      }
    }
    try {
      fs.rmSync(pwfile, { force: true });
    } catch {
      // Already removed.
    }
  }
}

/* ───────────────────────────── main smoke ───────────────────────────── */

async function runSmoke(opts) {
  const report = createReporter();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-smoke-win-'));
  const appLogPath = path.join(workDir, 'app.log');
  let shell = null;
  let child = null;
  const session = { child: null, manifest: null, pgdata: null };

  try {
    const installer = locateInstaller(opts);
    report.pass('installer', path.basename(installer));
    const installDir = opts.installDir ? path.resolve(opts.installDir) : undefined;

    const install = spawnSync(installer, installerArgs(installDir), {
      encoding: 'utf8',
      timeout: 600_000,
      windowsVerbatimArguments: true,
    });
    if (install.error) {
      report.fail('install', `installer failed to start: ${install.error.message}`);
      return 1;
    }
    if (install.status !== 0) {
      report.fail(
        'install',
        `installer exited ${install.status}: ${(install.stderr || install.stdout || '').trim()}`,
      );
      return 1;
    }
    report.pass('install', `silent install ${installerArgs(installDir).join(' ')}`);

    const expectedInstallRoot =
      installDir ||
      (process.env.LOCALAPPDATA
        ? path.join(process.env.LOCALAPPDATA, PRODUCT_NAME)
        : null);
    if (!expectedInstallRoot) {
      report.fail('install-root', 'LOCALAPPDATA is not set; pass --install-dir');
      return 1;
    }
    const installRoot = await waitFor(
      async () => findInstallRoot(expectedInstallRoot),
      { timeoutMs: 120_000, intervalMs: 1000 },
    );
    if (!installRoot) {
      report.fail('install-root', `simmetric-chat.exe + MANIFEST.json not found under ${expectedInstallRoot}`);
      return 1;
    }
    report.pass('install-root', installRoot);

    const payloadRoot = opts.resourceRoot ? path.resolve(opts.resourceRoot) : installRoot;
    const appDataRoot = process.env.APPDATA;
    if (!appDataRoot) {
      report.fail('appdata', 'APPDATA is not set');
      return 1;
    }
    const exePath = path.join(installRoot, 'simmetric-chat.exe');

    shell = await runShellArm({
      exePath,
      appDataRoot,
      timeoutMs: opts.timeoutSeconds * 1000,
      report,
      workDir,
      appLogPath,
      session,
    });
    child = shell.child || null;

    // Clean up any forced-kill survivors before the runtime arm so its
    // process inventory is isolated.
    cleanupShellProcesses(child, shell.manifest, session.pgdata);

    await runRuntimeArm({ payloadRoot, workDir, report });

    if (!report.ok()) return 1;
    console.log('SMOKE_OK');
    return 0;
  } catch (error) {
    report.fail('smoke', error && error.message ? error.message : String(error));
    return 1;
  } finally {
    cleanupShellProcesses(
      session.child || child,
      session.manifest || (shell ? shell.manifest : null),
      session.pgdata,
    );
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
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
  const assertThrows = (fn, pattern, message) => {
    let threw = false;
    try {
      fn();
    } catch (error) {
      threw = true;
      if (pattern && !pattern.test(error.message)) {
        throw new Error(`${message}: unexpected error "${error.message}"`);
      }
    }
    if (!threw) throw new Error(message);
  };

  check('parse-args', () => {
    const parsed = parseArgs([
      '--bundle-dir', 'dist',
      '--installer', 'C:\\tmp\\Simmetric Chat_x64-setup.exe',
      '--install-dir', 'C:\\tmp\\Simmetric Chat',
      '--resource-root', 'C:\\tmp\\payload',
      '--timeout', '90',
    ]);
    assert(parsed.bundleDir === 'dist', 'bundle-dir not parsed');
    assert(parsed.installer.endsWith('-setup.exe'), 'installer not parsed');
    assert(parsed.installDir === 'C:\\tmp\\Simmetric Chat', 'install-dir not parsed');
    assert(parsed.resourceRoot === 'C:\\tmp\\payload', 'resource-root not parsed');
    assert(parsed.timeoutSeconds === 90, 'timeout not parsed');
    assert(parseArgs(['--self-test']).selfTest === true, 'self-test flag not parsed');
    assertThrows(() => parseArgs(['--self-test', '--bogus']), /unknown argument/, 'unknown argument accepted');
    assertThrows(() => parseArgs(['--self-test', '--timeout', '0']), /positive/, 'zero timeout accepted');
    assertThrows(() => parseArgs(['--install-dir', 'x']), /required/, 'missing installer/bundle accepted');
  });

  check('installer-args', () => {
    assert(
      JSON.stringify(installerArgs()) === JSON.stringify(['/S']),
      'default installer args must be [/S]',
    );
    assert(
      JSON.stringify(installerArgs('')) === JSON.stringify(['/S']),
      'empty install dir must be [/S]',
    );
    const args = installerArgs('C:\\tmp\\Simmetric Chat');
    assert(
      JSON.stringify(args) === JSON.stringify(['/S', '/D=C:\\tmp\\Simmetric Chat']),
      `/D= install dir malformed: ${JSON.stringify(args)}`,
    );
    assert(args[args.length - 1].startsWith('/D='), '/D= must be the last installer argument');
  });

  check('liveness', () => {
    assert(isAlive(process.pid) === true, 'current process reported dead');
    assert(isAlive(0) === false, 'pid 0 reported alive');
    assert(isAlive(-1) === false, 'negative pid reported alive');
    const deadPid = process.platform === 'win32' ? 2147483647 : 999999;
    // A pid we did not spawn is either absent or unkillable; never claim alive
    // for an obviously synthetic high pid on the test host unless it exists.
    let alive = false;
    try {
      process.kill(deadPid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    if (!alive) assert(isAlive(deadPid) === false, 'dead pid reported alive');
  });

  check('runtime-manifest', () => {
    const base = {
      pgPort: 5433,
      apiPort: 3001,
      collectorPort: 3002,
      nitroPort: 3000,
      pgdata: 'C:\\Users\\runner\\AppData\\Roaming\\simmetric-chat\\pgdata',
      nonce: 'n',
      pids: [10, 11, 12],
    };
    const absent = decodeRuntimeManifest(JSON.stringify(base));
    assert(absent.nitroPort === 3000, 'port not decoded');
    assert(absent.pgSocketDir === undefined, 'absent pgSocketDir should stay absent');
    const empty = decodeRuntimeManifest(JSON.stringify({ ...base, pgSocketDir: '' }));
    assert(empty.pgSocketDir === '', 'empty pgSocketDir rejected');
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ pgPort: 1 })),
      /missing/,
      'incomplete manifest accepted',
    );
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ ...base, pgPort: '5433' })),
      /missing pgPort/,
      'string port accepted',
    );
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ ...base, pids: [] })),
      /pids/,
      'empty pids accepted',
    );
    assertThrows(() => decodeRuntimeManifest('{not json'), /not valid JSON/, 'malformed JSON accepted');
  });

  check('tasklist-csv', () => {
    const entries = parseTasklistCsv(
      '"simmetric-node.exe","1234","Console","1","40,000 K"\r\n' +
        '"postgres.exe","4321","Console","1","20,000 K"\r\n' +
        '"Image Name","PID","Session Name","Session#","Mem Usage"\r\n',
    );
    assert(entries.length === 2, `expected 2 tasklist entries, got ${entries.length}`);
    assert(entries[0].pid === 1234 && entries[0].name === 'simmetric-node.exe', 'first entry wrong');
    const onlyPg = parseTasklistCsv('"postgres.exe","4321","Console","1","20,000 K"', 'postgres.exe');
    assert(onlyPg.length === 1 && onlyPg[0].pid === 4321, 'name filter wrong');
    assert(parseTasklistCsv('INFO: No tasks are running which match the specified criteria.').length === 0);
  });

  check('pg-arg-builders', () => {
    const initdb = initdbArgs({ pgdata: 'D', shareDir: 'S', pwfile: 'P' });
    assert(initdb.includes('--auth-host=scram-sha-256'), 'host auth must be scram');
    assert(initdb.includes('--auth-local=scram-sha-256'), 'local auth must be scram');
    assert(initdb.includes('--locale-provider=builtin'), 'builtin locale provider missing');
    assert(initdb.includes('--pwfile=P'), 'pwfile missing');
    const start = pgCtlStartArgs({ pgdata: 'D', port: 5555, logFile: 'L' });
    const options = start[start.indexOf('-o') + 1];
    assert(options === '-c listen_addresses=127.0.0.1 -p 5555', `start options wrong: ${options}`);
    assert(!start.some((arg) => arg.startsWith('--pwfile')), 'start args must not carry a pwfile');
    const psql = psqlArgs({ port: 5555, sql: 'SELECT 1' });
    assert(psql.includes('-h') && psql.includes('127.0.0.1'), 'psql must target loopback TCP');
    assert(!psql.some((arg) => /PGPASSWORD|password/i.test(arg)), 'psql args must never carry a password');
    const stop = pgCtlStopArgs({ pgdata: 'D' });
    assert(stop[stop.length - 1] === 'stop', 'stop subcommand missing');
  });

  if (failures > 0) return 1;
  console.log('\nsmoke-desktop-windows self-test: OK');
  return 0;
}

/* ───────────────────────────── entrypoint ───────────────────────────── */

async function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  if (opts.selfTest) return selfTest();
  if (process.platform !== 'win32') {
    console.error(
      `smoke-desktop-windows.cjs must run on Windows (win32); current host: ${process.platform}`,
    );
    return 2;
  }
  return runSmoke(opts);
}

module.exports = {
  main,
  parseArgs,
  isAlive,
  installerArgs,
  decodeRuntimeManifest,
  parseTasklistCsv,
  initdbArgs,
  pgCtlStartArgs,
  pgCtlStopArgs,
  psqlArgs,
  pgEnv,
  httpRequest,
  apiJson,
  waitFor,
  createReporter,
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
