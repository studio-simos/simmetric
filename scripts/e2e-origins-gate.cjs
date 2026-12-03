#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/e2e-origins-gate.cjs
 *
 * INVARIANT (Phase 243, CONTEXT D-07 + UI-SPEC C-4): the E2E harness talks to
 * exactly three loopback origins — frontend `:5173`, API `:3000`, widget
 * `:3211` — declared ONCE in `e2e/lib/endpoints.ts`. A spec that hard-codes one
 * of those ports has silently forked the topology; and a spec that seeds the
 * legacy `language` storage key instead of `simmetric-language` has silently forked
 * the i18n contract.
 *
 * This gate makes both drifts visible instead of remembered:
 *
 *   1. executable loopback literals for the three E2E ports under the `e2e/`
 *      tree and `playwright.config.ts` (comments stripped first — the doctrine text
 *      that documents the ports must not be flagged);
 *   2. executable `localStorage.setItem("language", …)` calls — the legacy key;
 *      `simmetric-language` is the shipped key and must pass;
 *   3. every spec plus `e2e/fixtures.ts`, `e2e/globalSetup.ts` and
 *      `playwright.config.ts` imports the shared origins module.
 *
 * Zero dependencies. Runs in CI without install.
 *
 * Usage: node scripts/e2e-origins-gate.cjs
 * Exit 0 = every invariant holds · Exit 1 = drift.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const E2E_DIR = path.join(REPO_ROOT, 'e2e');
const ENDPOINTS_FILE = path.join(E2E_DIR, 'lib', 'endpoints.ts');
const CONFIG_FILE = path.join(REPO_ROOT, 'playwright.config.ts');

/** The three E2E ports — `e2e/lib/endpoints.ts` is the one declaration site. */
const E2E_PORTS = ['5173', '3000', '3211'];
const ORIGIN_RE = new RegExp(`(?:localhost|127\\.0\\.0\\.1):(?:${E2E_PORTS.join('|')})\\b`, 'g');
const BARE_PORT_RE = new RegExp(`(["'\`])(?:${E2E_PORTS.join('|')})\\1`, 'g');

/**
 * The legacy storage key, alone or quoted. `simmetric-language` never matches: the
 * quoted arm requires the quote immediately followed by `language`, and the
 * bare arm requires the identifier to start the argument.
 */
const LEGACY_LANGUAGE_RE = /\bsetItem\s*\(\s*(?:(["'])language\1|language\s*(?:,|\)))/g;

/** Shared-origins import — extensionless (`./lib/endpoints`) or explicit `.ts`. */
const SHARED_IMPORT_RE =
  /(?:from\s*|require\s*\(\s*)["'](?:\.\/lib\/endpoints(?:\.ts)?|\.\/e2e\/lib\/endpoints(?:\.ts)?)["']/;

/**
 * Replace comments with whitespace while preserving newlines and positions, so
 * a documented URL in prose is not mistaken for executable code. Strings are
 * honoured: the `//` in `"http://localhost:5173"` starts no comment.
 */
function stripComments(source) {
  let out = '';
  let i = 0;
  let state = 'code';

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];

    if (state === 'code') {
      if (char === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (char === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (char === '"') {
        state = 'double';
        out += char;
        i += 1;
        continue;
      }
      if (char === "'") {
        state = 'single';
        out += char;
        i += 1;
        continue;
      }
      if (char === '`') {
        state = 'template';
        out += char;
        i += 1;
        continue;
      }
      out += char;
      i += 1;
      continue;
    }

    if (state === 'line') {
      if (char === '\n') {
        state = 'code';
        out += char;
        i += 1;
        continue;
      }
      out += ' ';
      i += 1;
      continue;
    }

    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += char === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }

    // String states: honour escapes, close on the matching quote.
    if (char === '\\') {
      out += char + (next === undefined ? '' : next);
      i += 2;
      continue;
    }
    if (
      (state === 'double' && char === '"') ||
      (state === 'single' && char === "'") ||
      (state === 'template' && char === '`')
    ) {
      state = 'code';
      out += char;
      i += 1;
      continue;
    }
    out += char;
    i += 1;
  }

  return out;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/** Every executable E2E-port literal in already comment-stripped text. */
function findOrigins(stripped) {
  const findings = [];
  for (const pattern of [ORIGIN_RE, BARE_PORT_RE]) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(stripped)) !== null) {
      findings.push({ line: lineOf(stripped, match.index), literal: match[0] });
    }
  }
  return findings.sort((a, b) => a.line - b.line);
}

/** Every executable legacy `language` storage seed in comment-stripped text. */
function findLegacyLanguage(stripped) {
  const findings = [];
  let match;
  LEGACY_LANGUAGE_RE.lastIndex = 0;
  while ((match = LEGACY_LANGUAGE_RE.exec(stripped)) !== null) {
    findings.push({ line: lineOf(stripped, match.index), literal: match[0] });
  }
  return findings;
}

/** Recursively list `.ts` files under `dir` (sorted, no node_modules). */
function listTsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listTsFiles(full));
    else if (entry.name.endsWith('.ts')) files.push(full);
  }
  return files;
}

