#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/check-doc-artifacts.cjs — read-only consistency gate between the
 * produced desktop artifacts, the two operator docs and the changelog.
 *
 * The bundle gate (`scripts/tauri/verify-bundle.cjs`) proves the artifact
 * carries the runtime; this gate proves the documentation still describes the
 * artifact actually on disk. It resolves the single `.deb` and the single
 * AppImage under `src-tauri/target/release/bundle`, measures them, and then:
 *
 *   1. `docs/TAURI_DESKTOP.md` and `docs/TAURI_SPIKE.md` each carry both
 *      decimal byte sizes (thousands-separated) and both sha256 values;
 *   2. `CHANGELOG.md`'s `## [Unreleased]` section has exactly one `### Fixed`
 *      heading with exactly two `- ` entries;
 *   3. `docs/TAURI_DESKTOP.md` states the critical-attention request and the
 *      Wayland focus-stealing limit, and never promises an unconditional raise.
 *
 * Zero dependencies, read-only. The sha256 is streamed, so the 500+ MiB
 * artifacts are never loaded into memory. One PASS line per comparison; any
 * mismatch prints FAIL and exits 1.
 *
 * Usage: node scripts/tauri/check-doc-artifacts.cjs
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BUNDLE_DIR = path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'bundle');
const DOC_DESKTOP = path.join(REPO_ROOT, 'docs', 'TAURI_DESKTOP.md');
const DOC_SPIKE = path.join(REPO_ROOT, 'docs', 'TAURI_SPIKE.md');
const CHANGELOG = path.join(REPO_ROOT, 'CHANGELOG.md');

/** Phrases that would promise a raise the compositor can veto. */
const UNCONDITIONAL_RAISE_PHRASES = [
  'always raises',
  'always focuses',
  'porta sempre in primo piano',
  'solleva sempre',
];

