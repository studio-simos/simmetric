#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Pin the desktop-session contract across Rust, config, capability and the
 * frontend (G-265-1, TAURI-03, TAURI-04).
 *
 * The jsdom suites run with the desktop shell OFF, so they cannot observe the
 * restore-before-gate wiring. This gate reads the sources and fails when any
 * link is removed: the three keyring commands, their build-generated
 * permissions, the desktop CSP grant, and the frontend's hydration seam
 * (`hydrateToken()` before the gate settles, readiness derived from the
 * hydrated flag).
 *
 * The runner (scripts/run-script-selftests.cjs) auto-discovers
 * scripts/*.test.cjs.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(REPO_ROOT, 'src-tauri', 'src');
const FRONTEND_SRC = path.join(REPO_ROOT, 'packages', 'frontend', 'src');

// `src-tauri/` is excluded from the publication tree until TAURI-05 lifts it
// (prepare-public-release.cjs). In that tree the Rust source is absent, so this
// gate is a loud skip, exactly like the other src-tauri self-tests.
if (!fs.existsSync(SRC_DIR) || !fs.existsSync(path.join(SRC_DIR, 'session.rs'))) {
  console.log('SKIP src-tauri is not part of the publication tree');
  console.log('\ntauri-desktop-session self-test: OK');
  process.exit(0);
}

function read(...segments) {
  return fs.readFileSync(path.join(REPO_ROOT, ...segments), 'utf8');
}

/** The source slice from `signature` up to the next top-level export/command. */
function bodyAfter(source, signature, stopPattern) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `missing expected signature: ${signature}`);
  const rest = source.slice(start);
  const next = rest.slice(signature.length).search(stopPattern);
  return next === -1 ? rest : rest.slice(0, signature.length + next);
}

/* ── (a) capability: main window, remote loopback, the five declared grants ── */

const capability = JSON.parse(read('src-tauri', 'capabilities', 'desktop-session.json'));
const EXPECTED_CAPABILITY_PERMISSIONS = [
  'allow-clear-session-token',
  'allow-load-session-token',
  'allow-oauth-loopback-ready',
  'allow-open-system-browser',
  'allow-save-session-token',
];
assert.strictEqual(capability.identifier, 'desktop-session');
assert.strictEqual(capability.local, false);
assert.deepStrictEqual(capability.remote.urls, ['http://127.0.0.1:*']);
assert.ok(
  Array.isArray(capability.windows) && capability.windows.includes('main'),
  'the capability must target the "main" window',
);
assert.deepStrictEqual(
  [...capability.permissions].sort(),
  EXPECTED_CAPABILITY_PERMISSIONS,
  'the capability must grant exactly the three session permissions plus the two Phase 270 OAuth loopback/browser permissions',
);
console.log('PASS (a) capability grants exactly the three session and two OAuth permissions to the remote main window');

/* ── (b) build.rs declares the five commands in the app manifest ─────── */

