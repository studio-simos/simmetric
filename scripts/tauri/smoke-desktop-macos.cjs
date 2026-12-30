#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/smoke-desktop-macos.cjs
 *
 * Clean-machine smoke proof for the macOS dmg/app bundle (DESK-03, D-06,
 * D-07, D-09, D-10; research §Pattern 5, Pitfall 8/16).
 *
 * Two arms, both against the produced payload:
 *
 *   (a) shell arm — mount the `.dmg` via `hdiutil` (or take `--app`), copy
 *       `Simmetric Chat.app` into a fresh temp directory, launch
 *       `Contents/MacOS/simmetric-chat` with a fresh temp HOME, poll
 *       `~/Library/Application Support/simmetric-chat/runtime.json` for
 *       ports/pids/nonce, verify the Nitro, API and collector health endpoints
 *       echo the nonce, print `GUI_VERIFICATION=manual-uat` (the WKWebView GUI
 *       is never claimed headless), send SIGTERM and assert the shell, sidecars
 *       and postmaster exit with no `simmetric-node`/`postgres` orphans.
 *   (b) runtime arm — invoke the bundled `Contents/Resources/pg/bin/initdb`,
 *       `pg_ctl` and `psql` to create a throwaway cluster with the builtin
 *       C.UTF-8 locale and a trust Unix socket, run `CREATE EXTENSION vector`
 *       (0.8.7), create an HNSW index on a `vector(3)` column, run a vector
 *       query, fast-stop and assert the postmaster is gone. The test-only
 *       superuser password is generated in memory and written to a mode-0600
 *       temporary `--pwfile` removed in `finally`; it never reaches argv,
 *       logs, `runtime.json` or psql (which uses the trust socket).
 *
 * Zero dependencies. `main()` returns (a Promise of) the exit code; helpers
 * are exported for the host-independent `--self-test` and the sibling test.
 *
 * Usage:
 *   node scripts/tauri/smoke-desktop-macos.cjs --bundle-dir dist --arch arm64
 *   node scripts/tauri/smoke-desktop-macos.cjs --app "Simmetric Chat.app" --arch x64
 *   node scripts/tauri/smoke-desktop-macos.cjs --self-test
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
const PGVECTOR_VERSION = '0.8.7';
const SHUTDOWN_TIMEOUT_MS = 30_000;
const ORPHAN_TIMEOUT_MS = 15_000;
const DEFAULT_TIMEOUT_SECONDS = 300;
// macOS `sun_path` is 104 bytes including the NUL terminator.
const UNIX_SOCKET_PATH_MAX_BYTES = 103;
const PROCESS_NAMES = ['simmetric-node', 'postgres'];
const GUI_VERIFICATION = 'manual-uat';

/* ───────────────────────────── arg parsing ──────────────────────────── */

function parseArgs(argv) {
  const defaultArch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const opts = { selfTest: false, timeoutSeconds: DEFAULT_TIMEOUT_SECONDS, arch: defaultArch };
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
    } else if (arg === '--app') {
      opts.app = valueOf((index += 1), arg);
    } else if (arg === '--arch') {
      const value = valueOf((index += 1), arg);
      if (value !== 'arm64' && value !== 'x64') {
        throw new Error(`--arch must be arm64 or x64 (got "${value}")`);
      }
      opts.arch = value;
    } else if (arg === '--timeout-seconds') {
      const raw = valueOf((index += 1), arg);
      const seconds = Number(raw);
      if (!Number.isFinite(seconds) || seconds <= 0) {
        throw new Error('--timeout-seconds must be a positive number of seconds');
      }
      opts.timeoutSeconds = seconds;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (opts.bundleDir && opts.app) {
    throw new Error('--bundle-dir and --app are mutually exclusive');
  }
  if (opts.selfTest) return opts;
  if (!opts.app && !opts.bundleDir) {
    throw new Error('either --app <path> or --bundle-dir <dir> is required');
  }
  return opts;
}

/* ───────────────────────────── pure helpers ─────────────────────────── */

/**
 * Liveness through `process.kill(pid, 0)`: EPERM means the process exists but
 * belongs to someone else (still alive), ESRCH means it is gone. Never reads a
 * process pseudo-filesystem (Pitfall 16).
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

/**
 * Decode `runtime.json`. `pgSocketDir` is optional (absent is fine) and must
 * be a string (possibly empty) when present.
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
  if (parsed.pgSocketDir !== undefined && typeof parsed.pgSocketDir !== 'string') {
    throw new Error('runtime.json pgSocketDir must be a string when present');
  }
  return parsed;
}

/**
 * Parse `ps -axo pid=,comm=` output into `{ pid, name }` where `name` is the
 * basename of `comm` (macOS reports the full executable path).
 */
function parsePsOutput(text) {
  const entries = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = line.match(/^\s*(\d+)\s+(.+?)\s*$/);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const comm = match[2].trim();
    if (!comm) continue;
    entries.push({ pid, name: path.basename(comm) });
  }
  return entries;
}

function matchingProcesses(entries, names = PROCESS_NAMES) {
  const wanted = new Set(names);
  return entries.filter((entry) => wanted.has(entry.name));
}

function dmgAttachArgs(dmgPath, mountDir) {
  return ['attach', '-nobrowse', '-readonly', '-mountpoint', mountDir, dmgPath];
}

function dmgDetachArgs(mountDir) {
  return ['detach', mountDir, '-force'];
}

