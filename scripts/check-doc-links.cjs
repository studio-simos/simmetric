#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/check-doc-links.cjs
 *
 * Gate: every relative link in a PUBLISHED Markdown file must resolve to a
 * tracked path that survives the public-release assembly.
 *
 * Why this exists: the public repo is assembled from `git ls-files` minus the
 * `scripts/prepare-public-release.cjs` EXCLUDE list. A link to a gitignored or
 * excluded path (docs/LICENSE_DECISION.md, docs/COPY_VERDICTS.md,
 * .planning/**, src-tauri/**, …) works in the dev tree but is dead in every
 * public clone. The README/LICENSE_EE/ENTERPRISE_LICENSE_TERMS links fixed on
 * 2026-11-09 were exactly this class of bug, published since v0.25.0.
 *
 * Scan set: tracked Markdown files that pass the publication filter. Fenced
 * code blocks and inline code spans are masked first, so example links inside
 * documentation are not counted. External URLs (scheme-qualified or `//host`)
 * and pure anchors (`#section`) are ignored. A directory target is valid when
 * at least one published file lives under it.
 *
 * Usage: node scripts/check-doc-links.cjs
 * Exit 0 = no broken relative links · 1 = at least one printed as file:line.
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { isExcluded, isEnvExcluded, isEnvKept } = require('./prepare-public-release.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');

/** Inline markdown link/image: [text](target) or ![alt](target), optional title. */
const INLINE_LINK_RE = /!?\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
/** Reference definition line: [ref]: target */
const REF_DEF_RE = /^\s*\[[^\]]+\]:\s*(\S+)/gm;

/**
 * Mask code so example links are not scanned, preserving offsets and newlines
 * (line numbers stay correct).
 * @param {string} markdown
 * @returns {string}
 */
function maskCode(markdown) {
  return markdown
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/~~~[\s\S]*?~~~/g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/`[^`\n]*`/g, (span) => span.replace(/[^\n]/g, ' '));
}

/**
 * The publication filter shared with scripts/prepare-public-release.cjs.
 * @param {string} rel repo-relative path
 * @returns {boolean}
 */
function isPublished(rel) {
  if (isExcluded(rel)) return false;
  if (isEnvExcluded(rel) && !isEnvKept(rel)) return false;
  return true;
}

/** @param {string} rel @returns {boolean} */
function isPublishedDoc(rel) {
  return /\.md$/i.test(rel) && isPublished(rel);
}

/**
 * All directory paths that contain at least one published file.
 * @param {Iterable<string>} files
 * @returns {Set<string>}
 */
function buildDirectorySet(files) {
  const dirs = new Set();
  for (const file of files) {
    let dir = path.posix.dirname(file);
    while (dir && dir !== '.' && !dirs.has(dir)) {
      dirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  return dirs;
}

/**
 * Resolve a link target relative to the doc and check it against the published
 * file/directory sets. Pure and self-testable.
 *
 * @param {object} opts
 * @param {string} opts.rel repo-relative path of the Markdown file
 * @param {string} opts.content file contents
 * @param {Set<string>} opts.published published repo-relative files
 * @param {Set<string>} opts.dirs published directories
 * @returns {Array<{file: string, line: number, target: string}>}
 */
function findBrokenLinks({ rel, content, published, dirs }) {
  const masked = maskCode(content);
  const baseDir = path.posix.dirname(rel);
  const problems = [];
  const seen = new Set();

  const inspect = (target, index) => {
    const rawTarget = target.trim();
    if (!rawTarget || rawTarget.startsWith('#')) return;
    // External URL (http:, https:, mailto:, data:, …) or protocol-relative.
    if (/^[a-z][a-z0-9+.-]*:/i.test(rawTarget) || rawTarget.startsWith('//')) return;

    let decoded = rawTarget;
    try {
      decoded = decodeURIComponent(rawTarget);
    } catch {
      // Keep the raw form: malformed percent-encoding is not a link to check.
    }
    const clean = decoded.split('#')[0].split('?')[0];
    if (!clean) return; // pure anchor
    if (clean.startsWith('<') || clean.endsWith('>')) return; // angle-bracket autolink

    const resolved = clean.startsWith('/')
      ? path.posix.normalize(clean.slice(1))
      : path.posix.normalize(path.posix.join(baseDir, clean));
    if (resolved === '..' || resolved.startsWith('../') || path.posix.isAbsolute(resolved)) return;

    const normalized = resolved.replace(/\/+$/, '');
    if (published.has(normalized) || dirs.has(normalized)) return;

    const key = `${index}:${rawTarget}`;
    if (seen.has(key)) return;
    seen.add(key);
    problems.push({ file: rel, line: masked.slice(0, index).split('\n').length, target: rawTarget });
  };

  for (const re of [INLINE_LINK_RE, REF_DEF_RE]) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(masked)) !== null) inspect(match[1], match.index);
  }

  return problems;
}

function main() {
  let files;
  try {
    files = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch {
    console.error('✗ doc link check: `git ls-files` failed — run inside the repo work tree');
    process.exit(1);
  }

  const published = new Set(files.filter(isPublished));
  const dirs = buildDirectorySet(published);
  const docs = files.filter(isPublishedDoc);

  const problems = [];
  for (const rel of docs) {
    let content;
    try {
      content = fs.readFileSync(path.resolve(REPO_ROOT, rel), 'utf8');
    } catch {
      continue;
    }
    problems.push(...findBrokenLinks({ rel, content, published, dirs }));
  }

  if (problems.length > 0) {
    console.error(
      `✗ doc link check: ${problems.length} broken relative link(s) in ${docs.length} published Markdown files`,
    );
    for (const p of problems.slice(0, 80)) console.error(`   ${p.file}:${p.line}: ${p.target}`);
    if (problems.length > 80) console.error(`   … and ${problems.length - 80} more`);
    console.error(
      '   A published doc may only link to tracked paths that survive scripts/prepare-public-release.cjs.',
    );
    process.exit(1);
  }

  console.log(`✓ doc link check: ${docs.length} published Markdown files, 0 broken relative links`);
}

module.exports = {
  maskCode,
  isPublishedDoc,
  buildDirectorySet,
  findBrokenLinks,
};

if (require.main === module) main();