function relativize(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

/**
 * Run every invariant over `root`'s E2E tree. Returns findings; `pairs` are
 * plain data so the self-test can point the same code at `os.tmpdir()`.
 */
function checkTree(root = REPO_ROOT) {
  const e2eDir = path.join(root, 'e2e');
  const configFile = path.join(root, 'playwright.config.ts');
  const endpointsFile = path.join(e2eDir, 'lib', 'endpoints.ts');

  const e2eFiles = listTsFiles(e2eDir);
  const scanFiles = e2eFiles.concat(fs.existsSync(configFile) ? [configFile] : []);

  const origins = [];
  const legacy = [];
  for (const file of scanFiles) {
    if (path.resolve(file) === path.resolve(endpointsFile)) continue;
    const stripped = stripComments(fs.readFileSync(file, 'utf8'));
    for (const finding of findOrigins(stripped)) {
      origins.push({ file: relativize(root, file), ...finding });
    }
    for (const finding of findLegacyLanguage(stripped)) {
      legacy.push({ file: relativize(root, file), ...finding });
    }
  }

  const required = [];
  for (const file of e2eFiles) {
    if (/\.spec\.ts$/.test(file)) required.push(file);
  }
  for (const name of ['fixtures.ts', 'globalSetup.ts']) {
    const file = path.join(e2eDir, name);
    if (fs.existsSync(file)) required.push(file);
  }
  if (fs.existsSync(configFile)) required.push(configFile);

  const imports = [];
  for (const file of required) {
    const stripped = stripComments(fs.readFileSync(file, 'utf8'));
    if (!SHARED_IMPORT_RE.test(stripped)) {
      imports.push({ file: relativize(root, file) });
    }
  }

  return { origins, legacy, imports, scanned: scanFiles.length };
}

function main() {
  const { origins, legacy, imports, scanned } = checkTree(REPO_ROOT);
  const failures = [];

  for (const finding of origins) {
    failures.push(
      `${finding.file}:${finding.line}: executable loopback origin literal ${finding.literal} — ` +
        'import FRONTEND_ORIGIN / SERVER_ORIGIN / WIDGET_ORIGIN from e2e/lib/endpoints.ts'
    );
  }
  for (const finding of legacy) {
    failures.push(
      `${finding.file}:${finding.line}: executable legacy language seed ${finding.literal} — ` +
        'the shipped storage key is "simmetric-language"'
    );
  }
  for (const finding of imports) {
    failures.push(
      `${finding.file}: does not import the shared origins module — add ` +
        '`import { … } from "./lib/endpoints"` (playwright.config.ts: "./e2e/lib/endpoints.ts")'
    );
  }

  if (failures.length) {
    console.error(`✗ e2e origins gate — ${failures.length} violation(s):`);
    for (const failure of failures) console.error(`  ${failure}`);
    console.error('\nFix the literal/import; e2e/lib/endpoints.ts is the one declaration site.');
    return 1;
  }

  console.log(`✓ ${scanned} E2E source file(s) carry no executable loopback literal`);
  console.log(`✓ no executable legacy "language" seed (simmetric-language is the shipped key)`);
  console.log(`✓ every spec + harness file + playwright.config.ts imports e2e/lib/endpoints`);
  console.log('e2e origins gate: OK');
  return 0;
}

if (require.main === module) process.exit(main());

// `main` is the CLI entry (`require.main === module`), not an exported seam;
// the four helpers are what e2e-origins-gate.test.cjs imports.
module.exports = { stripComments, findOrigins, findLegacyLanguage, checkTree };