/**
 * `initdb` argv for macOS: trust local socket auth, scram host auth, and the
 * builtin C.UTF-8 locale (macOS 14 has no libc C.UTF-8; Pitfall 8).
 */
function initdbArgs({ pgdata, shareDir, pwfile }) {
  return [
    '-D', pgdata,
    '-U', PG_SUPERUSER,
    '--auth-local=trust',
    '--auth-host=scram-sha-256',
    '--encoding=UTF8',
    '--locale-provider=builtin',
    '--builtin-locale=C.UTF-8',
    '--no-instructions',
    '-L', shareDir,
    `--pwfile=${pwfile}`,
  ];
}

/**
 * Maximum length of a Unix socket directory for `port`: PostgreSQL creates
 * `<socketDir>/.s.PGSQL.<port>`, and the whole path must fit macOS `sun_path`
 * (104 bytes including the NUL terminator -> 103 usable bytes).
 */
function maxSocketDirLength(port) {
  const socketFile = `/.s.PGSQL.${String(port)}`;
  return UNIX_SOCKET_PATH_MAX_BYTES - socketFile.length;
}

/** `pg_ctl start` argv; the Unix socket directory must fit the sun_path limit. */
function pgCtlStartArgs({ pgdata, port, logFile, socketDir }) {
  if (typeof socketDir !== 'string' || socketDir.trim() === '') {
    throw new Error('pgCtlStartArgs requires a non-empty socketDir');
  }
  const socketDirBytes = Buffer.byteLength(socketDir, 'utf8');
  const maxLength = maxSocketDirLength(port);
  if (socketDirBytes > maxLength) {
    throw new Error(
      `socket directory path is too long for a Unix socket (${socketDirBytes} > ${maxLength}): ${socketDir}`,
    );
  }
  return [
    '-D', pgdata,
    '-l', logFile,
    '-o', `-c listen_addresses=127.0.0.1 -p ${port} -c unix_socket_directories=${socketDir}`,
    'start',
  ];
}

function pgCtlStopArgs({ pgdata }) {
  return ['-D', pgdata, '-m', 'fast', 'stop'];
}

/** `psql` argv over the trust Unix socket; never carries a password or TCP host. */
function psqlArgs({ socketDir, port, sql }) {
  if (typeof socketDir !== 'string' || socketDir.trim() === '') {
    throw new Error('psqlArgs requires a non-empty socketDir');
  }
  if (socketDir === '127.0.0.1' || socketDir === 'localhost') {
    throw new Error('psqlArgs must connect through the Unix socket, not loopback TCP');
  }
  return [
    '-h', socketDir,
    '-p', String(port),
    '-U', PG_SUPERUSER,
    '-d', 'postgres',
    '-v', 'ON_ERROR_STOP=1',
    '-tAc', sql,
  ];
}

/** Path env for the bundled PostgreSQL tools (rpath resolves dylibs on macOS). */
function pgEnv(resourceRoot) {
  const binDir = path.join(resourceRoot, 'pg', 'bin');
  const env = { ...process.env };
  env.PATH = [binDir, env.PATH || process.env.PATH || ''].filter(Boolean).join(path.delimiter);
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
 * for terminal failures such as an app that exited during boot).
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

/* ───────────────────────────── file helpers ─────────────────────────── */

function isDir(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function findFilesRecursive(rootDir, predicate) {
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

function locateDmg(bundleDir) {
  const root = path.resolve(bundleDir);
  const found = findFilesRecursive(root, (name) => name.endsWith('.dmg'));
  if (found.length !== 1) {
    throw new Error(
      `expected exactly one *.dmg under ${root}, found ${found.length}` +
        (found.length ? ` (${found.map((entry) => path.basename(entry)).join(', ')})` : ''),
    );
  }
  return found[0];
}

function findAppDir(rootDir) {
  const expected = path.join(rootDir, `${PRODUCT_NAME}.app`);
  if (isDir(expected)) return expected;
  const queue = [rootDir];
  while (queue.length > 0) {
    const dir = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name.endsWith('.app')) return full;
      queue.push(full);
    }
  }
  return null;
}

