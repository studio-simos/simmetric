#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Public history replay — filtered commit history from v0.38.0 onward.
 *
 * The public repo (studio-simos/simmetric) has an append-only SNAPSHOT history
 * up to v0.37.0 (one tree commit per release, produced by sync-public-release).
 * From v0.38.0 the public history becomes the filtered dev commit history:
 *
 *   - One public commit per dev commit in `published_dev_sha..HEAD`.
 *   - Every tree is built from git objects (ls-tree / cat-file / hash-object),
 *     never from the working tree, and filtered with the exact
 *     prepare-public-release rules (EXCLUDE, .env keep, private `link:`
 *     stripping, published .gitignore filtering).
 *   - Every emitted tree and commit message is scanned for personal data and
 *     credentials; a hit aborts before any ref is updated.
 *   - A commit whose filtered tree equals the previous public state is skipped
 *     (it has no public content); its message is never published.
 *   - The first emitted commit's parent is the current public tip, so the push
 *     is a fast-forward and the old snapshot history is preserved. Later
 *     commits are linearised onto the previous emitted commit. No code path
 *     contains --force or a leading '+' refspec.
 *   - The full prepare-public-release gates run on the final exported tree and
 *     gitleaks runs on the new range. --confirm-publish refuses without it.
 *   - A private marker under .planning/ records published_dev_sha; when absent
 *     the replay starts at v0.38.0^ (v0.38.0 is the first replayed commit),
 *     which requires the public tip to still be a snapshot commit — an
 *     interrupted replay fails closed instead of replaying twice.
 *   - Release tags in the replayed range are mirrored by name onto the mapped
 *     public commits (same annotated message); a divergent public tag aborts.
 *     The marker is advanced as soon as public main is pushed, before the
 *     tags, so a tag-push failure leaves a valid marker and prints the exact
 *     remaining push command.
 *
 * Usage:
 *   node scripts/replay-public-history.cjs --check
 *   node scripts/replay-public-history.cjs --dry-run
 *   node scripts/replay-public-history.cjs --confirm-publish   # OWNER ONLY
 *
 * --check and --dry-run are read-only: no push, no named-remote fetch, no public
 * ref/tag update, no marker write. Only --confirm-publish mutates and pushes.
 *
 * HART: publication is the owner's explicit gesture. The agent never runs
 * --confirm-publish (nor git push, sync-public-release.cjs or this script's
 * publish mode). Unknown arguments are a hard error.
 */

'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  selectTrackedPaths,
  sanitizeGitignoreContent,
  sanitizeManifestContent,
  PERSONAL_PATTERNS,
  PERSONAL_GREP_EXCLUDE,
  isAttributionLine,
  runGates,
} = require('./prepare-public-release.cjs');
const { scanContent } = require('./audit-publication-secrets.cjs');

const TOOL = '[replay-public-history]';

const DEV_ROOT = path.resolve(__dirname, '..');
// Sibling plain clone of the public repo (same path contract as
// sync-public-release.cjs). The script never clones it automatically.
const PUBLIC_CLONE = path.resolve(DEV_ROOT, '..', 'simmetric-public');
const PUBLIC_ORIGIN_RE = /studio-simos\/simmetric(\.git)?$/;
const FIRST_RELEASE_TAG = 'v0.38.0';
// The last public snapshot commit produced by sync-public-release.cjs:
// `chore(release): sync from dev <sha> — vX.Y.Z (<timestamp>)`. The marker's
// absence is only safe while the public tip is one of these.
const SNAPSHOT_TIP_RE = /^chore\(release\): sync from dev [0-9a-f]{7,40}\b/;

function isSnapshotTip(message) {
  return SNAPSHOT_TIP_RE.test((message.split('\n')[0] || '').trim());
}
// Private marker (excluded from every public tree by prepare-public-release).
const MARKER_PATH = path.join(DEV_ROOT, '.planning', 'public-release-marker.json');
const GITLEAKS_CONFIG = path.join(DEV_ROOT, '.gitleaks.toml');

const MAX_BUFFER = 1024 * 1024 * 1024; // whole-tree cat-file / archive output

const KNOWN_ARGS = new Set(['--help', '--check', '--dry-run', '--confirm-publish']);

const USAGE = `Usage:
  node scripts/replay-public-history.cjs --check            # offline preflight, no public clone
  node scripts/replay-public-history.cjs --dry-run          # local rehearsal against ../simmetric-public
  node scripts/replay-public-history.cjs --confirm-publish  # OWNER ONLY: build, gate and PUSH

Replays the filtered dev commit history from ${FIRST_RELEASE_TAG} onward into the
public repo (studio-simos/simmetric), one gated public commit per dev commit.

Without --confirm-publish nothing is pushed and no public ref, tag or marker is
written. Unknown arguments are a hard error.

HART: publication is the owner's explicit gesture. The agent never runs
--confirm-publish, git push, sync-public-release.cjs or this script's publish mode.

--check          builds the filtered trees in a temporary repo, scans every
                 emitted tree and message, runs the full prepare-public-release
                 gates and prints the commit/skip/tag plan. Read-only.
--dry-run        clones ../simmetric-public locally (--shared, no checkout),
                 builds the same DAG on its origin/main tip, runs the gates and
                 gitleaks (when installed) and prints the exact fast-forward
                 push plan. Nothing is written to the public clone.
--confirm-publish requires a clean public clone, fetches origin main, reruns
                 every scan and gate (gitleaks is mandatory), fast-forwards
                 public main, mirrors the release tags and only then advances
                 the private marker.`;

// ── CLI contract ──────────────────────────────────────────────────────────

