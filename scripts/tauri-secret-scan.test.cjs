#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Static secret-hygiene pins for the desktop shell (TAURI-03, T-265-13, Pitfall 13).
 *
 * A secret in a command line is visible to every local user via `ps` and
 * `/proc/<pid>/cmdline`, so the shell must pass secrets only through the
 * environment. The keyring must also fail closed on Linux rather than degrade
 * to a plaintext file (research A7). These are static checks over the Rust
 * source, so this runs without Docker or a live app:
 *
 *   (a) no `.arg(`/`.args(` line carries a secret identifier;
 *   (b) `SecretBundle` does not derive `Debug` and a manual redacted impl exists;
 *   (c) `secrets.rs` has no `File::create`/`fs::write` plaintext fallback.
 *
 * The runner (scripts/run-script-selftests.cjs) auto-discovers scripts/*.test.cjs.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(REPO_ROOT, 'src-tauri', 'src');
const SECRETS_RS = path.join(SRC_DIR, 'secrets.rs');

// `src-tauri/` is excluded from the publication tree until TAURI-05 lifts it.
// There the Rust source is absent; skip loudly instead of crashing.
if (!fs.existsSync(SRC_DIR) || !fs.existsSync(SECRETS_RS)) {
  console.log('SKIP src-tauri is not part of the publication tree');
  console.log('\ntauri-secret-scan self-test: OK');
  process.exit(0);
}

const SECRET_NAMES = [
  'JWT_SECRET',
  'COLLECTOR_SECRET',
  'ENCRYPTION_KEY',
  'API_KEY_HMAC_SECRET',
  'PGPASSWORD',
];
const SECRET_WORDS = [/\bsecret\b/i, /\bpassword\b/i];

const rustFiles = fs
  .readdirSync(SRC_DIR)
  .filter((name) => name.endsWith('.rs'))
  .map((name) => path.join(SRC_DIR, name));

/* ── (a) no secret reaches a child argv line ──────────────────────────── */

const argvLeaks = [];
for (const file of rustFiles) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (!/\.arg(s)?\s*\(/.test(line)) return;
    const named = SECRET_NAMES.find((name) => line.includes(name));
    const word = SECRET_WORDS.find((pattern) => pattern.test(line));
    if (named || word) {
      argvLeaks.push(`${path.relative(REPO_ROOT, file)}:${index + 1}: ${line.trim()}`);
    }
  });
}
assert.deepStrictEqual(argvLeaks, [], `secret identifier on a child argv line:\n${argvLeaks.join('\n')}`);
console.log('PASS (a) no secret identifier reaches a child argv line');

/* ── (b) SecretBundle Debug is manual and redacted ────────────────────── */

const secrets = fs.readFileSync(SECRETS_RS, 'utf8');

assert.ok(
  !/#\[derive\([^\]]*Debug[^\]]*\)\][\s\S]{0,200}?pub struct SecretBundle/.test(secrets),
  'SecretBundle must not derive Debug: the generated impl prints every field',
);
const debugImpl = secrets.indexOf('impl std::fmt::Debug for SecretBundle');
assert.ok(debugImpl >= 0, 'SecretBundle must have a manual redacted Debug impl');
assert.ok(
  /presence\s*\(/.test(secrets.slice(debugImpl, debugImpl + 800)),
  'the manual Debug impl must print presence (via `presence(`), never the values',
);
console.log('PASS (b) SecretBundle Debug is a manual redacted impl (no derived Debug)');

/* ── (c) no plaintext-write fallback in the keyring module ────────────── */

for (const forbidden of ['File::create', 'fs::write']) {
  assert.ok(
    !secrets.includes(forbidden),
    `secrets.rs must not contain ${forbidden}: the keyring must fail closed, never write a secret in clear text`,
  );
}
console.log('PASS (c) secrets.rs has no File::create/fs::write plaintext fallback');

console.log('\ntauri-secret-scan self-test: OK');