function copyAppToCleanDir(appSource, workDir) {
  const cleanDir = path.join(workDir, 'clean-machine');
  fs.mkdirSync(cleanDir, { recursive: true });
  const dest = path.join(cleanDir, `${PRODUCT_NAME}.app`);
  fs.cpSync(appSource, dest, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  return dest;
}

/**
 * Verify the clean-machine copy carries the sidecar runtime and the server
 * tree, and that the bundled Node executable actually runs — both with the
 * inherited environment and with the shell's restricted child environment
 * (only PATH/HOME/TMPDIR, cwd = Resources/server). Reports each check and
 * returns false on the first failure so a broken copy is pinpointed before
 * the shell launch.
 */
function probeCleanPayload(appDir, tempHome, report) {
  const nodePath = path.join(appDir, 'Contents', 'MacOS', 'simmetric-node');
  const shellPath = path.join(appDir, 'Contents', 'MacOS', 'simmetric-chat');
  const serverDir = path.join(appDir, 'Contents', 'Resources', 'server');
  const missing = [];
  for (const [label, file] of [
    ['MacOS/simmetric-chat', shellPath],
    ['MacOS/simmetric-node', nodePath],
    ['Resources/server', serverDir],
  ]) {
    if (!fs.existsSync(file)) missing.push(label);
  }
  if (missing.length > 0) {
    report.fail('clean-app-payload', `clean copy is missing: ${missing.join(', ')}`);
    return false;
  }
  const nodeStat = fs.statSync(nodePath);
  if (nodeStat.size <= 0 || (nodeStat.mode & 0o111) === 0) {
    report.fail(
      'clean-app-payload',
      `simmetric-node is not executable (size ${nodeStat.size}, mode ${(nodeStat.mode & 0o777).toString(8)})`,
    );
    return false;
  }
  report.pass('clean-app-payload', `simmetric-node ${nodeStat.size} bytes, Resources/server present`);

  const runProbe = (label, args, options) => {
    let result;
    try {
      result = spawnSync(nodePath, args, {
        encoding: 'utf8',
        timeout: 30_000,
        ...options,
      });
    } catch (error) {
      report.fail(label, `probe threw: ${error && error.message ? error.message : String(error)}`);
      return false;
    }
    if (result.error) {
      report.fail(
        label,
        `spawn failed: ${result.error.code || ''} ${result.error.message}`.trim(),
      );
      return false;
    }
    if (result.status !== 0) {
      report.fail(
        label,
        `exit ${String(result.status)}: ${(result.stderr || result.stdout || '').trim().slice(0, 400)}`,
      );
      return false;
    }
    return true;
  };

  if (
    !runProbe('bundled-node-exec', ['-e', 'process.stdout.write("NODE_OK")'], {
      env: { ...process.env, HOME: tempHome },
    })
  ) {
    return false;
  }
  report.pass('bundled-node-exec', 'bundled node runs from the clean copy');

  const shellEnv = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR']) {
    const value = key === 'HOME' ? tempHome : process.env[key];
    if (value !== undefined) shellEnv[key] = value;
  }
  const vapidProbe =
    'const { generateVAPIDKeys } = require(require.resolve("web-push", { paths: [process.cwd()] })); process.stdout.write(typeof generateVAPIDKeys === "function" ? "VAPID_OK" : "VAPID_BAD")';
  if (!runProbe('bundled-node-vapid-env', ['-e', vapidProbe], { cwd: serverDir, env: shellEnv })) {
    return false;
  }
  report.pass('bundled-node-vapid-env', 'bundled node resolves web-push with the shell env and cwd');
  return true;
}