function parseArgs(argv) {
  const unknown = argv.filter((arg) => !KNOWN_ARGS.has(arg));
  if (unknown.length > 0) {
    throw new Error(`unknown argument(s): ${unknown.join(', ')} (see --help)`);
  }
  const opts = {
    help: argv.includes('--help'),
    check: argv.includes('--check'),
    dryRun: argv.includes('--dry-run'),
    confirmPublish: argv.includes('--confirm-publish'),
  };
  if (opts.confirmPublish && (opts.check || opts.dryRun)) {
    throw new Error('--confirm-publish cannot be combined with --check or --dry-run');
  }
  return opts;
}

/**
 * Which mode a parsed invocation runs in. Only 'publish' mutates the public
 * repo; no mode flag and --check both resolve to the read-only 'check'.
 */
function plan({ check, dryRun, confirmPublish }) {
  if (check) return 'check';
  if (dryRun) return 'dry-run';
  if (confirmPublish) return 'publish';
  return 'check';
}

// ── Git plumbing ─────────────────────────────────────────────────────────

function gitRaw(cwd, args, opts = {}) {
  return execFileSync('git', ['-C', cwd, ...args], { maxBuffer: MAX_BUFFER, ...opts });
}

function gitText(cwd, args, opts = {}) {
  return gitRaw(cwd, args, { encoding: 'utf8', ...opts });
}

