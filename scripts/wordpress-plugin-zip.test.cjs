#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/wordpress-plugin-zip.test.cjs — deterministic zip contract.
 *
 * This file is a REPO script (AGPL-3.0-or-later); the plugin it inspects is
 * GPL-2.0-or-later and deliberately carries no AGPL identifier. Plain Node
 * script (no framework); the ESM builder is loaded with a dynamic `import()`
 * inside `main()` because this file is CommonJS.
 *
 * Contract pinned here (Phase 261, WP-05, T-261-19/T-261-20):
 *   - two builds of the same tree produce the same SHA-256;
 *   - entries are sorted by byte order, fixed-timestamp, method 8, UTF-8 flag;
 *   - no `node_modules/`, `tools/`, `dist/`, `.git/`, `.DS_Store`, `*.log`,
 *     `*.zip`, absolute path or `..` entry;
 *   - the six required plugin files are present;
 *   - `Stable tag` in `readme.txt` equals `Version` in the PHP header and is
 *     numeric, and the PHP header declares `Requires at least`/`Requires PHP`.
 */

const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PLUGIN_DIR = path.join(__dirname, '..', 'wordpress-plugin');
const BUILDER_PATH = path.join(PLUGIN_DIR, 'tools', 'build-zip.mjs');
const README_PATH = path.join(PLUGIN_DIR, 'readme.txt');
const MAIN_PHP_PATH = path.join(PLUGIN_DIR, 'simmetric-chat.php');

const REQUIRED_ENTRIES = [
  'simmetric-chat.php',
  'readme.txt',
  'uninstall.php',
  'languages/simmetric-chat.pot',
  'block/block.json',
  'includes/class-renderer.php',
];

const FORBIDDEN_SEGMENTS = new Set(['node_modules', '.git', 'tools', 'dist']);

/**
 * Parse the local file headers of a zip buffer.
 * Local entries are contiguous and carry no data descriptor (flag bit 3 is
 * clear), so the central directory ends the walk.
 *
 * @param {Buffer} buffer Zip bytes.
 * @returns {Array<{name:string, flags:number, method:number, time:number, date:number, compressedSize:number}>}
 */
function readZipEntries(buffer) {
  const entries = [];
  let offset = 0;
  while (offset + 30 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const flags = buffer.readUInt16LE(offset + 6);
    const method = buffer.readUInt16LE(offset + 8);
    const time = buffer.readUInt16LE(offset + 10);
    const date = buffer.readUInt16LE(offset + 12);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const extraLength = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
    entries.push({ name, flags, method, time, date, compressedSize });
    offset += 30 + nameLength + extraLength + compressedSize;
  }
  return entries;
}

/** Parse `Version:` from the plugin PHP header. */
function parsePhpVersion(source) {
  const match = source.match(/^\s*\*\s*Version:\s*(\S+)\s*$/m);
  return match ? match[1] : null;
}

/** Parse `Stable tag:` from readme.txt. */
function parseStableTag(source) {
  const match = source.match(/^Stable tag:\s*(\S+)\s*$/m);
  return match ? match[1] : null;
}

/** True when readme Stable tag and PHP Version disagree. */
function versionMismatch(readme, php) {
  const stable = parseStableTag(readme);
  const version = parsePhpVersion(php);
  return stable !== version;
}

