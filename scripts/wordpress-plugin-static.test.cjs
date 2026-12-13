#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/wordpress-plugin-static.test.cjs — static contract for wordpress-plugin/.
 *
 * This file is a REPO script (AGPL-3.0-or-later); the plugin it inspects is
 * GPL-2.0-or-later and deliberately carries no AGPL identifier. The test is a
 * plain Node script (no framework): `node --test` runs it as one test file and
 * `node <file>` exits non-zero on the first failed assertion.
 *
 * Contract pinned here (Phase 261, WP-01..WP-04):
 *   - plugin header values, GPL-2.0-or-later, no AGPL residue;
 *   - no `@simmetric-chat/` import, no personal token outside the copyright line;
 *   - the `defined( 'ABSPATH' ) || exit` guard in every `.php`;
 *   - no outbound call primitive (`wp_remote_*`, `curl_*`, …) and no update checker;
 *   - the canonical markup and the loader enqueue (`defer`, `data-target`).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PERSONAL_PATTERNS, isAttributionLine } = require('./prepare-public-release.cjs');

const PLUGIN_DIR = path.join(__dirname, '..', 'wordpress-plugin');

// ── helpers ─────────────────────────────────────────────────────────────────

/** Escape a literal for a RegExp. */
function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Remove whole comments before scanning for code patterns, so prose can never
 * satisfy or trip an assertion. URLs are untouched: only block comments and
 * lines that START with `*`, `//` or `#` are removed.
 */
function stripComments(text) {
  const withoutBlocks = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return withoutBlocks
    .split('\n')
    .filter((line) => !/^\s*(\*|\/\/|#)/.test(line))
    .join('\n');
}

/** Every file under `dir`, as POSIX relative paths, sorted. */
function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        out.push(path.relative(dir, abs).split(path.sep).join('/'));
      }
    }
  };
  walk(dir);
  return out.sort();
}

/** The plugin tree as `{ rel, raw, code }` entries (code = comments stripped). */
function loadPluginTree(dir = PLUGIN_DIR) {
  return listFiles(dir).map((rel) => {
    const raw = fs.readFileSync(path.join(dir, rel), 'utf8');
    return { rel, raw, code: stripComments(raw) };
  });
}

function lineHits(file, text, family, patterns) {
  const hits = [];
  text.split('\n').forEach((line, idx) => {
    for (const { pattern, re } of patterns) {
      if (re.test(line)) {
        hits.push({ family, file, line: idx + 1, pattern, text: line.trim().slice(0, 200) });
        break;
      }
    }
  });
  return hits;
}

// ── detectors ───────────────────────────────────────────────────────────────

const AGPL_PATTERNS = [
  { pattern: 'AGPL-3.0-or-later', re: /AGPL-3\.0-or-later/i },
  { pattern: 'GNU Affero', re: /GNU Affero/i },
];