function revParse(cwd, rev) {
  // Probes (tag existence, ancestry inputs) are expected to fail on missing
  // refs: capture stderr instead of forwarding git's fatal message.
  return gitText(cwd, ['rev-parse', rev], { stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function isAncestor(cwd, ancestor, descendant) {
  try {
    execFileSync('git', ['-C', cwd, 'merge-base', '--is-ancestor', ancestor, descendant], {
      stdio: 'ignore',
    });
    return true;
  } catch (err) {
    if (err.status === 1) return false;
    throw err;
  }
}

/** Parse `git ls-tree -r -z` into `{mode, type, oid, path}` entries. */
function readTreeEntries(cwd, treeish) {
  const buf = gitRaw(cwd, ['ls-tree', '-r', '-z', treeish]);
  return buf
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((record) => {
      const tab = record.indexOf('\t');
      const [mode, type, oid] = record.slice(0, tab).split(' ');
      return { mode, type, oid, path: record.slice(tab + 1) };
    });
}

/**
 * Read many blobs in one `git cat-file --batch` process.
 * @returns {Map<string, Buffer>} oid → content
 */
function batchReadBlobs(cwd, oids) {
  const result = new Map();
  if (oids.length === 0) return result;
  const out = gitRaw(cwd, ['cat-file', '--batch'], { input: oids.join('\n') + '\n' });
  let pos = 0;
  for (const oid of oids) {
    const nl = out.indexOf(0x0a, pos);
    if (nl < 0) throw new Error(`truncated cat-file output while reading ${oid}`);
    const header = out.subarray(pos, nl).toString('utf8');
    const parts = header.split(' ');
    if (parts.length < 2 || parts[1] === 'missing') {
      throw new Error(`missing git object ${oid}`);
    }
    const size = Number.parseInt(parts[2], 10);
    const start = nl + 1;
    result.set(oid, out.subarray(start, start + size));
    pos = start + size + 1; // skip the LF that follows the content
  }
  return result;
}

/**
 * Hash and write many blobs in one `git hash-object --stdin-paths` process.
 * @param {Array<{key: any, content: Buffer}>} items
 * @returns {Map<any, string>} key → oid
 */
function writeBlobBatch(cwd, items) {
  const result = new Map();
  if (items.length === 0) return result;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-replay-blobs-'));
  try {
    const files = [];
    for (let i = 0; i < items.length; i += 1) {
      const file = path.join(dir, String(i));
      fs.writeFileSync(file, items[i].content);
      files.push(file);
    }
    const out = gitText(cwd, ['hash-object', '-w', '--stdin-paths'], {
      input: files.join('\n') + '\n',
    });
    const oids = out.split('\n').filter(Boolean);
    for (let i = 0; i < items.length; i += 1) result.set(items[i].key, oids[i]);
    return result;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Build a tree object from `{mode, oid, path}` entries using a throwaway index.
 */
function buildTree(cwd, entries) {
  const indexFile = path.join(
    os.tmpdir(),
    `gsd-replay-index-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  );
  const env = { ...process.env, GIT_INDEX_FILE: indexFile };
  try {
    execFileSync('git', ['-C', cwd, 'read-tree', '--empty'], { env, stdio: 'ignore' });
    if (entries.length > 0) {
      const records = entries.map((entry) => `${entry.mode} ${entry.oid}\t${entry.path}\0`).join('');
      execFileSync('git', ['-C', cwd, 'update-index', '-z', '--index-info'], {
        env,
        input: records,
        maxBuffer: MAX_BUFFER,
      });
    }
    return gitText(cwd, ['write-tree'], { env }).trim();
  } finally {
    fs.rmSync(indexFile, { force: true });
  }
}

/** Read the raw identity lines and message of a commit object. */
function readRawCommit(cwd, sha) {
  const raw = gitText(cwd, ['cat-file', 'commit', sha]);
  const split = raw.indexOf('\n\n');
  if (split < 0) throw new Error(`malformed commit object ${sha}`);
  const headers = raw.slice(0, split).split('\n');
  const authorLine = headers.find((line) => line.startsWith('author '));
  const committerLine = headers.find((line) => line.startsWith('committer '));
  if (!authorLine || !committerLine) {
    throw new Error(`commit ${sha} is missing author/committer headers`);
  }
  return {
    authorLine: authorLine.slice('author '.length),
    committerLine: committerLine.slice('committer '.length),
    message: raw.slice(split + 2),
  };
}

/**
 * Write a commit object verbatim (tree, optional parent, the dev author and
 * committer lines, the raw message). Reconstructing the object instead of
 * using `git commit-tree` keeps the message and identities byte-for-byte and
 * makes a rerun deterministic.
 */
function writeRawCommit(cwd, { tree, parent, authorLine, committerLine, message }) {
  let content = `tree ${tree}\n`;
  if (parent) content += `parent ${parent}\n`;
  content += `author ${authorLine}\ncommitter ${committerLine}\n\n${message}`;
  return gitText(cwd, ['hash-object', '-t', 'commit', '-w', '--stdin'], { input: content }).trim();
}

// ── Per-commit publication tree ───────────────────────────────────────────

const TRANSFORMED_PATHS = new Set([
  '.gitignore',
  'package.json',
  'packages/server/package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
]);

function isTransformedPath(relPath) {
  return TRANSFORMED_PATHS.has(relPath);
}

/** Apply the publication content rules to one blob. */
function transformContent(relPath, raw) {
  const text = raw.toString('utf8');
  if (relPath === '.gitignore') {
    return Buffer.from(sanitizeGitignoreContent(text), 'utf8');
  }
  const { text: next, removed } = sanitizeManifestContent(relPath, text);
  return removed.length > 0 ? Buffer.from(next, 'utf8') : raw;
}

/**
 * Build the filtered public entry list for one dev tree.
 *
 * `prevState` maps path → {devOid, pubOid}. Untransformed content is reused
 * when its oid is unchanged (the target repo already holds the blob);
 * transformed paths are reused only when the DEV oid is unchanged, so the
 * transform is never skipped on first contact.
 */
function buildEntries({ devEntries, prevState, devRoot, targetRepo }) {
  const { kept } = selectTrackedPaths(devEntries.map((entry) => entry.path));
  const keptSet = new Set(kept);
  const keptEntries = devEntries.filter((entry) => keptSet.has(entry.path));

  for (const entry of keptEntries) {
    if (entry.mode === '160000' || entry.type !== 'blob') {
      throw new Error(
        `unsupported git entry ${entry.mode} ${entry.type} at ${entry.path} — submodules and non-blob entries cannot be replayed`,
      );
    }
  }

  const resolved = new Array(keptEntries.length);
  const pending = [];
  for (let i = 0; i < keptEntries.length; i += 1) {
    const entry = keptEntries[i];
    const prev = prevState.get(entry.path);
    if (isTransformedPath(entry.path)) {
      if (prev && prev.devOid === entry.oid) {
        resolved[i] = { ...entry, devOid: entry.oid, oid: prev.pubOid };
      } else {
        pending.push({ index: i, entry, transform: true });
      }
    } else if (prev && prev.pubOid === entry.oid) {
      resolved[i] = { ...entry, devOid: entry.oid, oid: entry.oid };
    } else {
      pending.push({ index: i, entry, transform: false });
    }
  }

  if (pending.length > 0) {
    const uniqueOids = [...new Set(pending.map((item) => item.entry.oid))];
    const blobs = batchReadBlobs(devRoot, uniqueOids);
    const items = pending.map((item) => {
      const raw = blobs.get(item.entry.oid);
      if (!raw) throw new Error(`missing blob ${item.entry.oid} at ${item.entry.path}`);
      return {
        key: item.index,
        content: item.transform ? transformContent(item.entry.path, raw) : raw,
      };
    });
    const written = writeBlobBatch(targetRepo, items);
    for (const item of pending) {
      resolved[item.index] = {
        ...item.entry,
        devOid: item.entry.oid,
        oid: written.get(item.index),
      };
    }
  }

  const state = new Map();
  for (const entry of resolved) {
    state.set(entry.path, { devOid: entry.devOid, pubOid: entry.oid });
  }
  return { entries: resolved, state };
}

/**
 * Build the public commit DAG for `commits` on top of `baseSha`.
 *
 * The first emitted commit is parented on the public base (the graft); every
 * later emitted commit is parented on the previous emitted commit. A commit
 * whose filtered tree equals the previous public tree is skipped.
 */
function buildReplay({ devRoot, targetRepo, commits, baseSha, baseEntries, baseTree }) {
  const baseState = new Map();
  for (const entry of baseEntries) baseState.set(entry.path, { pubOid: entry.oid });

  let state = baseState;
  let prevTree = baseTree;
  let prevPublicSha = baseSha;
  let previousScanned = null;
  let lastFilteredTree = baseTree;
  const emitted = [];
  const skipped = [];

  for (const devSha of commits) {
    const devTree = revParse(devRoot, `${devSha}^{tree}`);
    const devEntries = readTreeEntries(devRoot, devTree);
    const { entries, state: nextState } = buildEntries({
      devEntries,
      prevState: state,
      devRoot,
      targetRepo,
    });
    const tree = buildTree(targetRepo, entries);
    lastFilteredTree = tree;

    if (tree === prevTree) {
      skipped.push({ devSha, tree, reason: 'no public content' });
      state = nextState;
      continue;
    }

    const raw = readRawCommit(devRoot, devSha);
    const publicSha = writeRawCommit(targetRepo, {
      tree,
      parent: prevPublicSha,
      authorLine: raw.authorLine,
      committerLine: raw.committerLine,
      message: raw.message,
    });

    // First emitted commit: scan the whole tree (the graft diff against the
    // public tip may carry every unreplayed change). Later: changed blobs only.
    const changedEntries = entries.filter((entry) => {
      if (!previousScanned) return true;
      return previousScanned.get(entry.path) !== entry.oid;
    });

    emitted.push({
      devSha,
      publicSha,
      tree,
      entries: entries.map(({ mode, oid, path }) => ({ mode, oid, path })),
      changedEntries: changedEntries.map(({ mode, oid, path }) => ({ mode, oid, path })),
      message: raw.message,
      isFirst: previousScanned === null,
    });

    previousScanned = new Map(entries.map((entry) => [entry.path, entry.oid]));
    state = nextState;
    prevTree = tree;
    prevPublicSha = publicSha;
  }

  if (commits.length > 0 && lastFilteredTree !== prevTree) {
    throw new Error('final emitted tree does not match the filtered tree of HEAD');
  }

  return {
    emitted,
    skipped,
    baseTree,
    finalTree: prevTree,
    finalPublicSha: prevPublicSha,
  };
}

// ── Content scans ────────────────────────────────────────────────────────

function formatHits(hits) {
  return hits
    .slice(0, 40)
    .map(
      (hit) =>
        `  ${hit.commit} ${hit.path}:${hit.line} [${hit.name || hit.pattern}]`,
    )
    .join('\n');
}

function personalHits(entries, message, commit, targetRepo, messagePath = '<commit-message>') {
  const hits = [];
  const excluded = (relPath) =>
    PERSONAL_GREP_EXCLUDE.some((entry) => relPath === entry || relPath.endsWith('/' + entry));

  const scanText = (text, filePath) => {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      for (let p = 0; p < PERSONAL_PATTERNS.length; p += 1) {
        if (!lines[i].includes(PERSONAL_PATTERNS[p])) continue;
        if (isAttributionLine(lines[i])) continue;
        hits.push({
          commit,
          path: filePath,
          line: i + 1,
          pattern: `personal-data pattern #${p + 1}`,
        });
      }
    }
  };

  for (const entry of entries) {
    if (excluded(entry.path)) continue;
    const raw = gitRaw(targetRepo, ['cat-file', 'blob', entry.oid]);
    // Decode losslessly as latin1: the personal-data patterns are ASCII and
    // latin1 preserves those bytes inside a binary blob, so a NUL in the file
    // never makes the scan fail open.
    scanText(raw.toString('latin1'), entry.path);
  }
  // The commit message is republished verbatim: scan it as a synthetic path
  // with no file-level exclusion.
  scanText(message, messagePath);
  return hits;
}

function secretHits(entries, message, commit, targetRepo, messagePath = '<commit-message>') {
  const hits = [];
  for (const entry of entries) {
    const raw = gitRaw(targetRepo, ['cat-file', 'blob', entry.oid]);
    // latin1 preserves the ASCII credential bytes; allowBinary keeps a NUL in
    // the blob from skipping the scan (the pattern set is ASCII).
    for (const hit of scanContent(entry.path, raw.toString('latin1'), { allowBinary: true })) {
      // Never keep or print the matched secret value.
      hits.push({ commit, path: hit.file, line: hit.line, name: hit.name });
    }
  }
  for (const hit of scanContent(messagePath, message, { allowBinary: true })) {
    hits.push({ commit, path: hit.file, line: hit.line, name: hit.name });
  }
  return hits;
}

/**
 * Scan every emitted commit's changed tree content and its message. Throws
 * before any ref is updated, naming the commit and path but never the value.
 */
function runScans(replay, { targetRepo }) {
  const personal = [];
  const secrets = [];
  for (const commit of replay.emitted) {
    const label = commit.devSha.slice(0, 12);
    personal.push(...personalHits(commit.changedEntries, commit.message, label, targetRepo));
    secrets.push(...secretHits(commit.changedEntries, commit.message, label, targetRepo));
  }
  if (personal.length > 0) {
    throw new Error(`personal-data hit(s) — refusing to publish:\n${formatHits(personal)}`);
  }
  if (secrets.length > 0) {
    throw new Error(`credential-shaped hit(s) — refusing to publish:\n${formatHits(secrets)}`);
  }
}

// ── Marker ────────────────────────────────────────────────────────────────

const SHA_RE = /^[0-9a-f]{40}$/;

function readMarker(markerPath) {
  if (!fs.existsSync(markerPath)) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  } catch (err) {
    throw new Error(`unreadable public-release marker ${markerPath}: ${err.message}`);
  }
  const sha = data && data.published_dev_sha;
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) {
    throw new Error(`marker ${markerPath} is missing a valid 40-hex published_dev_sha`);
  }
  return data;
}