function readPostmasterPid(pgdata) {
  try {
    const pid = Number(fs.readFileSync(path.join(pgdata, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function tailLog(file, lines = 25) {
  try {
    const content = fs.readFileSync(file, 'utf8').trim().split('\n');
    return content.slice(-lines).join('\n');
  } catch {
    return '';
  }
}

function bootLogsTail(dataRoot) {
  const logs = [
    ['initdb.log', 20],
    ['postgres.log', 10],
    ['desktop.log', 20],
  ]
    .map(([name, lines]) => {
      const tail = tailLog(path.join(dataRoot, 'logs', name), lines);
      return tail ? `\n--- ${name} ---\n${tail}` : '';
    })
    .join('');
  return logs;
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

function listNamedProcesses(names = PROCESS_NAMES) {
  const result = spawnSync('ps', ['-axo', 'pid=,comm='], {
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 16 << 20,
  });
  if (result.error) {
    throw new Error(`ps is required to inspect processes: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `ps exited ${result.status}: ${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  return matchingProcesses(parsePsOutput(result.stdout), names);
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

function sendSigterm(pid) {
  try {
    process.kill(pid, 'SIGTERM');
    return { ok: true, detail: '' };
  } catch (error) {
    return { ok: false, detail: error && error.message ? error.message : String(error) };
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
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
}

/**
 * Create an empty, unlocked keychain inside the temp HOME and select it as the
 * user's default keychain so the shell's OS-keyring boot (persistent VAPID
 * pair, session JWT) succeeds on a fresh runner. Without it
 * `SecKeychainCopyDomainDefault` fails with "A default keychain could not be
 * found" and the shell fails closed at boot. The temp HOME must carry both
 * `Library/Keychains` and `Library/Preferences`: the user default lives in
 * `~/Library/Preferences/com.apple.security.plist` and the setter silently
 * does nothing without that directory. Mirrors the temporary signing keychain
 * used by release.yml.
 */
function prepareTempKeychain(tempHome) {
  const keychainsDir = path.join(tempHome, 'Library', 'Keychains');
  // SecKeychainCopyDefault resolves the user default from
  // $HOME/Library/Preferences/com.apple.security.plist (falling back to
  // $HOME/Library/Keychains/login.keychain-db). Without the Preferences
  // directory, `security default-keychain -s` exits 0 but never persists and
  // the shell launched with HOME=tempHome still fails with "A default keychain
  // could not be found" (-25307).
  const prefsDir = path.join(tempHome, 'Library', 'Preferences');
  fs.mkdirSync(keychainsDir, { recursive: true });
  fs.mkdirSync(prefsDir, { recursive: true });
  // Never name it login.keychain-db: on macOS 15 arm64 runners
  // `security unlock-keychain` on a temp keychain with the login name fails
  // with error 51 even with the right password; any other name works.
  const keychain = path.join(keychainsDir, 'simmetric-smoke.keychain-db');
  const runSecurity = (args, env) => {
    const result = spawnSync('security', args, { env, encoding: 'utf8' });
    if (result.error) {
      throw new Error(`security ${args[0]} could not start: ${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(
        `security ${args[0]} failed (${String(result.status)}): ${(result.stderr || result.stdout || '').trim()}`,
      );
    }
    return result;
  };
  const tempEnv = { ...process.env, HOME: tempHome };
  // Random per-run password kept in memory only: an empty `-p ""` password
  // made `security unlock-keychain` fail with error 51 on macOS 15 runners.
  const password = crypto.randomBytes(24).toString('hex');
  runSecurity(['create-keychain', '-p', password, keychain], tempEnv);
  runSecurity(['set-keychain-settings', '-lut', '21600', keychain], tempEnv);
  runSecurity(['unlock-keychain', '-p', password, keychain], tempEnv);
  // Select it as the default/search keychain in the app's own environment
  // (the shell is launched with HOME=tempHome). The real runner HOME is left
  // untouched: the temp keychain disappears with tempHome.
  runSecurity(['default-keychain', '-d', 'user', '-s', keychain], tempEnv);
  runSecurity(['list-keychains', '-d', 'user', '-s', keychain], tempEnv);
  // Prove the setting persisted with a fresh process before launching the
  // shell: a no-op setter surfaces here as errSecNoDefaultKeychain (-25307).
  const verify = runSecurity(['default-keychain', '-d', 'user'], tempEnv);
  const shown = (verify.stdout || '').trim();
  if (!shown.includes(path.basename(keychain))) {
    throw new Error(
      `default-keychain did not stick for HOME=${tempHome}: expected ${keychain}, got ${shown || '(empty)'}`,
    );
  }
  return keychain;
}

async function runShellArm({
  appDir,
  tempHome,
  timeoutMs,
  report,
  workDir,
  appLogPath,
  session,
}) {
  const shellPath = path.join(appDir, 'Contents', 'MacOS', 'simmetric-chat');
  if (!fs.existsSync(shellPath)) {
    report.fail('app-binary', `missing ${shellPath}`);
    return { appPid: null, manifest: null };
  }
  const dataRoot = path.join(tempHome, 'Library', 'Application Support', APP_DIR_NAME);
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
  report.pass('clean-machine-processes', 'no simmetric-node or postgres before launch');

  const fd = fs.openSync(appLogPath, 'a');
  let child;
  try {
    child = spawn(shellPath, [], {
      env: { ...process.env, HOME: tempHome },
      detached: false,
      stdio: ['ignore', fd, fd],
    });
  } finally {
    // The child inherited its own duplicate of the log fd; close the parent's
    // so a thrown spawn cannot leak it.
    fs.closeSync(fd);
  }
  let spawnError = null;
  child.on('error', (error) => {
    spawnError = error;
  });
  const pgdata = path.join(dataRoot, 'pgdata');
  if (session) {
    // Register cleanup state as soon as it exists so an exception after spawn
    // still lets runSmoke's finally kill the app, sidecars and PostgreSQL.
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
  report.pass('runtime-manifest', `${manifest.pids.length} sidecars, pgdata ${manifest.pgdata}`);

  const live = manifest.pids.filter((pid) => isAlive(pid));
  if (live.length !== manifest.pids.length) {
    report.fail('sidecar-pids', `runtime.json pids alive ${live.length}/${manifest.pids.length}`);
    return { appPid: child.pid, manifest, child };
  }
  report.pass('sidecar-pids', `${live.length} sidecar pids alive`);

  const nodeProcesses = listNamedProcesses(['simmetric-node']);
  const postgresProcesses = listNamedProcesses(['postgres']);
  if (nodeProcesses.length < manifest.pids.length || postgresProcesses.length < 1) {
    report.fail(
      'installed-processes',
      `simmetric-node ${nodeProcesses.length}, postgres ${postgresProcesses.length}`,
    );
  } else {
    report.pass(
      'installed-processes',
      `simmetric-node ${nodeProcesses.length}, postgres ${postgresProcesses.length}`,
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

  // The WKWebView GUI is not exercised by this headless harness; record
  // manual UAT honestly and never claim GUI proof.
  report.info(
    'GUI_VERIFICATION=manual-uat',
    'shell and runtime arms only; WKWebView GUI requires dated manual macOS UAT',
  );

  // ── orderly shutdown ────────────────────────────────────────────────
  const postmasterPid = readPostmasterPid(manifest.pgdata);
  const trackedPids = [child.pid, ...manifest.pids, postmasterPid].filter(
    (pid) => Number.isInteger(pid) && pid > 0,
  );

  const term = sendSigterm(child.pid);
  if (!term.ok) {
    report.fail('sigterm', `could not signal shell pid ${child.pid}: ${term.detail}`);
  }
  const allGone = await waitFor(
    async () => trackedPids.every((pid) => !isAlive(pid)),
    { timeoutMs: SHUTDOWN_TIMEOUT_MS, intervalMs: 250 },
  );
  if (!allGone) {
    const survivors = trackedPids.filter((pid) => isAlive(pid));
    report.fail('orderly-shutdown', `survivors after SIGTERM: ${survivors.join(', ')}`);
  } else {
    report.pass('orderly-shutdown', 'SIGTERM stopped shell, sidecars and PostgreSQL');
  }

  // No orphan processes may remain.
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
    report.pass('orphans', 'no simmetric-node or postgres remains');
  }

  return { appPid: child.pid, manifest, child, workDir };
}

/* ───────────────────────────── arm (b): runtime ─────────────────────── */

/**
 * Tauri's macOS `resource_dir()` rejects any executable path that contains a
 * symlink (the starting-binary hardening), so the clean copy must live under
 * the canonical temp path. On macOS `os.tmpdir()` is `/var/folders/...` and
 * `/var` is a symlink to `private/var`: the shell would then fail to resolve
 * `Contents/Resources` and fall back to `Contents/MacOS`. Resolve the real
 * path before creating the directory.
 */
function realTempDir() {
  return fs.realpathSync(os.tmpdir());
}

/** A short canonical socket directory: macOS `sun_path` is 104 bytes (103 max). */
function makeShortSocketDir() {
  return fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'sm-'));
}

/**
 * A short temp HOME under the canonical `/tmp` (`/private/tmp`, no symlink):
 * on macOS `os.tmpdir()` is `/var/folders/<2>/<32>/T/`, and the app's
 * `pgdata/sock/.s.PGSQL.<port>` would exceed the 104-byte `sun_path` limit.
 */
function makeShortTempHome() {
  return fs.mkdtempSync(path.join(fs.realpathSync('/tmp'), 'sm-home-'));
}

async function runRuntimeArm({ resourceRoot, workDir, report }) {
  const pgRoot = path.join(resourceRoot, 'pg');
  const binDir = path.join(pgRoot, 'bin');
  const shareDir = path.join(pgRoot, 'share', 'postgresql');
  const initdb = path.join(binDir, 'initdb');
  const pgctl = path.join(binDir, 'pg_ctl');
  const psql = path.join(binDir, 'psql');
  for (const required of [initdb, pgctl, psql]) {
    if (!fs.existsSync(required)) {
      report.fail('runtime-pg-tools', `missing bundled tool ${required}`);
      return;
    }
  }
  report.pass('runtime-pg-tools', 'bundled initdb, pg_ctl and psql present');

  const pgdata = path.join(workDir, 'pgdata');
  const pgLog = path.join(workDir, 'runtime-postgres.log');
  const pwfile = path.join(workDir, 'pg-init-pw.txt');
  const socketDir = makeShortSocketDir();
  // Test-only superuser password: memory -> temp --pwfile -> removed in
  // finally. It never reaches argv (only the path does), logs or runtime.json.
  const password = crypto.randomBytes(24).toString('base64url');
  const env = pgEnv(resourceRoot);
  let started = false;
  let postmasterPid = null;
  let port = null;

  const runSql = (sql) => {
    const result = spawnSync(psql, psqlArgs({ socketDir, port, sql }), {
      encoding: 'utf8',
      env,
      timeout: 60_000,
    });
    if (result.error) throw new Error(`psql: ${result.error.message}`);
    if (result.status !== 0) {
      throw new Error(
        `psql exited ${String(result.status)}: ${(result.stderr || result.stdout || '').trim()}`,
      );
    }
    return String(result.stdout || '').trim();
  };

  try {
    fs.writeFileSync(pwfile, password, { mode: 0o600 });
    runChecked('initdb', initdb, initdbArgs({ pgdata, shareDir, pwfile }), { env });
    report.pass('runtime-initdb', 'throwaway PostgreSQL 19 cluster initialised (builtin C.UTF-8)');

    port = await getFreePort();
    runChecked(
      'pg_ctl start',
      pgctl,
      pgCtlStartArgs({ pgdata, port, logFile: pgLog, socketDir }),
      { env, stdio: ['ignore', 'ignore', 'ignore'] },
    );
    started = true;
    postmasterPid = readPostmasterPid(pgdata);

    const ready = await waitFor(
      async () => {
        const probe = spawnSync(psql, psqlArgs({ socketDir, port, sql: 'SELECT 1' }), {
          encoding: 'utf8',
          env,
          timeout: 15_000,
        });
        return probe.status === 0 && !probe.error;
      },
      { timeoutMs: 60_000, intervalMs: 500 },
    );
    if (!ready) {
      report.fail('runtime-pg-start', `psql never became ready over ${socketDir} port ${port}`);
      return;
    }

    const version = fs.readFileSync(path.join(pgdata, 'PG_VERSION'), 'utf8').trim();
    if (version !== PG_MAJOR) {
      report.fail('runtime-pg-start', `PG_VERSION is ${version}, expected ${PG_MAJOR}`);
      return;
    }
    report.pass('runtime-pg-start', `PostgreSQL ${version} via Unix socket trust on ${socketDir}`);

    runSql('CREATE EXTENSION IF NOT EXISTS vector');
    const extension = runSql(
      "SELECT extversion FROM pg_extension WHERE extname = 'vector'",
    );
    if (extension !== PGVECTOR_VERSION) {
      report.fail(
        'runtime-pgvector',
        `CREATE EXTENSION vector reported ${JSON.stringify(extension)}, expected "${PGVECTOR_VERSION}"`,
      );
      return;
    }
    report.pass('runtime-pgvector', `CREATE EXTENSION vector -> ${PGVECTOR_VERSION}`);

    runSql('CREATE TABLE smoke_vectors (id integer PRIMARY KEY, embedding vector(3))');
    runSql("INSERT INTO smoke_vectors (id, embedding) VALUES (1, '[1,0,0]'), (2, '[0,1,0]')");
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
      report.fail(
        'runtime-vector-query',
        `nearest neighbour id ${JSON.stringify(nearest)}, expected "1"`,
      );
      return;
    }
    report.pass('runtime-vector-query', 'ORDER BY embedding <-> query returned id 1');

    runChecked('pg_ctl stop', pgctl, pgCtlStopArgs({ pgdata }), { env });
    started = false;
    const stopped = await waitFor(async () => postmasterPid === null || !isAlive(postmasterPid), {
      timeoutMs: 15_000,
      intervalMs: 250,
    });
    if (!stopped) {
      report.fail('runtime-pg-stop', `postmaster pid ${postmasterPid} still alive after fast stop`);
    } else {
      report.pass('runtime-pg-stop', 'throwaway cluster stopped cleanly (fast)');
    }
  } catch (error) {
    report.fail('runtime-arm', error.message);
  } finally {
    if (started) {
      try {
        spawnSync(pgctl, ['-D', pgdata, '-m', 'immediate', 'stop'], {
          encoding: 'utf8',
          env,
          timeout: 30_000,
        });
      } catch {
        // Best effort on a failed run.
      }
      if (postmasterPid !== null && isAlive(postmasterPid)) {
        try {
          process.kill(postmasterPid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    }
    try {
      fs.rmSync(pwfile, { force: true });
    } catch {
      // Already removed.
    }
    try {
      fs.rmSync(socketDir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup.
    }
  }
}

/* ───────────────────────────── main smoke ───────────────────────────── */

async function runSmoke(opts) {
  const report = createReporter();
  const workDir = fs.mkdtempSync(path.join(realTempDir(), 'simmetric-smoke-mac-'));
  const appLogPath = path.join(workDir, 'app.log');
  let tempHome = null;
  let shell = null;
  let child = null;
  const session = { child: null, manifest: null, pgdata: null };
  let mountDir = null;
  let mounted = false;

  try {
    report.info('ARCH', opts.arch);
    let appSource;
    if (opts.app) {
      appSource = path.resolve(opts.app);
      if (!isDir(appSource)) {
        report.fail('app-bundle', `${appSource} is not an app directory`);
        return 1;
      }
      report.pass('app-bundle', path.basename(appSource));
    } else {
      const dmg = locateDmg(opts.bundleDir);
      report.pass('dmg', path.basename(dmg));
      mountDir = fs.mkdtempSync(path.join(workDir, 'dmg-mount-'));
      const attach = spawnSync('hdiutil', dmgAttachArgs(dmg, mountDir), {
        encoding: 'utf8',
        timeout: 180_000,
        maxBuffer: 16 << 20,
      });
      if (attach.error) {
        report.fail('dmg-attach', `hdiutil attach failed: ${attach.error.message}`);
        return 1;
      }
      if (attach.status !== 0) {
        report.fail(
          'dmg-attach',
          `hdiutil attach exited ${String(attach.status)}: ${(attach.stderr || attach.stdout || '').trim()}`,
        );
        return 1;
      }
      mounted = true;
      report.pass('dmg-attach', `mounted ${path.basename(dmg)}`);
      appSource = findAppDir(mountDir);
      if (!appSource) {
        report.fail('app-bundle', `no *.app bundle found under ${mountDir}`);
        return 1;
      }
    }

    const appDir = copyAppToCleanDir(appSource, workDir);
    if (fs.realpathSync(workDir) !== workDir) {
      report.fail(
        'clean-app-copy',
        `${workDir} resolves through a symlink to ${fs.realpathSync(workDir)}; Tauri's macOS resource_dir rejects symlinked paths`,
      );
      return 1;
    }
    report.pass('clean-app-copy', appDir);

    tempHome = makeShortTempHome();
    report.pass('temp-home', tempHome);
    try {
      const keychain = prepareTempKeychain(tempHome);
      report.pass('temp-keychain', keychain);
    } catch (error) {
      report.fail('temp-keychain', error && error.message ? error.message : String(error));
      return 1;
    }
    if (!probeCleanPayload(appDir, tempHome, report)) {
      return 1;
    }

    shell = await runShellArm({
      appDir,
      tempHome,
      timeoutMs: opts.timeoutSeconds * 1000,
      report,
      workDir,
      appLogPath,
      session,
    });
    child = shell.child || null;

    // The clean copy exists; detach the dmg before the runtime arm (the
    // finally block still detaches if we bail earlier).
    if (mounted && mountDir) {
      try {
        spawnSync('hdiutil', dmgDetachArgs(mountDir), { encoding: 'utf8', timeout: 120_000 });
      } catch {
        // Best-effort detach; finally retries.
      }
      mounted = false;
    }

    // Clean up any forced-kill survivors before the runtime arm so its
    // process inventory is isolated.
    cleanupShellProcesses(child, shell.manifest, session.pgdata);

    await runRuntimeArm({
      resourceRoot: path.join(appDir, 'Contents', 'Resources'),
      workDir,
      report,
    });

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
    if (mounted && mountDir) {
      try {
        spawnSync('hdiutil', dmgDetachArgs(mountDir), { encoding: 'utf8', timeout: 120_000 });
      } catch {
        // Best-effort detach.
      }
    }
    if (tempHome) {
      try {
        fs.rmSync(tempHome, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    }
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
    const defaultArch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const parsed = parseArgs([
      '--bundle-dir', 'dist',
      '--arch', 'arm64',
      '--timeout-seconds', '90',
    ]);
    assert(parsed.bundleDir === 'dist', 'bundle-dir not parsed');
    assert(parsed.arch === 'arm64', 'arch not parsed');
    assert(parsed.timeoutSeconds === 90, 'timeout-seconds not parsed');
    assert(parseArgs(['--app', '/tmp/Simmetric Chat.app']).app === '/tmp/Simmetric Chat.app', 'app not parsed');
    assert(parseArgs(['--bundle-dir', 'dist']).arch === defaultArch, 'default arch wrong');
    assert(parseArgs(['--self-test']).selfTest === true, 'self-test flag not parsed');
    assertThrows(() => parseArgs(['--self-test', '--bogus']), /unknown argument/, 'unknown argument accepted');
    assertThrows(() => parseArgs(['--bundle-dir']), /requires a value/, 'missing value accepted');
    assertThrows(
      () => parseArgs(['--bundle-dir', 'dist', '--app', '/tmp/a.app']),
      /mutually exclusive/,
      '--bundle-dir and --app accepted together',
    );
    assertThrows(() => parseArgs(['--bundle-dir', 'dist', '--arch', 'ppc']), /arm64 or x64/, 'bad arch accepted');
    assertThrows(
      () => parseArgs(['--bundle-dir', 'dist', '--timeout-seconds', '0']),
      /positive/,
      'zero timeout accepted',
    );
    assertThrows(() => parseArgs(['--arch', 'arm64']), /required/, 'missing app/bundle-dir accepted');
  });

  check('liveness', () => {
    assert(isAlive(process.pid) === true, 'current process reported dead');
    assert(isAlive(0) === false, 'pid 0 reported alive');
    assert(isAlive(-1) === false, 'negative pid reported alive');
    const deadPid = 999999;
    let alive = false;
    try {
      process.kill(deadPid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    if (!alive) assert(isAlive(deadPid) === false, 'dead pid reported alive');
    const source = fs.readFileSync(__filename, 'utf8');
    const procPath = ['', 'proc'].join('/');
    assert(!source.includes(procPath), 'harness must never read a proc pseudo-filesystem');
    assert(source.includes('process.kill(pid, 0)'), 'liveness must use process.kill(pid, 0)');
  });

  check('runtime-manifest', () => {
    const base = {
      pgPort: 5433,
      apiPort: 3001,
      collectorPort: 3002,
      nitroPort: 3000,
      pgdata: '/Users/runner/Library/Application Support/simmetric-chat/pgdata',
      nonce: 'n',
      pids: [10, 11, 12],
    };
    const absent = decodeRuntimeManifest(JSON.stringify(base));
    assert(absent.nitroPort === 3000, 'port not decoded');
    assert(absent.pgSocketDir === undefined, 'absent pgSocketDir should stay absent');
    const empty = decodeRuntimeManifest(JSON.stringify({ ...base, pgSocketDir: '' }));
    assert(empty.pgSocketDir === '', 'empty pgSocketDir rejected');
    const socket = decodeRuntimeManifest(JSON.stringify({ ...base, pgSocketDir: '/tmp/sm-abc' }));
    assert(socket.pgSocketDir === '/tmp/sm-abc', 'string pgSocketDir rejected');
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ pgPort: 1 })),
      /missing/,
      'incomplete manifest accepted',
    );
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ ...base, apiPort: '3001' })),
      /missing apiPort/,
      'string port accepted',
    );
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ ...base, nonce: '' })),
      /missing nonce/,
      'empty nonce accepted',
    );
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ ...base, pids: [] })),
      /pids/,
      'empty pids accepted',
    );
    assertThrows(
      () => decodeRuntimeManifest(JSON.stringify({ ...base, pgSocketDir: 42 })),
      /pgSocketDir/,
      'numeric pgSocketDir accepted',
    );
    assertThrows(
      () => decodeRuntimeManifest('{not json'),
      /not valid JSON/,
      'malformed JSON accepted',
    );
  });

  check('ps-output', () => {
    const entries = parsePsOutput(
      '  101 /Applications/Simmetric Chat.app/Contents/MacOS/simmetric-node\n' +
        '  202 /tmp/Simmetric Chat.app/Contents/Resources/pg/bin/postgres\n' +
        '  303 /usr/bin/login\n' +
        '    bad line\n',
    );
    assert(entries.length === 3, `expected 3 ps entries, got ${entries.length}`);
    assert(entries[0].pid === 101 && entries[0].name === 'simmetric-node', 'first ps entry wrong');
    assert(entries[1].pid === 202 && entries[1].name === 'postgres', 'second ps entry wrong');
    const matched = matchingProcesses(entries);
    assert(matched.length === 2, 'matchingProcesses did not filter to node/postgres');
    assert(
      matched.every((entry) => entry.name === 'simmetric-node' || entry.name === 'postgres'),
      'matchingProcesses returned a foreign process',
    );
  });

  check('dmg-args', () => {
    assert(
      JSON.stringify(dmgAttachArgs('/tmp/Simmetric Chat_x64.dmg', '/tmp/mnt')) ===
        JSON.stringify([
          'attach',
          '-nobrowse',
          '-readonly',
          '-mountpoint',
          '/tmp/mnt',
          '/tmp/Simmetric Chat_x64.dmg',
        ]),
      'dmgAttachArgs malformed',
    );
    assert(
      JSON.stringify(dmgDetachArgs('/tmp/mnt')) === JSON.stringify(['detach', '/tmp/mnt', '-force']),
      'dmgDetachArgs malformed',
    );
  });

  check('pg-arg-builders', () => {
    const initdb = initdbArgs({ pgdata: 'D', shareDir: 'S', pwfile: 'P' });
    assert(initdb.includes('--auth-local=trust'), 'local auth must be trust');
    assert(initdb.includes('--auth-host=scram-sha-256'), 'host auth must be scram');
    assert(initdb.includes('--locale-provider=builtin'), 'builtin locale provider missing');
    assert(initdb.includes('--builtin-locale=C.UTF-8'), 'builtin C.UTF-8 locale missing');
    assert(!initdb.includes('--locale=C.UTF-8'), 'macOS must not use the libc C.UTF-8 locale');
    assert(initdb.includes('--pwfile=P'), 'pwfile missing');
    assert(initdb.includes('-U') && initdb.includes('simmetricchat'), 'superuser missing');

    const start = pgCtlStartArgs({ pgdata: 'D', port: 5555, logFile: 'L', socketDir: '/tmp/sm-a' });
    const options = start[start.indexOf('-o') + 1];
    assert(
      options ===
        '-c listen_addresses=127.0.0.1 -p 5555 -c unix_socket_directories=/tmp/sm-a',
      `start options wrong: ${options}`,
    );
    assert(start[start.length - 1] === 'start', 'start subcommand missing');
    assert(maxSocketDirLength(54321) === 88, 'a 5-digit port must leave 88 directory bytes');
    assert(maxSocketDirLength(5432) === 89, 'a 4-digit port must leave 89 directory bytes');
    const maxDir = maxSocketDirLength(5555);
    const atLimit = `/${'a'.repeat(maxDir - 1)}`;
    assert(
      pgCtlStartArgs({ pgdata: 'D', port: 5555, logFile: 'L', socketDir: atLimit }).length > 0,
      'socket dir at the sun_path limit must be accepted',
    );
    assertThrows(
      () =>
        pgCtlStartArgs({
          pgdata: 'D',
          port: 5555,
          logFile: 'L',
          socketDir: `${atLimit}a`,
        }),
      /too long/,
      'overlong socket dir accepted',
    );

    const stop = pgCtlStopArgs({ pgdata: 'D' });
    assert(
      stop[stop.length - 2] === 'fast' && stop[stop.length - 1] === 'stop',
      'stop must end with fast stop',
    );

    const psql = psqlArgs({ socketDir: '/tmp/sm-a', port: 5555, sql: 'SELECT 1' });
    assert(psql[psql.indexOf('-h') + 1] === '/tmp/sm-a', 'psql must target the Unix socket');
    assert(!psql.includes('127.0.0.1'), 'psql must not target loopback TCP');
    assert(!psql.some((arg) => /PGPASSWORD|password/i.test(arg)), 'psql args must never carry a password');
  });

  check('clean-payload-probe', () => {
    const source = fs.readFileSync(__filename, 'utf8');
    assert(source.includes('function probeCleanPayload'), 'clean payload probe missing');
    assert(source.includes("'bundled-node-exec'"), 'bundled node exec probe missing');
    assert(source.includes("'bundled-node-vapid-env'"), 'bundled node shell-env probe missing');
    assert(source.includes('function realTempDir'), 'canonical temp dir helper missing');
  });

  check('temp-keychain', () => {
    const source = fs.readFileSync(__filename, 'utf8');
    assert(source.includes('function prepareTempKeychain'), 'temp keychain helper missing');
    assert(source.includes("'create-keychain'"), 'temp keychain must be created');
    assert(source.includes("'unlock-keychain'"), 'temp keychain must be unlocked');
    assert(source.includes("'default-keychain'"), 'temp keychain must become the default keychain');
    assert(
      source.includes("'Preferences'"),
      'temp HOME needs Library/Preferences: default-keychain -s is a silent no-op without it',
    );
    assert(
      source.includes('default-keychain did not stick'),
      'temp keychain setup must verify the default persisted with a fresh getter',
    );
    assert(
      source.includes("'simmetric-smoke.keychain-db'"),
      'the temp keychain must not use the login.keychain-db name (unlock fails with error 51)',
    );
    // Built at runtime so this assertion does not match its own literal.
    const emptyPasswordArg = "'-p'" + ", ''";
    assert(
      !source.includes(emptyPasswordArg),
      'the temp keychain must use a random password: empty -p "" fails unlock with error 51',
    );
  });

  check('gui-honesty', () => {
    const source = fs.readFileSync(__filename, 'utf8');
    assert(source.includes('GUI_VERIFICATION=manual-uat'), 'GUI_VERIFICATION=manual-uat missing');
    assert(
      !/report\.pass\(\s*['"`][^'"`]*GUI/i.test(source),
      'harness must never claim GUI PASS (only GUI_VERIFICATION=manual-uat)',
    );
    assert(source.includes("report.pass('orphans'"), 'harness must assert no orphan processes');
    assert(source.includes("fs.rmSync(pwfile, { force: true })"), 'pwfile cleanup missing');
  });

  if (failures > 0) return 1;
  console.log('\nsmoke-desktop-macos self-test: OK');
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
  if (process.platform !== 'darwin') {
    console.log(
      `smoke-desktop-macos.cjs must run on darwin (macOS); current host: ${process.platform}`,
    );
    return 2;
  }
  return runSmoke(opts);
}

module.exports = {
  main,
  parseArgs,
  isAlive,
  decodeRuntimeManifest,
  parsePsOutput,
  matchingProcesses,
  dmgAttachArgs,
  dmgDetachArgs,
  initdbArgs,
  maxSocketDirLength,
  pgCtlStartArgs,
  pgCtlStopArgs,
  psqlArgs,
  httpRequest,
  apiJson,
  waitFor,
  createReporter,
  prepareTempKeychain,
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