async function main() {
  const { buildZip, collectEntries, isExcluded } = await import(pathToFileURL(BUILDER_PATH).href);

  // ── determinism: two builds, two files, one SHA-256 ─────────────────────
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-zip-'));
  try {
    const firstPath = path.join(tmp, 'first.zip');
    const secondPath = path.join(tmp, 'second.zip');
    fs.writeFileSync(firstPath, buildZip(PLUGIN_DIR));
    fs.writeFileSync(secondPath, buildZip(PLUGIN_DIR));

    const firstHash = crypto.createHash('sha256').update(fs.readFileSync(firstPath)).digest('hex');
    const secondHash = crypto.createHash('sha256').update(fs.readFileSync(secondPath)).digest('hex');
    assert.strictEqual(firstHash, secondHash, 'two builds must be byte-identical');

    const buffer = fs.readFileSync(firstPath);
    const entries = readZipEntries(buffer);
    assert.ok(entries.length >= REQUIRED_ENTRIES.length, `expected entries, found ${entries.length}`);

    // ── sorted by byte order, fixed timestamp, deflate, UTF-8 ─────────────
    const names = entries.map((entry) => entry.name);
    const sorted = [...names].sort((a, b) =>
      Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'))
    );
    assert.deepStrictEqual(names, sorted, 'entries must be sorted by byte order');

    for (const entry of entries) {
      assert.strictEqual(entry.method, 8, `${entry.name} must be deflated`);
      assert.strictEqual(entry.time, 0x0000, `${entry.name} must carry the fixed DOS time`);
      assert.strictEqual(entry.date, 0x0021, `${entry.name} must carry the fixed DOS date`);
      assert.strictEqual(entry.flags & 0x0800, 0x0800, `${entry.name} must set the UTF-8 flag`);
      assert.ok(!path.posix.isAbsolute(entry.name), `${entry.name} must not be absolute`);
      assert.ok(!entry.name.split('/').includes('..'), `${entry.name} must not contain ..`);
    }

    // ── exclusions and required files ─────────────────────────────────────
    for (const name of names) {
      const segments = name.split('/');
      for (const segment of segments) {
        assert.ok(!FORBIDDEN_SEGMENTS.has(segment), `${name} must not include ${segment}`);
      }
      assert.ok(!/\.DS_Store$/.test(name), `${name} must not include .DS_Store`);
      assert.ok(!/\.log$/i.test(name), `${name} must not include a log`);
      assert.ok(!/\.zip$/i.test(name), `${name} must not include an archive`);
    }

    for (const required of REQUIRED_ENTRIES) {
      assert.ok(names.includes(required), `the zip must contain ${required}`);
    }
    assert.ok(fs.existsSync(path.join(PLUGIN_DIR, 'languages', 'simmetric-chat.pot')), 'the .pot exists');

    // ── Stable tag == Version, numeric, Requires* in the PHP header ───────
    const readme = fs.readFileSync(README_PATH, 'utf8');
    const php = fs.readFileSync(MAIN_PHP_PATH, 'utf8');
    const stable = parseStableTag(readme);
    const version = parsePhpVersion(php);
    assert.ok(stable, 'readme.txt must declare Stable tag');
    assert.ok(version, 'the PHP header must declare Version');
    assert.strictEqual(stable, version, 'Stable tag must equal the PHP Version');
    assert.match(stable, /^\d+(\.\d+)*$/, 'Stable tag must be numeric');
    assert.match(php, /^\s*\*\s*Requires at least:\s*6\.4\s*$/m, 'the PHP header declares Requires at least');
    assert.match(php, /^\s*\*\s*Requires PHP:\s*8\.1\s*$/m, 'the PHP header declares Requires PHP');

    // ── fixture: exclusions and the version-mismatch arm can fail ─────────
    const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-plugin-zip-fixture-'));
    try {
      fs.mkdirSync(path.join(fixture, 'node_modules'));
      fs.writeFileSync(path.join(fixture, 'node_modules', 'x.js'), 'x\n');
      fs.writeFileSync(path.join(fixture, 'README.md'), '# fixture\n');
      fs.writeFileSync(path.join(fixture, '.DS_Store'), 'x\n');
      fs.writeFileSync(path.join(fixture, 'debug.log'), 'x\n');

      const fixtureEntries = collectEntries(fixture);
      assert.ok(fixtureEntries.includes('README.md'), 'a root file must be collected');
      assert.ok(!fixtureEntries.includes('node_modules/x.js'), 'node_modules must be excluded');
      assert.ok(!fixtureEntries.includes('.DS_Store'), '.DS_Store must be excluded');
      assert.ok(!fixtureEntries.includes('debug.log'), 'logs must be excluded');
      assert.strictEqual(isExcluded('tools/build-zip.mjs'), true, 'tools/ must be excluded');
      assert.strictEqual(isExcluded('dist/simmetric-chat.zip'), true, 'dist/ and *.zip must be excluded');

      assert.strictEqual(
        versionMismatch('Stable tag: 0.9.0\n', ' * Version:           1.0.0\n'),
        true,
        'the mismatch fixture must be detected'
      );
      assert.strictEqual(
        versionMismatch('Stable tag: 1.0.0\n', ' * Version:           1.0.0\n'),
        false,
        'matching versions must pass the detector'
      );
    } finally {
      fs.rmSync(fixture, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    console.log('Self-Check: PASSED');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