/** Atomically write the private marker (temp file + rename). */
function writeMarker(markerPath, data) {
  if (typeof data.published_dev_sha !== 'string' || !SHA_RE.test(data.published_dev_sha)) {
    throw new Error('writeMarker requires a 40-hex published_dev_sha');
  }
  if (typeof data.published_public_sha !== 'string' || !SHA_RE.test(data.published_public_sha)) {
    throw new Error('writeMarker requires a 40-hex published_public_sha');
  }
  const payload = {
    published_dev_sha: data.published_dev_sha,
    published_public_sha: data.published_public_sha,
    first_release: data.first_release,
    updated_at: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(markerPath), { recursive: true });
  const tmp = `${markerPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n');
  fs.renameSync(tmp, markerPath);
}

// ── Range resolution ──────────────────────────────────────────────────────

/**
 * Resolve `published_dev_sha..HEAD`, initialising at v0.38.0^ when the marker
 * is absent. Refuses a marker before the boundary (pre-v0.38.0 history) and a
 * start that is not an ancestor of HEAD (rewritten or detached history).
 */
function resolveRange({ devRoot, markerPath, firstReleaseTag }) {
  const tagCommit = revParse(devRoot, `${firstReleaseTag}^{commit}`);
  const floor = revParse(devRoot, `${tagCommit}^`);
  const marker = readMarker(markerPath);

  let start;
  let initialized = null;
  if (marker) {
    start = marker.published_dev_sha;
    if (!isAncestor(devRoot, floor, start)) {
      throw new Error(
        `marker ${start} precedes the ${firstReleaseTag} boundary ${floor}; refusing to replay pre-${firstReleaseTag} history`,
      );
    }
  } else {
    start = floor;
    initialized = `init:${firstReleaseTag}^`;
  }

  if (!isAncestor(devRoot, start, 'HEAD')) {
    throw new Error(
      `start ${start} is not an ancestor of HEAD — refusing to replay a rewritten or detached history`,
    );
  }

  const commits = gitText(devRoot, ['rev-list', '--reverse', '--topo-order', `${start}..HEAD`])
    .split('\n')
    .filter(Boolean);

  return { start, floor, tagCommit, commits, marker, initialized };
}

// ── Release tags ──────────────────────────────────────────────────────────

function readTagObject(cwd, name) {
  const ref = `refs/tags/${name}`;
  const type = gitText(cwd, ['cat-file', '-t', ref]).trim();
  if (type !== 'tag') {
    throw new Error(`release tag ${name} is not annotated — refusing to mirror a lightweight tag`);
  }
  return gitText(cwd, ['cat-file', 'tag', ref]);
}

function tagMessage(raw) {
  const split = raw.indexOf('\n\n');
  return split >= 0 ? raw.slice(split + 2) : '';
}

/**
 * Plan the release tags whose commit is in the replayed range. A tag on a
 * skipped (no-public-content) commit aborts; an existing public tag on a
 * different commit aborts as drift; a missing tag is planned.
 */
function resolveReleaseTags({ devRoot, publicDir, commits, devToPublic }) {
  const inRange = new Set(commits);
  const names = gitText(devRoot, ['tag', '-l', 'v*']).split('\n').filter(Boolean);
  const planned = [];
  for (const name of names) {
    const commit = revParse(devRoot, `${name}^{commit}`);
    if (!inRange.has(commit)) continue;
    const mapped = devToPublic.get(commit);
    if (!mapped) {
      throw new Error(
        `release tag ${name} points to ${commit}, whose filtered tree has no public content — refusing to replay an untagged release`,
      );
    }
    const raw = readTagObject(devRoot, name);
    const message = tagMessage(raw);
    // The annotated message is republished verbatim. Scan only the message
    // body: the tagger identity line is preserved by design (every existing
    // public snapshot commit/tag already carries the maintainer identity, so
    // scanning it would abort every mirror).
    const tagLabel = `<tag:${name}>`;
    const tagMessagePath = `${tagLabel}:message`;
    const personal = personalHits([], message, tagLabel, devRoot, tagMessagePath);
    if (personal.length > 0) {
      throw new Error(
        `personal-data hit(s) in release tag ${name} — refusing to mirror:\n${formatHits(personal)}`,
      );
    }
    const secrets = secretHits([], message, tagLabel, devRoot, tagMessagePath);
    if (secrets.length > 0) {
      throw new Error(
        `credential-shaped hit(s) in release tag ${name} — refusing to mirror:\n${formatHits(secrets)}`,
      );
    }
    let exists = false;
    if (publicDir) {
      let publicSha = null;
      try {
        publicSha = revParse(publicDir, `refs/tags/${name}^{commit}`);
      } catch {
        publicSha = null;
      }
      if (publicSha && publicSha !== mapped) {
        throw new Error(
          `public tag ${name} already points to ${publicSha}, expected ${mapped} — tag drift, refusing to move it`,
        );
      }
      exists = publicSha === mapped;
    }
    planned.push({ name, devSha: commit, publicSha: mapped, message, exists });
  }
  return planned;
}

/**
 * Create the mirrored annotated tag by rewriting only the `object` line of the
 * dev tag object, so the tagger and the annotated message are preserved.
 */
function createMirroredTag(devRoot, publicDir, { name, publicSha }) {
  const raw = readTagObject(devRoot, name);
  if (!raw.startsWith('object ')) throw new Error(`malformed tag object for ${name}`);
  const newline = raw.indexOf('\n');
  const content = `object ${publicSha}` + raw.slice(newline);
  const tagSha = gitText(publicDir, ['hash-object', '-t', 'tag', '-w', '--stdin'], {
    input: content,
  }).trim();
  execFileSync('git', ['-C', publicDir, 'update-ref', `refs/tags/${name}`, tagSha], {
    stdio: 'inherit',
  });
  return tagSha;
}

/** Build the exact push plan. No force flag, no '+' refspec, no dev-remote push. */
function buildPublishPlan({ publicDir, baseSha, lastPublicSha, tags }) {
  const commands = [];
  if (lastPublicSha !== baseSha) {
    commands.push(`git -C ${publicDir} push origin main`);
  }
  for (const tag of tags) {
    if (!tag.exists) commands.push(`git -C ${publicDir} push origin refs/tags/${tag.name}`);
  }
  for (const command of commands) {
    if (/--force|\s-f(\s|$)|\s\+[^\s]*:/.test(command)) {
      throw new Error(`refusing to build an unsafe push plan: ${command}`);
    }
  }
  return commands;
}

// ── Gitleaks ──────────────────────────────────────────────────────────────

function gitleaksAvailable() {
  try {
    execFileSync('gitleaks', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function runGitleaks({ repoDir, baseSha, lastPublicSha, required }) {
  if (lastPublicSha === baseSha) return { ran: false, reason: 'no new public commits' };
  if (!gitleaksAvailable()) {
    if (required) {
      throw new Error(
        'gitleaks is not installed — --confirm-publish refuses to publish without the new-history scan',
      );
    }
    return { ran: false, reason: 'gitleaks not installed (skipped in dry-run)' };
  }
  try {
    execFileSync(
      'gitleaks',
      [
        'git',
        '--config',
        GITLEAKS_CONFIG,
        '--redact',
        '-v',
        `--log-opts=${baseSha}..${lastPublicSha}`,
        repoDir,
      ],
      { stdio: 'inherit' },
    );
  } catch (err) {
    throw new Error(
      `gitleaks reported findings or failed on ${baseSha.slice(0, 12)}..${lastPublicSha.slice(0, 12)} (exit ${err.status})`,
    );
  }
  return { ran: true };
}

// ── Export + gates ────────────────────────────────────────────────────────

function exportTree({ repoDir, commit, dest }) {
  fs.mkdirSync(dest, { recursive: true });
  const tarFile = path.join(
    os.tmpdir(),
    `gsd-replay-export-${process.pid}-${Date.now()}.tar`,
  );
  try {
    execFileSync(
      'git',
      ['-C', repoDir, 'archive', '--format=tar', '--output', tarFile, commit],
      { stdio: 'ignore' },
    );
    execFileSync('tar', ['-xf', tarFile, '-C', dest]);
  } finally {
    fs.rmSync(tarFile, { force: true });
  }
}

function runFinalGates({ repoDir, commit, workDir }) {
  exportTree({ repoDir, commit, dest: workDir });
  const failures = runGates(workDir);
  if (failures.length > 0) {
    throw new Error(`prepare-public-release gates failed on the final tree:\n${failures.join('\n')}`);
  }
}

// ── Public clone helpers ──────────────────────────────────────────────────

function assertPublicClone() {
  if (!fs.existsSync(path.join(PUBLIC_CLONE, '.git'))) {
    throw new Error(`public clone not found at ${PUBLIC_CLONE} — clone studio-simos/simmetric there first`);
  }
  const url = gitText(PUBLIC_CLONE, ['remote', 'get-url', 'origin']).trim();
  if (!PUBLIC_ORIGIN_RE.test(url)) {
    throw new Error(`unexpected origin in ${PUBLIC_CLONE}: ${url}`);
  }
}

function createTempBareRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-replay-repo-'));
  execFileSync('git', ['init', '--bare', '-q', dir], { stdio: 'ignore' });
  return dir;
}

/**
 * A missing marker means the next replay starts at v0.38.0^. That is only safe
 * while the public tip is still the last snapshot commit: if it is not, a
 * previous `--confirm-publish` may have moved main and failed before writing
 * the marker. Fail closed rather than replay the range a second time on the
 * advanced tip (which would transiently revert the tree).
 */
function assertSnapshotTipIfMarkerAbsent({ repoDir, tip, marker }) {
  if (marker) return;
  const subject = gitText(repoDir, ['show', '-s', '--format=%s', tip]);
  if (!isSnapshotTip(subject)) {
    throw new Error(
      'marker absent but public main is not a snapshot tip — possible interrupted replay; inspect and write the marker manually',
    );
  }
}

/**
 * Execute the publication pushes in the recovery-safe order: push public
 * main, advance the private marker, then push each mirrored tag.
 *
 * Main is public once its push succeeds, so the marker must advance before the
 * tag pushes: if a tag push fails, the rerun starts from the marker instead of
 * replaying v0.38.0^ onto the already-advanced tip. The callbacks are injected
 * so the ordering is testable without a real push.
 */
function runPushSequence({ pushMain, advanceMarker, pushTag, tags }) {
  try {
    pushMain();
  } catch (err) {
    return { stage: 'main', ok: false, error: err, failed: null, remaining: tags };
  }
  advanceMarker();
  for (let i = 0; i < tags.length; i += 1) {
    try {
      pushTag(tags[i]);
    } catch (err) {
      return { stage: 'tag', ok: false, error: err, failed: tags[i], remaining: tags.slice(i) };
    }
  }
  return { stage: 'done', ok: true, error: null, failed: null, remaining: [] };
}

// ── Reporting ─────────────────────────────────────────────────────────────

function firstLine(message) {
  return (message.split('\n')[0] || '').slice(0, 90);
}

function printReplaySummary({ mode, resolved, replay, tags, targetLabel, gitleaks }) {
  console.log(`${TOOL} mode: ${mode}`);
  console.log(`${TOOL} range: ${resolved.start}..HEAD (${resolved.commits.length} dev commit(s))`);
  if (resolved.initialized) {
    console.log(
      `${TOOL} marker absent — initialised at ${resolved.initialized}; ${FIRST_RELEASE_TAG} is the first replayed public commit`,
    );
  }
  console.log(`${TOOL} public base: ${targetLabel}`);
  console.log(`${TOOL} emitted ${replay.emitted.length} public commit(s), skipped ${replay.skipped.length}:`);
  for (const commit of replay.emitted) {
    console.log(`  ${commit.devSha.slice(0, 12)} -> ${commit.publicSha.slice(0, 12)}  ${firstLine(commit.message)}`);
  }
  for (const commit of replay.skipped) {
    console.log(`  ${commit.devSha.slice(0, 12)} -> skipped (${commit.reason})`);
  }
  if (replay.emitted.length > 0) {
    console.log(`${TOOL} final public commit ${replay.finalPublicSha} (${replay.emitted[0].entries.length} files on the first commit)`);
  }
  if (tags.length > 0) {
    console.log(`${TOOL} release tags to mirror:`);
    for (const tag of tags) {
      const state = tag.exists ? 'already on the mapped commit' : 'planned';
      console.log(`  ${tag.name} ${tag.devSha.slice(0, 12)} -> ${tag.publicSha.slice(0, 12)} (${state})`);
    }
  } else {
    console.log(`${TOOL} no release tag in the replayed range needs mirroring`);
  }
  if (gitleaks) {
    console.log(`${TOOL} gitleaks: ${gitleaks.ran ? 'clean on the new range' : gitleaks.reason}`);
  }
}

// ── Modes ──────────────────────────────────────────────────────────────────

/** Offline preflight: build in a temporary bare repo. No public clone, no marker. */
function runCheck({ resolved }) {
  const repo = createTempBareRepo();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-replay-work-'));
  try {
    // Offline baseline: the filtered tree of the commit the range starts from.
    const startTree = revParse(DEV_ROOT, `${resolved.start}^{tree}`);
    const startEntries = readTreeEntries(DEV_ROOT, startTree);
    const { entries: baseEntries } = buildEntries({
      devEntries: startEntries,
      prevState: new Map(),
      devRoot: DEV_ROOT,
      targetRepo: repo,
    });
    const baseTree = buildTree(repo, baseEntries);
    const startRaw = readRawCommit(DEV_ROOT, resolved.start);
    const baseSha = writeRawCommit(repo, {
      tree: baseTree,
      parent: null,
      authorLine: startRaw.authorLine,
      committerLine: startRaw.committerLine,
      message: 'public replay offline baseline\n',
    });

    const replay = buildReplay({
      devRoot: DEV_ROOT,
      targetRepo: repo,
      commits: resolved.commits,
      baseSha,
      baseEntries,
      baseTree,
    });
    runScans(replay, { targetRepo: repo });
    if (replay.emitted.length > 0) {
      runFinalGates({ repoDir: repo, commit: replay.finalPublicSha, workDir: work });
    }

    const tags = resolveReleaseTags({
      devRoot: DEV_ROOT,
      publicDir: null,
      commits: resolved.commits,
      devToPublic: new Map(replay.emitted.map((commit) => [commit.devSha, commit.publicSha])),
    });

    printReplaySummary({
      mode: 'check',
      resolved,
      replay,
      tags,
      targetLabel: `offline baseline ${baseSha.slice(0, 12)} (the authoritative base is the public tip in --dry-run/--confirm-publish)`,
    });
    console.log(`${TOOL} check OK — gates passed, scans clean, no public clone touched, no marker written.`);
    return 0;
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Local rehearsal against a --shared clone of ../simmetric-public. Read-only. */
function runDryRun({ resolved }) {
  assertPublicClone();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-replay-public-'));
  const clone = path.join(tmp, 'public');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-replay-work-'));
  try {
    execFileSync('git', ['clone', '--shared', '--no-checkout', '-q', PUBLIC_CLONE, clone], {
      stdio: 'ignore',
    });
    const baseSha = revParse(clone, 'origin/main');
    assertSnapshotTipIfMarkerAbsent({ repoDir: clone, tip: baseSha, marker: resolved.marker });
    const baseTree = revParse(clone, `${baseSha}^{tree}`);
    const baseEntries = readTreeEntries(clone, baseTree);

    const replay = buildReplay({
      devRoot: DEV_ROOT,
      targetRepo: clone,
      commits: resolved.commits,
      baseSha,
      baseEntries,
      baseTree,
    });
    runScans(replay, { targetRepo: clone });

    if (replay.emitted.length > 0) {
      runFinalGates({ repoDir: clone, commit: replay.finalPublicSha, workDir: work });
      if (!isAncestor(clone, baseSha, replay.finalPublicSha)) {
        throw new Error(`not a fast-forward: ${baseSha} is not an ancestor of ${replay.finalPublicSha}`);
      }
    }

    const tags = resolveReleaseTags({
      devRoot: DEV_ROOT,
      publicDir: clone,
      commits: resolved.commits,
      devToPublic: new Map(replay.emitted.map((commit) => [commit.devSha, commit.publicSha])),
    });
    const gitleaks = runGitleaks({
      repoDir: clone,
      baseSha,
      lastPublicSha: replay.finalPublicSha,
      required: false,
    });
    const pushPlan = buildPublishPlan({
      publicDir: PUBLIC_CLONE,
      baseSha,
      lastPublicSha: replay.finalPublicSha,
      tags,
    });

    printReplaySummary({
      mode: 'dry-run',
      resolved,
      replay,
      tags,
      targetLabel: `${baseSha} (../simmetric-public origin/main)`,
      gitleaks,
    });
    if (replay.emitted.length > 0) {
      console.log(`${TOOL} fast-forward asserted: ${baseSha.slice(0, 12)} is an ancestor of ${replay.finalPublicSha.slice(0, 12)}`);
    }
    console.log(`${TOOL} publish plan (owner-only, not executed):`);
    for (const command of pushPlan) console.log(`  ${command}`);
    if (pushPlan.length === 0) console.log('  (nothing to push)');
    console.log(`${TOOL} dry-run OK — no public ref, tag or marker was written.`);
    return 0;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Owner-only publication: the only mode that mutates the public clone/pushes. */
function runPublish({ resolved }) {
  assertPublicClone();

  const status = gitText(PUBLIC_CLONE, ['status', '--porcelain']).trim();
  if (status) {
    throw new Error(`public clone ${PUBLIC_CLONE} is not clean — commit or discard its changes first:\n${status}`);
  }
  const branch = gitText(PUBLIC_CLONE, ['symbolic-ref', '--short', 'HEAD']).trim();
  if (branch !== 'main') {
    throw new Error(`public clone is on '${branch}', expected 'main'`);
  }

  // The only named-remote fetch in the script, and only in publish mode.
  execFileSync('git', ['-C', PUBLIC_CLONE, 'fetch', '--quiet', 'origin', 'main'], {
    stdio: 'inherit',
  });
  const tip = revParse(PUBLIC_CLONE, 'origin/main');
  const head = revParse(PUBLIC_CLONE, 'HEAD');
  if (head !== tip) {
    throw new Error(`public main ${head} is not at origin/main ${tip} — fast-forward or reset it manually first`);
  }

  const marker = readMarker(MARKER_PATH);
  if (marker && marker.published_public_sha && marker.published_public_sha !== tip) {
    throw new Error(`public drift: marker records ${marker.published_public_sha}, origin/main is ${tip}`);
  }
  assertSnapshotTipIfMarkerAbsent({ repoDir: PUBLIC_CLONE, tip, marker });

  const baseTree = revParse(PUBLIC_CLONE, `${tip}^{tree}`);
  const baseEntries = readTreeEntries(PUBLIC_CLONE, baseTree);
  const replay = buildReplay({
    devRoot: DEV_ROOT,
    targetRepo: PUBLIC_CLONE,
    commits: resolved.commits,
    baseSha: tip,
    baseEntries,
    baseTree,
  });
  runScans(replay, { targetRepo: PUBLIC_CLONE });

  if (replay.emitted.length === 0) {
    console.log(`${TOOL} no public content to publish — nothing to commit, no marker written.`);
    return 0;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gsd-replay-work-'));
  try {
    runFinalGates({ repoDir: PUBLIC_CLONE, commit: replay.finalPublicSha, workDir: work });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (!isAncestor(PUBLIC_CLONE, tip, replay.finalPublicSha)) {
    throw new Error(`not a fast-forward: ${tip} is not an ancestor of ${replay.finalPublicSha}`);
  }

  const tags = resolveReleaseTags({
    devRoot: DEV_ROOT,
    publicDir: PUBLIC_CLONE,
    commits: resolved.commits,
    devToPublic: new Map(replay.emitted.map((commit) => [commit.devSha, commit.publicSha])),
  });
  const gitleaks = runGitleaks({
    repoDir: PUBLIC_CLONE,
    baseSha: tip,
    lastPublicSha: replay.finalPublicSha,
    required: true,
  });

  const pushPlan = buildPublishPlan({
    publicDir: PUBLIC_CLONE,
    baseSha: tip,
    lastPublicSha: replay.finalPublicSha,
    tags,
  });
  console.log(`${TOOL} push plan (executed below, main before tags):`);
  for (const command of pushPlan) console.log(`  ${command}`);
  printReplaySummary({
    mode: 'publish',
    resolved,
    replay,
    tags,
    targetLabel: `${tip} (../simmetric-public origin/main)`,
    gitleaks,
  });

  // Fast-forward the public worktree and local main (never a reset/force).
  execFileSync('git', ['-C', PUBLIC_CLONE, 'merge', '--ff-only', '--quiet', replay.finalPublicSha], {
    stdio: 'inherit',
  });

  // Create the mirrored tags locally, then push main, advance the marker and
  // only then push each tag. A tag-push failure therefore leaves a marker that
  // records the advanced main, so a rerun cannot replay v0.38.0^ on top of it.
  const newTags = tags.filter((tag) => !tag.exists);
  for (const tag of newTags) createMirroredTag(DEV_ROOT, PUBLIC_CLONE, tag);

  const last = replay.emitted[replay.emitted.length - 1];
  const sequence = runPushSequence({
    pushMain: () =>
      execFileSync('git', ['-C', PUBLIC_CLONE, 'push', 'origin', 'main'], { stdio: 'inherit' }),
    advanceMarker: () =>
      writeMarker(MARKER_PATH, {
        published_dev_sha: last.devSha,
        published_public_sha: replay.finalPublicSha,
        first_release: FIRST_RELEASE_TAG,
      }),
    pushTag: (tag) =>
      execFileSync('git', ['-C', PUBLIC_CLONE, 'push', 'origin', `refs/tags/${tag.name}`], {
        stdio: 'inherit',
      }),
    tags: newTags,
  });

  if (!sequence.ok && sequence.stage === 'main') {
    console.error(
      `${TOOL} push of public main failed (exit ${sequence.error.status}). No tag was pushed and the private marker was NOT advanced.`,
    );
    return 1;
  }
  if (!sequence.ok) {
    console.error(
      `${TOOL} public main is pushed and the private marker already records it (${replay.finalPublicSha}).`,
    );
    console.error(`${TOOL} finish the remaining tag push(es) by hand:`);
    for (const tag of sequence.remaining) {
      console.error(`  git -C ${PUBLIC_CLONE} push origin refs/tags/${tag.name}`);
    }
    return 1;
  }

  console.log(`${TOOL} published ${replay.emitted.length} commit(s); marker advanced to ${last.devSha} / ${replay.finalPublicSha}`);
  console.log(`${TOOL} publish OK — public main is a fast-forward of ${tip.slice(0, 12)}`);
  return 0;
}

// ── Entry point ────────────────────────────────────────────────────────────

function main(opts) {
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  const mode = plan(opts);
  const resolved = resolveRange({
    devRoot: DEV_ROOT,
    markerPath: MARKER_PATH,
    firstReleaseTag: FIRST_RELEASE_TAG,
  });

  console.log(
    `${TOOL} mode=${mode} start=${resolved.start.slice(0, 12)} floor=${resolved.floor.slice(0, 12)} commits=${resolved.commits.length}`,
  );
  if (resolved.initialized) {
    console.log(`${TOOL} marker absent — ${resolved.initialized}`);
  }
  if (resolved.commits.length === 0) {
    console.log(`${TOOL} no dev commits after ${resolved.start.slice(0, 12)} — public history is up to date (no marker written)`);
    return 0;
  }

  if (mode === 'check') return runCheck({ resolved });
  if (mode === 'dry-run') return runDryRun({ resolved });
  return runPublish({ resolved });
}

if (require.main === module) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`${TOOL} ${err.message}`);
    process.exit(2);
  }
  try {
    process.exit(main(opts));
  } catch (err) {
    console.error(`${TOOL} ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  parseArgs,
  plan,
  resolveRange,
  readMarker,
  writeMarker,
  buildReplay,
  resolveReleaseTags,
  createMirroredTag,
  buildPublishPlan,
  runScans,
  isSnapshotTip,
  runPushSequence,
  USAGE,
  FIRST_RELEASE_TAG,
};
