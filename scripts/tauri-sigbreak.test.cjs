#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Pin the Windows SIGBREAK shutdown wiring (D-07, T-284-14; Phase 284-04-03).
 *
 * SIGBREAK is the Windows console Ctrl-Break signal and cannot be delivered on
 * a Linux host, so this gate reads the Node entry points and fails if a
 * listener is removed, wired to a different teardown, or duplicated. The
 * existing SIGTERM/SIGINT registrations and the idempotency guards in the one
 * shared shutdown function must stay intact.
 *
 * Scope note (WR-01): the packaged Tauri GUI shell normally has no console, so
 * `CTRL_BREAK_EVENT` is a best-effort rung only; the shell skips its grace
 * wait when the break cannot be delivered and tears each sidecar down in
 * `SHUTDOWN_ORDER` (sidecars.rs). These Node listeners are therefore the
 * signal contract when a console is attached (e.g. a terminal launch), not the
 * guaranteed packaged-app path.
 *
 * The runner (scripts/run-script-selftests.cjs) auto-discovers scripts/*.test.cjs.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

function read(...segments) {
  return fs.readFileSync(path.join(REPO_ROOT, ...segments), 'utf8');
}

function count(haystack, needle) {
  return haystack.split(needle).length - 1;
}

/* ── (a) the server registers SIGBREAK on the one gracefulShutdown path ─── */

const serverEntry = read('packages', 'server', 'src', 'index.ts');
assert.strictEqual(
  count(serverEntry, 'process.on("SIGTERM"'),
  1,
  'server must keep exactly one SIGTERM listener',
);
assert.strictEqual(
  count(serverEntry, 'process.on("SIGINT"'),
  1,
  'server must keep exactly one SIGINT listener',
);
assert.strictEqual(
  count(serverEntry, 'process.on("SIGBREAK"'),
  1,
  'server must register exactly one SIGBREAK listener',
);
assert.match(
  serverEntry,
  /process\.on\("SIGTERM",\s*\(\)\s*=>\s*\{\s*void\s+gracefulShutdown\("SIGTERM"\);\s*\}\);/,
  'server SIGTERM must stay on gracefulShutdown',
);
assert.match(
  serverEntry,
  /process\.on\("SIGINT",\s*\(\)\s*=>\s*\{\s*void\s+gracefulShutdown\("SIGINT"\);\s*\}\);/,
  'server SIGINT must stay on gracefulShutdown',
);
assert.match(
  serverEntry,
  /process\.on\("SIGBREAK",\s*\(\)\s*=>\s*\{\s*void\s+gracefulShutdown\("SIGBREAK"\);\s*\}\);/,
  'server SIGBREAK must delegate to the existing gracefulShutdown("SIGBREAK") path',
);
assert.ok(
  !/process\.on\("SIGBREAK"[\s\S]{0,200}?process\.exit/.test(serverEntry),
  'server SIGBREAK must not introduce a second direct-exit teardown path',
);
console.log('PASS (a) server SIGBREAK delegates to the single gracefulShutdown path');

/* ── (b) shutdownSequence keeps its single definition and idempotency guard ─ */

const shutdownSequence = read(
  'packages',
  'server',
  'src',
  'services',
  'shutdownSequence.ts',
);
assert.strictEqual(
  count(shutdownSequence, 'export const gracefulShutdown'),
  1,
  'shutdownSequence must define gracefulShutdown exactly once',
);
assert.match(
  shutdownSequence,
  /let shutdownInFlight = false;[\s\S]{0,400}?export const gracefulShutdown[\s\S]{0,200}?if \(shutdownInFlight\)/,
  'gracefulShutdown must keep the shutdownInFlight idempotency guard',
);
console.log('PASS (b) gracefulShutdown keeps one definition and the shutdownInFlight guard');

/* ── (c) the collector registers SIGBREAK on the one shutdownCollector path ─ */

const collectorEntry = read('packages', 'collector', 'src', 'index.ts');
assert.strictEqual(
  count(collectorEntry, 'process.on("SIGTERM"'),
  1,
  'collector must keep exactly one SIGTERM listener',
);
assert.strictEqual(
  count(collectorEntry, 'process.on("SIGINT"'),
  1,
  'collector must keep exactly one SIGINT listener',
);
assert.strictEqual(
  count(collectorEntry, 'process.on("SIGBREAK"'),
  1,
  'collector must register exactly one SIGBREAK listener',
);
assert.match(
  collectorEntry,
  /process\.on\("SIGTERM",\s*\(\)\s*=>\s*shutdownCollector\("SIGTERM"\)\);/,
  'collector SIGTERM must stay on shutdownCollector',
);
assert.match(
  collectorEntry,
  /process\.on\("SIGINT",\s*\(\)\s*=>\s*shutdownCollector\("SIGINT"\)\);/,
  'collector SIGINT must stay on shutdownCollector',
);
assert.match(
  collectorEntry,
  /process\.on\("SIGBREAK",\s*\(\)\s*=>\s*shutdownCollector\("SIGBREAK"\)\);/,
  'collector SIGBREAK must delegate to the existing shutdownCollector("SIGBREAK") path',
);
assert.ok(
  !/process\.on\("SIGBREAK"[\s\S]{0,200}?process\.exit/.test(collectorEntry),
  'collector SIGBREAK must not introduce a second direct-exit teardown path',
);
assert.strictEqual(
  count(collectorEntry, 'function shutdownCollector'),
  1,
  'shutdownCollector must be defined exactly once',
);
assert.match(
  collectorEntry,
  /let shuttingDown = false;[\s\S]{0,400}?function shutdownCollector[\s\S]{0,120}?if \(shuttingDown\) return;/,
  'shutdownCollector must keep the shuttingDown idempotency guard',
);
console.log('PASS (c) collector SIGBREAK delegates to the single shutdownCollector path');

/* ── (d) no third SIGBREAK listener exists anywhere in the Node sidecars ── */

const hits = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      walk(full);
    } else if (/\.(ts|js|mjs|cjs)$/.test(entry.name)) {
      const rel = path.relative(REPO_ROOT, full).split(path.sep).join('/');
      const text = fs.readFileSync(full, 'utf8');
      if (text.includes('process.on("SIGBREAK"') || text.includes("process.on('SIGBREAK'")) {
        hits.push(rel);
      }
    }
  }
}
walk(path.join(REPO_ROOT, 'packages', 'server', 'src'));
walk(path.join(REPO_ROOT, 'packages', 'collector', 'src'));
assert.deepStrictEqual(
  hits.sort(),
  ['packages/collector/src/index.ts', 'packages/server/src/index.ts'],
  'SIGBREAK must be registered only in the two sidecar entry points',
);
console.log('PASS (d) SIGBREAK is registered only by the two sidecar entry points');

console.log('\ntauri-sigbreak self-test: OK');
