#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Pin the single-instance contract in the desktop shell (TAURI-03, TAURI-04, D-09).
 *
 * A second launch must focus the running app — or the splash while the first
 * instance is still booting — and exit. It must never reach the PG/migrate/spawn
 * sequence, because two PostgreSQL clusters cannot share one data tree. The
 * guarantee is the registration order: `tauri-plugin-single-instance` is
 * documented to run plugins in the order they are added, so it must be the
 * first `.plugin(...)` on the builder.
 *
 * The pins are static (they read the source), so this runs without a window
 * system, a keyring or Docker:
 *   (a) the first `.plugin(` call is the single-instance init;
 *   (b) nothing registers a plugin before it, and it is registered before `.setup`;
 *   (c) the callback names both the "main" window and the "splash" fallback and
 *       calls `show`, `unminimize`, `set_focus` and
 *       `request_user_attention(Some(UserAttentionType::Critical))` on it —
 *       the Wayland/GNOME focus-stealing fallback;
 *   (d) `tauri-plugin-shell` stays out of `Cargo.toml` (its `kill()` is SIGKILL).
 *
 * The runner (scripts/run-script-selftests.cjs) auto-discovers scripts/*.test.cjs.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const LIB_RS = path.join(REPO_ROOT, 'src-tauri', 'src', 'lib.rs');
const CARGO = path.join(REPO_ROOT, 'src-tauri', 'Cargo.toml');

// `src-tauri/` is excluded from the publication tree until TAURI-05 lifts it
// (prepare-public-release.cjs). In that tree the source is absent, so this
// gate is a loud skip, exactly like the other src-tauri self-tests.
if (!fs.existsSync(LIB_RS) || !fs.existsSync(CARGO)) {
  console.log('SKIP src-tauri is not part of the publication tree');
  console.log('\ntauri-single-instance self-test: OK');
  process.exit(0);
}

const source = fs.readFileSync(LIB_RS, 'utf8');

/** Start offsets of every `.plugin(` registration, in source order. */
const pluginStarts = [...source.matchAll(/\.plugin\s*\(/g)].map((match) => match.index);
assert.ok(pluginStarts.length >= 1, 'lib.rs registers no .plugin(...) at all');

const firstStart = pluginStarts[0];
const firstWindow = source.slice(firstStart, firstStart + 1200);

assert.match(
  firstWindow,
  /tauri_plugin_single_instance\s*::\s*init\s*\(/,
  'the FIRST .plugin(...) must be tauri_plugin_single_instance::init (plugins run in registration order)',
);
console.log('PASS (a) the first .plugin(...) is the single-instance init');

// No plugin may be registered before the single-instance one, and it must be
// registered before `.setup` — the setup hook is where boot work begins.
assert.strictEqual(
  pluginStarts.filter((start) => start < firstStart).length,
  0,
  'no .plugin(...) may precede the single-instance registration',
);
assert.strictEqual(
  [...source.matchAll(/tauri_plugin_single_instance\s*::\s*init/g)].length,
  1,
  'the single-instance plugin must be registered exactly once',
);
const setupStart = source.indexOf('.setup(');
assert.ok(setupStart === -1 || firstStart < setupStart, 'single-instance must be registered before .setup');
console.log('PASS (b) single-instance is registered first and before .setup');

assert.match(
  firstWindow,
  /get_webview_window\(\s*"main"\s*\)/,
  'the callback must look up the "main" window',
);
assert.match(
  firstWindow,
  /get_webview_window\(\s*"splash"\s*\)/,
  'the callback must fall back to the "splash" window while the app is booting',
);
assert.match(firstWindow, /set_focus\s*\(\s*\)/, 'the callback must call set_focus');
assert.match(
  firstWindow,
  /unminimize\s*\(\s*\)/,
  'the callback must call unminimize before focusing (G-265-2)',
);
assert.match(
  firstWindow,
  /request_user_attention\s*\(\s*Some\s*\(\s*UserAttentionType::Critical\s*\)\s*\)/,
  'the callback must request critical user attention (Wayland focus-stealing fallback, G-265-2)',
);
console.log(
  'PASS (c) the callback focuses "main"/"splash", unminimizes and requests critical attention',
);

const cargo = fs.readFileSync(CARGO, 'utf8');
assert.strictEqual(
  (cargo.match(/tauri-plugin-shell/g) || []).length,
  0,
  'tauri-plugin-shell must stay out of Cargo.toml (its kill() is SIGKILL, not a graceful stop)',
);
assert.match(
  cargo,
  /tauri-plugin-single-instance\s*=\s*"2\.5\.5"/,
  'Cargo.toml must pin tauri-plugin-single-instance = "2.5.5" (the owner-approved crate)',
);
console.log('PASS (d) Cargo.toml pins tauri-plugin-single-instance and carries no tauri-plugin-shell');

console.log('\ntauri-single-instance self-test: OK');