const SHARED_IMPORT_PATTERNS = [{ pattern: '@simmetric-chat/', re: /@simmetric-chat\// }];

const OUTBOUND_PATTERNS = [
  { pattern: 'wp_remote_', re: /\bwp_remote_\w*\s*\(/ },
  { pattern: 'wp_safe_remote_', re: /\bwp_safe_remote_\w*\s*\(/ },
  { pattern: 'curl_', re: /\bcurl_\w+\s*\(/ },
  { pattern: 'fsockopen', re: /\bfsockopen\s*\(/ },
  { pattern: 'file_get_contents(URL)', re: /file_get_contents\s*\(\s*['"][^'"]*https?:\/\//i },
  { pattern: 'wp_http', re: /\bwp_http\b/i },
];

const TELEMETRY_PATTERNS = [
  { pattern: 'sendBeacon', re: /sendBeacon\s*\(/ },
  { pattern: '<img src="http…"', re: /<img\b[^>]*\bsrc\s*=\s*['"]https?:\/\//i },
];

const ABSPATH_GUARD = /defined\s*\(\s*'ABSPATH'\s*\)\s*\|\|\s*exit/;
const UPDATE_URI = /^\s*\*\s*Update URI\s*:/im;

const MARKUP_MARKERS = [
  { pattern: 'CONTAINER_ID', re: /CONTAINER_ID/ },
  { pattern: 'data-widget-id', re: /data-widget-id/ },
  { pattern: 'data-target', re: /data-target/ },
  { pattern: 'wp_enqueue_script', re: /wp_enqueue_script\s*\(/ },
];

function findAgpl(entry) {
  return lineHits(entry.rel, entry.code, 'agpl', AGPL_PATTERNS);
}

function findSharedImport(entry) {
  return lineHits(entry.rel, entry.code, 'sharedImport', SHARED_IMPORT_PATTERNS);
}

function findPersonal(entry) {
  const hits = [];
  entry.code.split('\n').forEach((line, idx) => {
    if (isAttributionLine(line)) return;
    for (const token of PERSONAL_PATTERNS) {
      if (line.includes(token)) {
        hits.push({ family: 'personal', file: entry.rel, line: idx + 1, pattern: token, text: line.trim().slice(0, 200) });
        break;
      }
    }
  });
  return hits;
}

function findOutbound(entry) {
  const hits = lineHits(entry.rel, entry.code, 'outbound', OUTBOUND_PATTERNS);
  if (UPDATE_URI.test(entry.raw)) {
    hits.push({ family: 'outbound', file: entry.rel, line: 0, pattern: 'Update URI', text: entry.rel });
  }
  return hits;
}

function findTelemetry(entry) {
  return lineHits(entry.rel, entry.code, 'telemetry', TELEMETRY_PATTERNS);
}

/**
 * Scan a plugin tree and return `{ violations, files }`.
 *
 * Every family runs on `stripComments(raw)` (comments can neither satisfy nor
 * trip a check); only the copyright exemption is line-wise on the stripped
 * text. `options.markup` (default true) enables the tree-level assertion that
 * the canonical markup and the loader enqueue exist somewhere in the tree —
 * switched off when scanning a fixture directory that carries no renderer.
 */
function scanPlugin(dir, options = {}) {
  const { markup = true } = options;
  const files = listFiles(dir);
  const entries = files.map((rel) => {
    const raw = fs.readFileSync(path.join(dir, rel), 'utf8');
    return { rel, raw, code: stripComments(raw) };
  });

  const violations = [];
  const codeParts = [];
  for (const entry of entries) {
    violations.push(...findAgpl(entry));
    violations.push(...findSharedImport(entry));
    violations.push(...findPersonal(entry));
    violations.push(...findOutbound(entry));
    violations.push(...findTelemetry(entry));
    if (entry.rel.endsWith('.php') && !ABSPATH_GUARD.test(entry.code)) {
      violations.push({
        family: 'abspath',
        file: entry.rel,
        line: 0,
        pattern: "defined( 'ABSPATH' ) || exit",
        text: entry.rel,
      });
    }
    codeParts.push(entry.code);
  }

  if (markup) {
    const joined = codeParts.join('\n');
    for (const marker of MARKUP_MARKERS) {
      if (!marker.re.test(joined)) {
        violations.push({
          family: 'markup',
          file: '(tree)',
          line: 0,
          pattern: marker.pattern,
          text: `missing ${marker.pattern} in the plugin tree`,
        });
      }
    }
  }

  return { violations, files };
}

// ── real tree ───────────────────────────────────────────────────────────────

const tree = loadPluginTree();
const byRel = new Map(tree.map((entry) => [entry.rel, entry]));

function entryFor(rel) {
  const entry = byRel.get(rel);
  assert.ok(entry, `expected plugin file ${rel} to exist`);
  return entry;
}

const mainEntry = entryFor('simmetric-chat.php');
const settingsEntry = entryFor('includes/class-settings.php');
const rendererEntry = entryFor('includes/class-renderer.php');
const shortcodeEntry = entryFor('includes/class-shortcode.php');

// Plugin header — whitespace-tolerant, exact values.
const HEADER_EXPECTATIONS = [
  ['Plugin Name', 'Simmetric Chat'],
  ['Version', '1.0.0'],
  ['Requires at least', '6.4'],
  ['Requires PHP', '8.1'],
  ['Author', 'Simmetric Chat'],
  ['License', 'GPL-2.0-or-later'],
  ['Text Domain', 'simmetric-chat'],
];
for (const [key, value] of HEADER_EXPECTATIONS) {
  const re = new RegExp(`^\\s*\\*\\s*${escapeRe(key)}:\\s+${escapeRe(value)}\\s*$`, 'm');
  assert.match(mainEntry.raw, re, `plugin header must declare "${key}: ${value}"`);
}

// Licence identity: GPL in the plugin, never AGPL.
const agplHits = tree.flatMap(findAgpl);
assert.deepStrictEqual(agplHits, [], `no AGPL identifier may appear in the plugin: ${JSON.stringify(agplHits)}`);
assert.match(mainEntry.raw, /Copyright \(C\) 2026 Simone Foschi \(Simmetric Chat\)/, 'copyright line is the project attribution');

// No cross-package import.
assert.deepStrictEqual(tree.flatMap(findSharedImport), [], 'no @simmetric-chat/ import in the plugin');

// ABSPATH guard in every PHP file.
const phpFiles = tree.filter((entry) => entry.rel.endsWith('.php'));
assert.ok(phpFiles.length >= 4, `expected at least four PHP files, found ${phpFiles.length}`);
for (const entry of phpFiles) {
  assert.match(entry.code, ABSPATH_GUARD, `${entry.rel} must carry the defined( 'ABSPATH' ) || exit guard`);
}

// No outbound call primitive, no update checker.
assert.deepStrictEqual(tree.flatMap(findOutbound), [], 'no outbound call primitive in the plugin');
assert.doesNotMatch(mainEntry.raw, UPDATE_URI, 'no Update URI header');

// No personal-data token outside the exempted copyright line.
assert.deepStrictEqual(tree.flatMap(findPersonal), [], 'no personal token outside the copyright line');

// Renderer contract: one handle, one container, canonical enqueue.
const rendererCode = rendererEntry.code;
assert.match(rendererCode, /private const HANDLE\s*=\s*'simmetric-chat-loader'/, 'renderer declares the loader handle');
assert.match(rendererCode, /private const CONTAINER_ID\s*=\s*'sc-widget'/, 'renderer declares the container id');
// [HEAD=0 EXPECT>=1] the canonical div literal is introduced by this plan.
assert.ok((rendererCode.match(/data-widget-id/g) || []).length >= 1, 'renderer emits data-widget-id');
assert.match(rendererCode, /wp_enqueue_script\s*\(/, 'renderer enqueues the loader');
assert.match(rendererCode, /'strategy'\s*=>\s*'defer'/, 'loader is enqueued with strategy=defer');
assert.match(rendererCode, /'in_footer'\s*=>\s*true/, 'loader is enqueued in the footer');
assert.match(rendererCode, /rawurlencode\s*\(/, 'widget id is URL-encoded');
assert.match(rendererCode, /esc_url\s*\(/, 'the loader URL is escaped');
assert.match(rendererCode, /esc_attr\s*\(/, 'markup attributes are escaped');
assert.match(rendererCode, /function filter_script_tag/, 'renderer owns the script_loader_tag filter');
assert.match(rendererCode, /data-target/, 'the script tag carries data-target');

// Settings contract: two options, both sanitized; the page is a core form.
const settingsCode = settingsEntry.code;
assert.strictEqual((settingsCode.match(/register_setting\s*\(/g) || []).length, 2, 'exactly two registered settings');
assert.strictEqual((settingsCode.match(/sanitize_callback/g) || []).length, 2, 'both settings carry a sanitize_callback');
assert.match(settingsCode, /add_options_page\s*\(/, 'the page lives under Settings');
assert.match(settingsCode, /settings_fields\s*\(/, 'the form emits settings_fields');
assert.match(settingsCode, /settings_errors\s*\(/, 'the page renders settings_errors');
assert.match(settingsCode, /submit_button\s*\(/, 'the form has submit_button');
assert.match(settingsCode, /add_settings_error\s*\(/, 'invalid input registers a settings error');
assert.match(settingsCode, /manage_options/, 'the page requires manage_options');

// Shortcode contract: the tag maps to the shared renderer.
assert.match(
  shortcodeEntry.code,
  /add_shortcode\(\s*'simmetric_chat',\s*array\(\s*Renderer::class,\s*'render'\s*\)\s*\)/,
  'shortcode registers simmetric_chat with Renderer::render'
);

// Bootstrap wiring: the filter and the init hook, no load-time render.
assert.match(mainEntry.code, /add_filter\(\s*'script_loader_tag',\s*array\(\s*Renderer::class,\s*'filter_script_tag'\s*\)/, 'bootstrap adds the script_loader_tag filter');
assert.match(mainEntry.code, /add_action\(\s*'init',\s*array\(\s*Shortcode::class,\s*'register'\s*\)/, 'bootstrap registers the shortcode on init');
for (const rel of ['includes/class-settings.php', 'includes/class-renderer.php', 'includes/class-shortcode.php']) {
  assert.match(mainEntry.code, new RegExp(`require_once __DIR__ \\. '/${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`), `bootstrap requires ${rel}`);
}

// ── the same tree through the reusable scanner ─────────────────────────────
const realScan = scanPlugin(PLUGIN_DIR);
assert.ok(realScan.files.length >= 4, `scanPlugin must see the PHP files (found ${realScan.files.length})`);
assert.deepStrictEqual(realScan.violations, [], `real plugin tree must be clean: ${JSON.stringify(realScan.violations)}`);

// ── negative fixtures: every family must be able to fail ───────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-static-'));
try {
  const GUARD = "<?php\ndefined( 'ABSPATH' ) || exit;\n";
  // Build the personal-data fixture at runtime: the file itself ships in the
  // public tree, so the literal must not appear outside the attribution line
  // (the publication personal-data gate scans every published file).
  const AUTHOR_FIXTURE = ['Simone', 'Foschi'].join(' ');
  const fixtures = new Map([
    ['outbound.php', GUARD + "wp_remote_get( 'https://example.com' );\n"],
    ['agpl.php', GUARD + "$license = 'AGPL-3.0-or-later';\n"],
    ['import.ts', "import { x } from '@simmetric-chat/shared';\nexport default x;\n"],
    ['personal.php', GUARD + `$author = '${AUTHOR_FIXTURE}';\n`],
    ['no-guard.php', "<?php\n$value = 1;\n"],
    ['beacon.js', "navigator.sendBeacon( '/collect' );\n"],
    ['copyright.php', GUARD + "Copyright (C) 2026 Simone Foschi (Simmetric Chat)\n"],
  ]);
  for (const [rel, body] of fixtures) {
    fs.writeFileSync(path.join(tmp, rel), body);
  }

  const fixtureScan = scanPlugin(tmp, { markup: false });
  assert.ok(fixtureScan.files.length >= fixtures.size, 'scanPlugin must list the fixtures');

  const expected = [
    ['outbound.php', 'outbound'],
    ['agpl.php', 'agpl'],
    ['import.ts', 'sharedImport'],
    ['personal.php', 'personal'],
    ['no-guard.php', 'abspath'],
    ['beacon.js', 'telemetry'],
  ];
  for (const [rel, family] of expected) {
    const hits = fixtureScan.violations.filter((v) => v.file === rel);
    assert.strictEqual(hits.length, 1, `${rel} must produce exactly one violation (got ${JSON.stringify(hits)})`);
    assert.strictEqual(hits[0].family, family, `${rel} must be reported in the ${family} family`);
  }
  // The copyright line is the only personal-data exemption: line-wise, not file-wise.
  assert.deepStrictEqual(
    fixtureScan.violations.filter((v) => v.file === 'copyright.php'),
    [],
    'the copyright attribution line alone must not be a personal-data violation'
  );
} finally {
  // No residue even when an assertion throws above.
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ── parity, one-embed guard and asset scope (Plan 02) ──────────────────────
//
// These families run on the comment-stripped `code` text. They pin the shared
// renderer (WP-03), the request-scoped one-embed guard and the asset scope
// (WP-04) structurally, so a second renderer or an extra front-end enqueue
// fails the test.

const PARITY_RENDER = /\bfunction\s+render\b/g;
const SHARED_RENDER_CALLABLE = /array\(\s*Renderer::class,\s*'render'\s*\)/;

/**
 * `parity`: exactly one `function render` in the tree, the shared callable in
 * both the block and the shortcode, and no second markup body in either.
 *
 * On a fixture tree that only carries a duplicated renderer, the block and
 * shortcode files are absent and skipped — the count violation still fires.
 */
function findParity(entries) {
  const violations = [];
  const phpEntries = entries.filter((entry) => entry.rel.endsWith('.php'));
  const renderCount = phpEntries.reduce(
    (total, entry) => total + (entry.code.match(PARITY_RENDER) || []).length,
    0
  );
  if (renderCount !== 1) {
    violations.push({
      family: 'parity',
      file: '(tree)',
      line: 0,
      pattern: 'function render',
      text: `expected exactly one function render, found ${renderCount}`,
    });
  }
  for (const rel of ['includes/class-block.php', 'includes/class-shortcode.php']) {
    const entry = entries.find((candidate) => candidate.rel === rel);
    if (!entry) continue; // fixture trees may carry only the duplicate renderer
    if (!SHARED_RENDER_CALLABLE.test(entry.code)) {
      violations.push({
        family: 'parity',
        file: rel,
        line: 0,
        pattern: "array( Renderer::class, 'render' )",
        text: 'the shared renderer callable must be referenced',
      });
    }
    if (/<div/i.test(entry.code)) {
      violations.push({
        family: 'parity',
        file: rel,
        line: 0,
        pattern: '<div',
        text: 'a second markup body must not live in the block or the shortcode',
      });
    }
  }
  return violations;
}

/** `oneEmbed`: the guard is a private static bool and is never persisted. */
function findOneEmbedGuard(entries) {
  const violations = [];
  const renderer = entries.find((entry) => entry.rel === 'includes/class-renderer.php');
  if (!renderer || !/private\s+static\s+bool\s+\$embedded/.test(renderer.code)) {
    violations.push({
      family: 'oneEmbed',
      file: 'includes/class-renderer.php',
      line: 0,
      pattern: 'private static bool $embedded',
      text: 'the request-scoped guard must be a private static bool',
    });
  }
  for (const entry of entries) {
    entry.code.split('\n').forEach((line, idx) => {
      if (/\bembedded\b/.test(line) && /\bget_option\b|\bupdate_option\b|\$GLOBALS/.test(line)) {
        violations.push({
          family: 'oneEmbed',
          file: entry.rel,
          line: idx + 1,
          pattern: 'persisted embedded',
          text: line.trim().slice(0, 200),
        });
      }
    });
  }
  return violations;
}

// Named-call-site inventory of `wp_enqueue_script(` across the plugin — NOT a
// bare global count. Each call site is named by the file that owns it and the
// handle it enqueues. Exactly two call sites are sanctioned:
//   - `includes/class-renderer.php` → `self::HANDLE` (front-end loader only on
//     pages that render the block or the shortcode);
//   - `includes/class-settings.php` → `simmetric-chat-admin` (admin helper only
//     on `settings_page_simmetric-chat` and `plugins.php`, via the
//     `admin_enqueue_scripts` guard).
// Any unlisted call site, or a third one, fails the test.
const FRONTEND_ENQUEUE_INVENTORY = [
  { file: 'includes/class-renderer.php', handle: 'self::HANDLE' },
  { file: 'includes/class-settings.php', handle: 'simmetric-chat-admin' },
];

/** `assetScope`: the named enqueue inventory, no stylesheet, no manual index.js. */
function findAssetScope(entries) {
  const violations = [];
  const callSites = [];
  for (const entry of entries) {
    if (!entry.rel.endsWith('.php')) continue;
    const count = (entry.code.match(/wp_enqueue_script\s*\(/g) || []).length;
    if (count > 0) callSites.push({ file: entry.rel, count });
    if (/wp_enqueue_style\s*\(/.test(entry.code) || /wp_add_inline_style\s*\(/.test(entry.code)) {
      violations.push({
        family: 'assetScope',
        file: entry.rel,
        line: 0,
        pattern: 'wp_enqueue_style(',
        text: 'the plugin ships no stylesheet of its own',
      });
    }
    if (/@font-face/.test(entry.code) || /font-family\s*:/.test(entry.code)) {
      violations.push({
        family: 'assetScope',
        file: entry.rel,
        line: 0,
        pattern: '@font-face / font-family',
        text: 'the plugin ships no custom font',
      });
    }
    if (/\bindex\.js\b/.test(entry.code)) {
      violations.push({
        family: 'assetScope',
        file: entry.rel,
        line: 0,
        pattern: 'index.js',
        text: 'index.js is loaded from block metadata, never enqueued by hand',
      });
    }
  }
  const total = callSites.reduce((sum, site) => sum + site.count, 0);
  if (total !== FRONTEND_ENQUEUE_INVENTORY.length) {
    violations.push({
      family: 'assetScope',
      file: '(tree)',
      line: 0,
      pattern: 'wp_enqueue_script(',
      text: `expected ${FRONTEND_ENQUEUE_INVENTORY.length} enqueue call site(s), found ${total}`,
    });
  }
  const actualFiles = callSites.map((site) => site.file).sort();
  const expectedFiles = FRONTEND_ENQUEUE_INVENTORY.map((site) => site.file).sort();
  if (JSON.stringify(actualFiles) !== JSON.stringify(expectedFiles)) {
    violations.push({
      family: 'assetScope',
      file: '(tree)',
      line: 0,
      pattern: 'wp_enqueue_script(',
      text: `enqueue call sites must be exactly [${expectedFiles.join(', ')}], found [${actualFiles.join(', ')}]`,
    });
  }
  for (const expected of FRONTEND_ENQUEUE_INVENTORY) {
    const entry = entries.find((candidate) => candidate.rel === expected.file);
    if (!entry) {
      violations.push({
        family: 'assetScope',
        file: expected.file,
        line: 0,
        pattern: expected.handle,
        text: 'the named enqueue call site is missing',
      });
    } else if (!entry.code.includes(expected.handle)) {
      violations.push({
        family: 'assetScope',
        file: expected.file,
        line: 0,
        pattern: expected.handle,
        text: `the named call site must enqueue ${expected.handle}`,
      });
    }
  }
  return violations;
}

// ── origin normalization (Plan 03, WP-02, D-09/D-10) ───────────────────────
//
// `class-origin.php` computes `scheme://host[:port]` from `home_url()` plus the
// display-only forwarded headers, omits both default ports, drops the path and
// derives a www/apex alternate (null for localhost, an IP literal or a dotless
// host). Asserted structurally: no PHP runtime runs in CI (D-14).

const ORIGIN_FILE = 'includes/class-origin.php';
const ORIGIN_REQUIRED_LITERALS = [
  'wp_parse_url( home_url( \'/\' ) )',
  'strtolower',
  'HTTP_X_FORWARDED_PROTO',
  'HTTP_X_FORWARDED_HOST',
  '443',
  '80',
];

/** `origin`: shape rules of the normalized origin. */
function findOriginShape(entries) {
  const violations = [];
  const entry = entries.find((candidate) => candidate.rel === ORIGIN_FILE);
  if (!entry) {
    violations.push({
      family: 'origin',
      file: ORIGIN_FILE,
      line: 0,
      pattern: 'class-origin.php',
      text: 'the origin class is missing',
    });
    return violations;
  }
  for (const literal of ORIGIN_REQUIRED_LITERALS) {
    if (!entry.code.includes(literal)) {
      violations.push({
        family: 'origin',
        file: entry.rel,
        line: 0,
        pattern: literal,
        text: `class-origin.php must contain ${literal}`,
      });
    }
  }
  const hostRule = [
    { pattern: "'localhost'", re: /'localhost'/ },
    { pattern: 'FILTER_VALIDATE_IP', re: /FILTER_VALIDATE_IP/ },
    { pattern: "strpos( $host, '.' )", re: /strpos\s*\(\s*\$host\s*,\s*'\.'\s*\)/ },
  ];
  for (const marker of hostRule) {
    if (!marker.re.test(entry.code)) {
      violations.push({
        family: 'origin',
        file: entry.rel,
        line: 0,
        pattern: marker.pattern,
        text: `class-origin.php must rule out ${marker.pattern}`,
      });
    }
  }
  if (!/function\s+alternate\b/.test(entry.code)) {
    violations.push({
      family: 'origin',
      file: entry.rel,
      line: 0,
      pattern: 'function alternate',
      text: 'class-origin.php must derive the alternate www/apex origin',
    });
  }
  return violations;
}

/**
 * `origin`: the parsed path component is never concatenated into the origin.
 * Scoped to `class-origin.php` (the instance URL normalizer legitimately keeps
 * its subdirectory path).
 */
function findOriginPathConcatenation(entries) {
  const violations = [];
  for (const entry of entries) {
    if (!/class-origin\.php$/.test(entry.rel)) continue;
    entry.code.split('\n').forEach((line, idx) => {
      if (!/\bpath\b/i.test(line)) return;
      if (!/\./.test(line)) return;
      violations.push({
        family: 'origin',
        file: entry.rel,
        line: idx + 1,
        pattern: 'path concatenation',
        text: line.trim().slice(0, 200),
      });
    });
  }
  return violations;
}

/**
 * `assetScope`: the admin enqueue is reached through `admin_enqueue_scripts`
 * and guarded by exactly the two allowed hook suffixes.
 */
function findAdminEnqueueGuard(entries) {
  const violations = [];
  const settings = entries.find((entry) => entry.rel === 'includes/class-settings.php');
  if (!settings) {
    return violations; // fixture trees may carry only the unguarded call site
  }
  const settingsMarkers = [
    { pattern: 'enqueue_assets', re: /function\s+enqueue_assets\b/ },
    { pattern: "'settings_page_simmetric-chat'", re: /'settings_page_simmetric-chat'/ },
    { pattern: "'plugins.php'", re: /'plugins\.php'/ },
    { pattern: 'plugins_url(', re: /plugins_url\s*\(/ },
    { pattern: "'in_footer'", re: /'in_footer'/ },
    { pattern: 'simmetric-chat-admin', re: /simmetric-chat-admin/ },
  ];
  for (const marker of settingsMarkers) {
    if (!marker.re.test(settings.code)) {
      violations.push({
        family: 'assetScope',
        file: settings.rel,
        line: 0,
        pattern: marker.pattern,
        text: `the admin enqueue must carry ${marker.pattern}`,
      });
    }
  }
  const bootstrap = entries.find((entry) => entry.rel === 'simmetric-chat.php');
  if (bootstrap) {
    const hooked =
      /add_action\(\s*'admin_enqueue_scripts',\s*array\(\s*Settings::class,\s*'enqueue_assets'\s*\)\s*\)/;
    if (!hooked.test(bootstrap.code)) {
      violations.push({
        family: 'assetScope',
        file: bootstrap.rel,
        line: 0,
        pattern: 'admin_enqueue_scripts -> Settings::enqueue_assets',
        text: 'the admin enqueue handler must be hooked on admin_enqueue_scripts',
      });
    }
  }
  return violations;
}

/**
 * `notice`: the dismiss handler checks the nonce, the capability and the token
 * shape, persists per site with `update_user_option(..., false)` and renders
 * only on the two allowed screens, only while the widget is unconfigured.
 */
function findNoticeContract(entries) {
  const violations = [];
  const notice = entries.find((entry) => entry.rel === 'includes/class-admin-notice.php');
  if (!notice) {
    violations.push({
      family: 'notice',
      file: 'includes/class-admin-notice.php',
      line: 0,
      pattern: 'class-admin-notice.php',
      text: 'the admin notice class is missing',
    });
    return violations;
  }
  const required = [
    { pattern: "current_user_can( 'manage_options' )", re: /current_user_can\(\s*'manage_options'\s*\)/ },
    { pattern: "check_ajax_referer( 'simmetric_chat_dismiss_notice'", re: /check_ajax_referer\(\s*'simmetric_chat_dismiss_notice'/ },
    {
      pattern: "update_user_option( get_current_user_id(), 'simmetric_chat_notice_state', $state, false )",
      re: /update_user_option\(\s*get_current_user_id\(\),\s*'simmetric_chat_notice_state',\s*\$state,\s*false\s*\)/,
    },
    { pattern: 'md5(', re: /\bmd5\s*\(/ },
    { pattern: "'settings_page_simmetric-chat'", re: /'settings_page_simmetric-chat'/ },
    { pattern: "'plugins.php'", re: /'plugins\.php'/ },
  ];
  for (const marker of required) {
    if (!marker.re.test(notice.code)) {
      violations.push({
        family: 'notice',
        file: notice.rel,
        line: 0,
        pattern: marker.pattern,
        text: `class-admin-notice.php must contain ${marker.pattern}`,
      });
    }
  }
  const earlyReturn = notice.code.indexOf( 'Settings::is_configured()' );
  const render = notice.code.indexOf( 'wp_admin_notice(' );
  if (earlyReturn === -1 || render === -1 || earlyReturn > render) {
    violations.push({
      family: 'notice',
      file: notice.rel,
      line: 0,
      pattern: 'is_configured early return',
      text: 'the is_configured() early return must precede wp_admin_notice()',
    });
  }
  const screenIds = notice.code.match(/'settings_page_[a-z0-9-]+'/g) || [];
  const foreignScreens = screenIds.filter((id) => id !== "'settings_page_simmetric-chat'");
  if (foreignScreens.length > 0) {
    violations.push({
      family: 'notice',
      file: notice.rel,
      line: 0,
      pattern: 'foreign settings screen',
      text: `the notice may only target settings_page_simmetric-chat, found ${foreignScreens.join(', ')}`,
    });
  }
  return violations;
}

/** `notice`: `update_user_meta` never appears; the per-site option does. */
function findForbiddenUserMeta(entries) {
  const violations = [];
  for (const entry of entries) {
    entry.code.split('\n').forEach((line, idx) => {
      if (/\bupdate_user_meta\s*\(/.test(line)) {
        violations.push({
          family: 'notice',
          file: entry.rel,
          line: idx + 1,
          pattern: 'update_user_meta',
          text: line.trim().slice(0, 200),
        });
      }
    });
  }
  return violations;
}

// Real tree: every new family must be clean.
const parityHits = findParity(tree);
assert.deepStrictEqual(parityHits, [], `parity violations: ${JSON.stringify(parityHits)}`);
const oneEmbedHits = findOneEmbedGuard(tree);
assert.deepStrictEqual(oneEmbedHits, [], `one-embed violations: ${JSON.stringify(oneEmbedHits)}`);
const assetScopeHits = findAssetScope(tree);
assert.deepStrictEqual(assetScopeHits, [], `asset-scope violations: ${JSON.stringify(assetScopeHits)}`);

// Origin structure: home_url() + forwarded headers, both default ports omitted,
// the path never concatenated, a www/apex alternate derived.
const originShapeHits = findOriginShape(tree);
assert.deepStrictEqual(originShapeHits, [], `origin-shape violations: ${JSON.stringify(originShapeHits)}`);
const originPathHits = findOriginPathConcatenation(tree);
assert.deepStrictEqual(originPathHits, [], `origin-path violations: ${JSON.stringify(originPathHits)}`);

// Admin enqueue guard: admin_enqueue_scripts + the two allowed hook suffixes.
const adminGuardHits = findAdminEnqueueGuard(tree);
assert.deepStrictEqual(adminGuardHits, [], `admin-enqueue guard violations: ${JSON.stringify(adminGuardHits)}`);
assert.strictEqual(
  FRONTEND_ENQUEUE_INVENTORY.length,
  2,
  'the named wp_enqueue_script inventory holds exactly two call sites'
);

// Settings page: allowlist deep link + instructions, exactly one live region.
assert.strictEqual((settingsCode.match(/role="status"/g) || []).length, 1, 'exactly one role="status" live region');
assert.strictEqual(
  (settingsCode.match(/aria-live="polite"/g) || []).length,
  1,
  'exactly one aria-live="polite" live region'
);
assert.match(settingsCode, /\/widgets\//, 'the allowlist link points at /widgets/');
assert.match(settingsCode, /rawurlencode\(\s*self::widget_id\(\)\s*\)/, 'the widget id is URL-encoded in the link');
assert.match(settingsCode, /\/edit/, 'the allowlist link ends at /edit');
assert.match(settingsCode, /noopener noreferrer/, 'the external link carries rel="noopener noreferrer"');
assert.match(settingsCode, /target="_blank"/, 'the external link opens in a new tab');
assert.match(settingsCode, /esc_url\(\s*self::instance_url\(\)/, 'the link href is escaped');
assert.match(
  settingsCode,
  /if \(\s*self::is_configured\(\)\s*\)[\s\S]*?\/widgets\/[\s\S]*?else\s*:/,
  'the allowlist link is emitted only inside the is_configured() branch'
);

// Admin helper: clipboard + delegated click listener, no alert/confirm.
const adminJs = entryFor('assets/admin.js');
assert.match(adminJs.code, /navigator\.clipboard/, 'the admin helper uses the clipboard API');
assert.match(adminJs.code, /document\.addEventListener\(\s*'click'/, 'the admin helper delegates a click listener on document');
assert.doesNotMatch(adminJs.code, /\balert\s*\(/, 'the admin helper never calls alert()');
assert.doesNotMatch(adminJs.code, /\bconfirm\s*\(/, 'the admin helper never calls confirm()');
assert.match(adminJs.code, /simmetric_chat_dismiss_notice/, 'the admin helper posts the dismiss action');
assert.match(adminJs.code, /notice-dismiss/, 'the admin helper intercepts the core notice dismiss button');

// Admin notice: nonce + capability + token, per-site persistence, two screens.
const noticeHits = findNoticeContract(tree);
assert.deepStrictEqual(noticeHits, [], `notice violations: ${JSON.stringify(noticeHits)}`);
const userMetaHits = findForbiddenUserMeta(tree);
assert.deepStrictEqual(userMetaHits, [], `update_user_meta is forbidden: ${JSON.stringify(userMetaHits)}`);

// block.json: metadata points the editor script at index.js, no attributes.
const blockJsonPath = path.join(PLUGIN_DIR, 'block', 'block.json');
const blockJson = JSON.parse(fs.readFileSync(blockJsonPath, 'utf8'));
assert.strictEqual(blockJson.editorScript, 'file:./index.js', 'block.json points editorScript at file:./index.js');
assert.strictEqual(blockJson.supports && blockJson.supports.multiple, false, 'block.json sets supports.multiple false');
assert.ok(!('attributes' in blockJson), 'block.json must declare no attributes');

// Editor script: no remote render, no iframe, no cross-origin request.
const editorEntry = entryFor('block/index.js');
assert.doesNotMatch(
  editorEntry.code,
  /ServerSideRender|<iframe|fetch\(/,
  'the editor script must not render or fetch remotely'
);

// Branding and position are never overridden by the plugin (D-05, D-07).
const FORBIDDEN_ATTRIBUTES = /data-primary-color|data-logo-url|data-bot-name|data-position/;
for (const entry of tree) {
  assert.doesNotMatch(entry.code, FORBIDDEN_ATTRIBUTES, `${entry.rel} must not emit a branding/position override`);
}

// Canonical shape lives in the single renderer (comment-stripped).
assert.match(rendererCode, /CONTAINER_ID/, 'the renderer owns the container id constant');
assert.match(rendererCode, /data-widget-id/, 'the renderer emits data-widget-id');
assert.match(rendererCode, /data-target/, 'the renderer emits data-target');
assert.match(rendererCode, /wp_enqueue_script\s*\(/, 'the renderer is the only front-end enqueue');

// ── negative fixture: the parity family must catch a second renderer ───────
const parityTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-parity-'));
try {
  const RENDERER =
    "<?php\ndefined( 'ABSPATH' ) || exit;\nfinal class A {\n\tpublic static function render(): string {\n\t\treturn '';\n\t}\n}\n";
  fs.writeFileSync(path.join(parityTmp, 'first.php'), RENDERER);
  fs.writeFileSync(path.join(parityTmp, 'second.php'), RENDERER.replace('class A', 'class B'));

  const duplicateHits = findParity(loadPluginTree(parityTmp)).filter(
    (hit) => hit.pattern === 'function render'
  );
  assert.ok(duplicateHits.length >= 1, 'a duplicate renderer must be reported by the parity family');
  assert.match(duplicateHits[0].text, /found 2/, 'the duplicate-renderer fixture reports a count of two');
} finally {
  fs.rmSync(parityTmp, { recursive: true, force: true });
}

// ── negative fixture: the origin family must catch a concatenated path ─────
const originTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-origin-'));
try {
  const PATH_ORIGIN =
    "<?php\ndefined( 'ABSPATH' ) || exit;\n$parts = wp_parse_url( home_url( '/' ) );\n$origin = $scheme . '://' . $host . $parts['path'];\n";
  fs.writeFileSync(path.join(originTmp, 'class-origin.php'), PATH_ORIGIN);

  const pathHits = findOriginPathConcatenation(loadPluginTree(originTmp));
  assert.ok(pathHits.length >= 1, 'an origin that concatenates the path must be reported');
  assert.match(pathHits[0].text, /\$parts\['path'\]/, 'the fixture reports the concatenated path');
} finally {
  fs.rmSync(originTmp, { recursive: true, force: true });
}

// ── negative fixture: an admin enqueue outside the allowed guard ───────────
const adminTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-admin-'));
try {
  fs.mkdirSync(path.join(adminTmp, 'includes'));
  const UNGUARDED =
    "<?php\ndefined( 'ABSPATH' ) || exit;\nfunction enqueue_assets() {\n\twp_enqueue_script( 'simmetric-chat-admin', plugins_url( '../assets/admin.js', __FILE__ ), array(), '1.0.0', array( 'in_footer' => true ) );\n}\n";
  fs.writeFileSync(path.join(adminTmp, 'includes', 'class-settings.php'), UNGUARDED);

  const guardHits = findAdminEnqueueGuard(loadPluginTree(adminTmp));
  const missingGuard = guardHits.filter(
    (hit) => hit.pattern === "'settings_page_simmetric-chat'" || hit.pattern === "'plugins.php'"
  );
  assert.ok(missingGuard.length >= 1, 'an admin enqueue without the two allowed hook suffixes must be reported');
} finally {
  fs.rmSync(adminTmp, { recursive: true, force: true });
}

// ── negative fixture: the notice family must catch update_user_meta ────────
const noticeTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-notice-'));
try {
  const META =
    "<?php\ndefined( 'ABSPATH' ) || exit;\nupdate_user_meta( get_current_user_id(), 'simmetric_chat_notice_state', 'x' );\n";
  fs.writeFileSync(path.join(noticeTmp, 'notice.php'), META);

  const metaHits = findForbiddenUserMeta(loadPluginTree(noticeTmp));
  assert.strictEqual(metaHits.length, 1, 'update_user_meta must be reported exactly once');
  assert.strictEqual(metaHits[0].family, 'notice', 'the hit belongs to the notice family');
} finally {
  fs.rmSync(noticeTmp, { recursive: true, force: true });
}


console.log('Self-Check: PASSED');