const buildRs = read('src-tauri', 'build.rs');
assert.match(
  buildRs,
  /AppManifest::new\s*\(\s*\)\s*\.commands\s*\(/,
  'build.rs must declare AppManifest::new().commands(...)',
);
for (const command of [
  'load_session_token',
  'save_session_token',
  'clear_session_token',
  'oauth_loopback_ready',
  'open_system_browser',
]) {
  assert.ok(buildRs.includes(`"${command}"`), `build.rs must declare the ${command} command`);
}
console.log('PASS (b) build.rs declares the three session and two OAuth commands in the app manifest');

/* ── (c) the Tauri global façade is off ────────────────────────────────── */

const tauriConf = JSON.parse(read('src-tauri', 'tauri.conf.json'));
assert.strictEqual(
  tauriConfigValue(tauriConf),
  false,
  'tauri.conf.json must set app.withGlobalTauri = false',
);
console.log('PASS (c) tauri.conf.json disables the global Tauri façade via withGlobalTauri = false');

function tauriConfigValue(config) {
  return config && config.app ? config.app.withGlobalTauri : undefined;
}

/* ── (d) lib.rs registers the commands and flags the Nitro child ──────── */

const libRs = read('src-tauri', 'src', 'lib.rs');
assert.match(libRs, /\.invoke_handler\s*\(\s*tauri::generate_handler\s*!\[/, 'lib.rs must register the commands');
for (const handler of [
  'session::load_session_token',
  'session::save_session_token',
  'session::clear_session_token',
  'oauth_loopback::oauth_loopback_ready',
  'oauth_loopback::open_system_browser',
]) {
  assert.ok(libRs.includes(handler), `lib.rs must register ${handler}`);
}
assert.match(
  libRs,
  /sidecars::apply_desktop_marker\s*\(\s*&mut\s+nitro_env\s*\)/,
  'lib.rs must apply the SIM_DESKTOP=1 desktop marker to the Nitro child env',
);
assert.match(
  libRs,
  /sidecars::apply_desktop_marker\s*\(\s*&mut\s+server_env\s*\)/,
  'lib.rs must apply the SIM_DESKTOP=1 desktop marker to the server child env',
);
const sidecarsRs = read('src-tauri', 'src', 'sidecars.rs');
assert.match(
  sidecarsRs,
  /pub fn apply_desktop_marker[\s\S]{0,300}?env\.push\s*\(\s*\(\s*"SIM_DESKTOP"\s*,\s*"1"\.to_string\s*\(\s*\)\s*\)\s*\)/,
  'sidecars.rs apply_desktop_marker must push SIM_DESKTOP=1 onto the sidecar env',
);
console.log('PASS (d) lib.rs registers the three handlers and applies SIM_DESKTOP=1 to server/Nitro');

/* ── (e) session.rs guards the origin and validates the token shape ────── */

const sessionRs = read('src-tauri', 'src', 'session.rs');
for (const fragment of [
  'origin_matches',
  'ensure_app_origin',
  'valid_session_token',
  'url.scheme() == "http"',
  'url.host_str() == Some("127.0.0.1")',
  'url.port() == Some(port)',
  "split('.')",
  '8192',
]) {
  assert.ok(sessionRs.includes(fragment), `session.rs is missing the origin/token guard: ${fragment}`);
}
const secretsRs = read('src-tauri', 'src', 'secrets.rs');
assert.ok(secretsRs.includes('session_token'), 'secrets.rs must name the session_token account');
assert.ok(secretsRs.includes('delete_credential'), 'secrets.rs must delete the keyring entry');
console.log('PASS (e) session.rs checks the origin and token shape; secrets.rs owns the session account');

/* ── (f) auth-token.ts imports the bridge and mirrors every transition ── */

const authToken = read('packages', 'frontend', 'src', 'lib', 'auth-token.ts');
assert.match(
  authToken,
  /from\s+["']@\/lib\/desktop-bridge["']/,
  'auth-token.ts must import the desktop bridge',
);
assert.match(authToken, /export\s+async\s+function\s+hydrateToken\s*\(/, 'auth-token.ts must export hydrateToken');

const hydrateBody = bodyAfter(authToken, 'export async function hydrateToken', /\nexport\s+/);
assert.match(hydrateBody, /loadSessionToken\s*\(/, 'hydrateToken must read the keyring via loadSessionToken');

// The read must NEVER be gated behind an empty-localStorage check: the keyring
// is authoritative even when a stale per-origin token already exists.
assert.doesNotMatch(
  authToken,
  /if\s*\(\s*!\s*getToken\s*\(/,
  'hydrateToken must not gate loadSessionToken behind !getToken()',
);
assert.doesNotMatch(
  authToken,
  /if\s*\(\s*(window\.)?localStorage\.getItem\s*\(/,
  'hydrateToken must not gate loadSessionToken behind a localStorage.getItem() check',
);

const setBody = bodyAfter(authToken, 'export function setToken', /\nexport\s+/);
assert.match(setBody, /saveSessionToken\s*\(/, 'setToken must mirror the token to the keyring');
const clearBody = bodyAfter(authToken, 'export function clearToken', /\nexport\s+/);
assert.match(clearBody, /clearSessionToken\s*\(/, 'clearToken must clear the keyring copy');
console.log('PASS (f) auth-token.ts restores from the keyring and mirrors set/clear back');

/* ── (g) use-token.ts exposes the hydration snapshot hook ─────────────── */

const useToken = read('packages', 'frontend', 'src', 'hooks', 'use-token.ts');
assert.match(useToken, /export\s+function\s+useTokenHydrated\s*\(/, 'use-token.ts must export useTokenHydrated');
assert.ok(useToken.includes('subscribeTokenHydrated'), 'useTokenHydrated must subscribe to the hydration store');
assert.ok(useToken.includes('getTokenHydrated'), 'useTokenHydrated must read the hydration snapshot');
console.log('PASS (g) use-token.ts exposes useTokenHydrated over the hydration store');

/* ── (h) the gate hydrates on mount and gates readiness on it ─────────── */

const authGate = read('packages', 'frontend', 'src', 'components', 'auth', 'auth-gate.tsx');
assert.ok(authGate.includes('void hydrateToken(') || /hydrateToken\s*\(/.test(authGate), 'auth-gate.tsx must trigger hydrateToken()');
assert.match(authGate, /const\s+hydrated\s*=\s*useTokenHydrated\s*\(\s*\)/, 'auth-gate.tsx must read useTokenHydrated()');
assert.match(authGate, /const\s+ready\s*=\s*mounted\s*&&\s*hydrated/, 'auth-gate.tsx must compute ready = mounted && hydrated');
assert.match(authGate, /useMe\(\s*ready\b/, 'useMe must be gated on ready');
assert.match(authGate, /useSystemIsInitialized\(\s*ready\s*\)/, 'useSystemIsInitialized must be gated on ready');
assert.match(
  authGate,
  /resolveAuthPhase\(\{[\s\S]{0,200}?mounted:\s*ready/,
  'resolveAuthPhase must receive ready as its mounted input',
);
console.log('PASS (h) auth-gate.tsx hydrates on mount and derives readiness from the hydrated flag');

/* ── (i) desktop CSP arm gated on the Nitro child env ─────────────────── */

const cspTs = read('packages', 'frontend', 'src', 'lib', 'csp.ts');
assert.ok(cspTs.includes('ipc: http://ipc.localhost'), 'csp.ts must name the Tauri IPC transport');
const serverTs = read('packages', 'frontend', 'src', 'server.ts');
assert.match(
  serverTs,
  /process\.env\[["']SIM_DESKTOP["']\]\s*===\s*["']1["']/,
  'server.ts must gate the desktop CSP arm on SIM_DESKTOP=1',
);
console.log('PASS (i) csp.ts grants the IPC transport only under SIM_DESKTOP=1');

/* ── (j) the generated permission files stay out of the tree ──────────── */

const gitignore = read('.gitignore');
assert.ok(
  gitignore.includes('src-tauri/permissions/autogenerated/'),
  '.gitignore must ignore src-tauri/permissions/autogenerated/',
);
console.log('PASS (j) .gitignore ignores the generated permission files');

/* ── (k) static IPC/Tauri reference gate (D-13) ────────────────────────── */

function walkSourceFiles(dir, { skipDirs = [], filter = () => true } = {}) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.includes(entry.name)) continue;
      out.push(...walkSourceFiles(full, { skipDirs, filter }));
    } else if (entry.isFile() && filter(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function toPosixRelative(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

const frontendSources = walkSourceFiles(FRONTEND_SRC, {
  skipDirs: ['test'],
  filter: (name) => /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name),
}).map((file) => ({
  rel: toPosixRelative(FRONTEND_SRC, file),
  content: fs.readFileSync(file, 'utf8'),
}));

// Only the first-party bridge may read the always-injected Tauri internals.
const internalsRefs = frontendSources.filter((source) =>
  source.content.includes('__TAURI_INTERNALS__'),
);
assert.ok(
  internalsRefs.length > 0 &&
    internalsRefs.every((source) => source.rel === 'lib/desktop-bridge.ts'),
  `only lib/desktop-bridge.ts may reference __TAURI_INTERNALS__ (found: ${internalsRefs.map((source) => source.rel).join(', ') || 'none'})`,
);

// The removed global façade must not reappear anywhere in first-party code.
const bareTauriRefs = frontendSources.filter((source) =>
  /__TAURI__(?!_INTERNALS)/.test(source.content),
);
assert.deepStrictEqual(
  bareTauriRefs.map((source) => source.rel),
  [],
  'non-test frontend sources must not reference the bare __TAURI__ global',
);

const bridgeSource = frontendSources.find((source) => source.rel === 'lib/desktop-bridge.ts');
assert.ok(bridgeSource, 'lib/desktop-bridge.ts must exist');
assert.ok(
  !bridgeSource.content.includes('__TAURI__.core'),
  'desktop-bridge.ts must not use __TAURI__.core',
);
assert.ok(
  !bridgeSource.content.includes('global?.core?.invoke'),
  'desktop-bridge.ts must not use global?.core?.invoke',
);

// Plugin asset serving lives in the server/collector: neither may carry a
// Tauri or IPC transport reference that could be injected into plugin chunks.
assert.ok(
  fs.existsSync(path.join(REPO_ROOT, 'packages', 'server', 'src', 'services', 'pluginLoaderCore.ts')),
  'packages/server/src/services/pluginLoaderCore.ts must exist and be scanned',
);
for (const [label, dir] of [
  ['packages/server/src', path.join(REPO_ROOT, 'packages', 'server', 'src')],
  ['packages/collector/src', path.join(REPO_ROOT, 'packages', 'collector', 'src')],
]) {
  for (const file of walkSourceFiles(dir)) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = toPosixRelative(REPO_ROOT, file);
    for (const needle of ['__TAURI_INTERNALS__', '__TAURI__', 'ipc.localhost']) {
      assert.ok(
        !content.includes(needle),
        `${rel} (${label}) must not reference ${needle}: plugin asset serving cannot inject a Tauri IPC reference`,
      );
    }
  }
}

// The desktop IPC transport grant is a document-level CSP decision: it may
// appear only in csp.ts (builder) and server.ts (SIM_DESKTOP=1 gate).
const allowedIpcTransport = new Set(['lib/csp.ts', 'server.ts']);
const ipcTransportRefs = frontendSources.filter((source) =>
  /ipc\.localhost|ipc:/.test(source.content),
);
for (const source of ipcTransportRefs) {
  assert.ok(
    allowedIpcTransport.has(source.rel),
    `ipc transport may only appear in lib/csp.ts or server.ts, found in ${source.rel}`,
  );
}

assert.strictEqual(
  tauriConfigValue(tauriConf),
  false,
  'tauri.conf.json must set app.withGlobalTauri = false',
);
assert.deepStrictEqual(
  [...capability.permissions].sort(),
  EXPECTED_CAPABILITY_PERMISSIONS,
  'the capability must grant exactly the five allow-* permissions',
);
console.log(
  'PASS (k) static gate: only desktop-bridge.ts reads __TAURI_INTERNALS__, no __TAURI__ global in frontend sources, no server/collector Tauri or IPC reference, ipc transport only in csp.ts/server.ts, capability stays five permissions and withGlobalTauri is false',
);

console.log('\ntauri-desktop-session self-test: OK');