function isDir(dir) {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** Regular files under `dir` whose name ends with `suffix`, sorted. */
function filesBySuffix(dir, suffix) {
  if (!isDir(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

/** Stream a file's sha256 (never buffers the artifact). */
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/** Lines of the `## [Unreleased]` section, or null when it is absent. */
function unreleasedLines(text) {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^## \[Unreleased\]\s*$/.test(line));
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^## \[/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end);
}

/** The body lines of the `### Fixed` subsection (empty when absent). */
function fixedSectionLines(lines) {
  const heading = lines.findIndex((line) => /^### Fixed\s*$/.test(line));
  if (heading === -1) return [];
  const body = [];
  for (let i = heading + 1; i < lines.length; i += 1) {
    if (/^### /.test(lines[i]) || /^## /.test(lines[i])) break;
    body.push(lines[i]);
  }
  return body;
}

function countFixedHeadings(lines) {
  return lines.filter((line) => /^### Fixed\s*$/.test(line)).length;
}

function countBullets(lines) {
  return lines.filter((line) => /^- /.test(line)).length;
}

function formatSize(bytes) {
  return bytes.toLocaleString('en-US');
}

async function main() {
  let failures = 0;
  const check = (label, fn) => {
    try {
      const detail = fn();
      console.log(`PASS ${label}${detail ? ` (${detail})` : ''}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL ${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const debs = filesBySuffix(path.join(BUNDLE_DIR, 'deb'), '.deb');
  const appImages = filesBySuffix(path.join(BUNDLE_DIR, 'appimage'), '.AppImage');

  check('exactly one .deb under bundle/deb', () => {
    if (debs.length !== 1) throw new Error(`found ${debs.length}`);
    return path.basename(debs[0]);
  });
  check('exactly one AppImage under bundle/appimage', () => {
    if (appImages.length !== 1) throw new Error(`found ${appImages.length}`);
    return path.basename(appImages[0]);
  });

  const deb = debs.length === 1 ? debs[0] : null;
  const appImage = appImages.length === 1 ? appImages[0] : null;
  const debSize = deb ? fs.statSync(deb).size : null;
  const appImageSize = appImage ? fs.statSync(appImage).size : null;
  const debSha = deb ? await sha256File(deb) : null;
  const appImageSha = appImage ? await sha256File(appImage) : null;

  const docs = [];
  try {
    docs.push({ label: 'docs/TAURI_DESKTOP.md', text: fs.readFileSync(DOC_DESKTOP, 'utf8') });
    docs.push({ label: 'docs/TAURI_SPIKE.md', text: fs.readFileSync(DOC_SPIKE, 'utf8') });
  } catch (error) {
    failures += 1;
    console.error(`FAIL read operator docs: ${error instanceof Error ? error.message : String(error)}`);
  }

  for (const doc of docs) {
    check(`${doc.label} records the .deb size`, () => {
      if (debSize === null) throw new Error('no .deb to measure');
      const size = formatSize(debSize);
      if (!doc.text.includes(size)) throw new Error(`missing ${size} B`);
      return `${size} B`;
    });
    check(`${doc.label} records the .deb sha256`, () => {
      if (debSha === null) throw new Error('no .deb to measure');
      if (!doc.text.includes(debSha)) throw new Error(`missing ${debSha}`);
      return debSha.slice(0, 12);
    });
    check(`${doc.label} records the AppImage size`, () => {
      if (appImageSize === null) throw new Error('no AppImage to measure');
      const size = formatSize(appImageSize);
      if (!doc.text.includes(size)) throw new Error(`missing ${size} B`);
      return `${size} B`;
    });
    check(`${doc.label} records the AppImage sha256`, () => {
      if (appImageSha === null) throw new Error('no AppImage to measure');
      if (!doc.text.includes(appImageSha)) throw new Error(`missing ${appImageSha}`);
      return appImageSha.slice(0, 12);
    });
  }

  const desktopDoc = docs.find((doc) => doc.label === 'docs/TAURI_DESKTOP.md');
  const desktopText = desktopDoc ? desktopDoc.text : '';

  check('TAURI_DESKTOP.md requests critical user attention', () => {
    if (!/request(?:s|ed)?\s+critical\s+user\s+attention/i.test(desktopText)) {
      throw new Error('no critical-attention request');
    }
    return 'attention request';
  });
  check('TAURI_DESKTOP.md states the Wayland focus-stealing limit', () => {
    if (!/Wayland/i.test(desktopText)) throw new Error('no Wayland mention');
    if (!/focus-stealing/i.test(desktopText)) throw new Error('no focus-stealing mention');
    return 'Wayland focus-stealing';
  });
  check('TAURI_DESKTOP.md promises no unconditional raise', () => {
    const hits = UNCONDITIONAL_RAISE_PHRASES.filter((phrase) =>
      desktopText.toLowerCase().includes(phrase.toLowerCase()),
    );
    if (hits.length > 0) throw new Error(`found ${hits.join(', ')}`);
    return 'none';
  });

  const changelogText = fs.readFileSync(CHANGELOG, 'utf8');
  const unreleased = unreleasedLines(changelogText);

  check('CHANGELOG.md has an Unreleased section', () => {
    if (!unreleased) throw new Error('no ## [Unreleased] heading');
    return `${unreleased.length} lines`;
  });
  check('Unreleased has exactly one ### Fixed heading', () => {
    if (!unreleased) throw new Error('no Unreleased section');
    const count = countFixedHeadings(unreleased);
    if (count !== 1) throw new Error(`found ${count}`);
    return '1';
  });
  check('### Fixed carries exactly two entries', () => {
    if (!unreleased) throw new Error('no Unreleased section');
    const count = countBullets(fixedSectionLines(unreleased));
    if (count !== 2) throw new Error(`found ${count}`);
    return '2';
  });

  if (failures > 0) {
    console.error(`\ncheck-doc-artifacts: ${failures} comparison(s) failed`);
    return 1;
  }
  console.log('\ncheck-doc-artifacts: OK');
  return 0;
}

module.exports = {
  REPO_ROOT,
  BUNDLE_DIR,
  DOC_DESKTOP,
  DOC_SPIKE,
  CHANGELOG,
  UNCONDITIONAL_RAISE_PHRASES,
  filesBySuffix,
  sha256File,
  unreleasedLines,
  fixedSectionLines,
  countFixedHeadings,
  countBullets,
  formatSize,
  main,
};

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`check-doc-artifacts: ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    });
}
