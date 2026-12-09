#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Self-test for scripts/replay-public-history.cjs.
 *
 * The replay republishes the dev history into the PUBLIC repo, so every
 * invariant below is a publication-safety pin:
 *   (1) only --confirm-publish can mutate; unknown args fail closed;
 *   (2) the range initialises at v0.38.0^ and refuses pre-boundary rewrites;
 *   (3) per-commit trees apply the prepare-public-release rules and keep
 *       executable/symlink modes;
 *   (4) the first emitted commit is grafted onto the public tip (fast-forward)
 *       and no-public-content commits are skipped;
 *   (5) personal-data and credential hits abort before any ref moves;
 *   (6) release tags map onto the public commits, drift aborts;
 *   (7) the private marker round-trips atomically;
 *   (8) the CLI guard spawns behave (--help exits 0, unknown args exit 2).
 */

const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const {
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
} = require('./replay-public-history.cjs');
const {
  PRIVATE_LINK_PACKAGES,
  PERSONAL_PATTERNS,
} = require('./prepare-public-release.cjs');

const SCRIPT = path.join(__dirname, 'replay-public-history.cjs');
const ENTERPRISE = PRIVATE_LINK_PACKAGES.find((name) => name.includes('enterprise'));
const SAAS = PRIVATE_LINK_PACKAGES.find((name) => name.includes('saas'));

// Every temp dir is removed on exit.
const tempDirs = [];
function makeTmp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function git(dir, args, opts = {}) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', ...opts });
}

function initRepo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' });
  git(dir, ['config', 'user.name', 'Test Maintainer']);
  git(dir, ['config', 'user.email', 'test@example.invalid']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

function write(dir, rel, content) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function commitAll(dir, message) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']).trim();
}

function commitFiles(dir, files, message) {
  for (const [rel, content] of Object.entries(files)) write(dir, rel, content);
  return commitAll(dir, message);
}

function treeEntries(dir, rev) {
  const out = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '-z', rev]);
  return out
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map((record) => {
      const tab = record.indexOf('\t');
      const [mode, type, oid] = record.slice(0, tab).split(' ');
      return { mode, type, oid, path: record.slice(tab + 1) };
    });
}

function show(dir, rev, rel) {
  return git(dir, ['show', `${rev}:${rel}`]);
}

function commitTree(dir, rev) {
  return git(dir, ['rev-parse', `${rev}^{tree}`]).trim();
}

function baseOf(pub) {
  const sha = git(pub, ['rev-parse', 'HEAD']).trim();
  return { sha, tree: commitTree(pub, sha), entries: treeEntries(pub, sha) };
}

// ── (1) argument parsing and mode planning ────────────────────────────────
{
  assert.throws(() => parseArgs(['--bogus']), /unknown argument/);
  assert.throws(() => parseArgs(['--confirm-publish', '--check']), /cannot be combined/);
  assert.throws(() => parseArgs(['--confirm-publish', '--dry-run']), /cannot be combined/);
  assert.strictEqual(parseArgs(['--help']).help, true, '--help is parsed as help');
  assert.strictEqual(plan({}), 'check', 'no flag is read-only');
  assert.strictEqual(plan({ check: true }), 'check');
  assert.strictEqual(plan({ dryRun: true }), 'dry-run');
  assert.strictEqual(plan({ confirmPublish: true }), 'publish');
  assert.notStrictEqual(plan({ dryRun: true }), 'publish');
  console.log('PASS (1) argument parsing and mode planning');
}

// ── (2) range resolution and marker boundaries ───────────────────────────
{
  const dev = initRepo(makeTmp('gsd-replay-dev-'));
  const Z = commitFiles(dev, { 'z.txt': 'z\n' }, 'pre-boundary');
  const A = commitFiles(dev, { 'a.txt': '1\n' }, 'boundary parent');
  const B = commitFiles(dev, { 'b.txt': 'b\n' }, 'v0.38.0 release');
  git(dev, ['tag', '-a', 'v0.38.0', '-m', 'v0.38.0 release', B]);
  const C = commitFiles(dev, { 'c.txt': 'c\n' }, 'after release');
  const marker = path.join(dev, '.planning', 'public-release-marker.json');
  const query = () => resolveRange({ devRoot: dev, markerPath: marker, firstReleaseTag: 'v0.38.0' });

  const absent = query();
  assert.strictEqual(absent.start, A, 'marker absence starts at v0.38.0^');
  assert.strictEqual(absent.initialized, 'init:v0.38.0^', 'initialisation is reported');
  assert.deepStrictEqual(absent.commits, [B, C], 'v0.38.0 is the first replayed commit');
  assert.strictEqual(absent.floor, A);

  writeMarker(marker, { published_dev_sha: A, published_public_sha: A, first_release: 'v0.38.0' });
  assert.deepStrictEqual(query().commits, [B, C], 'a marker at the floor is accepted');

  writeMarker(marker, { published_dev_sha: C, published_public_sha: C, first_release: 'v0.38.0' });
  assert.deepStrictEqual(query().commits, [], 'a marker at HEAD is a clean no-op');

  writeMarker(marker, { published_dev_sha: Z, published_public_sha: Z, first_release: 'v0.38.0' });
  assert.throws(query, /precedes the v0\.38\.0 boundary/, 'a pre-boundary marker is refused');

  git(dev, ['branch', 'side', A]);
  git(dev, ['checkout', '-q', 'side']);
  const D = commitFiles(dev, { 'side.txt': 'd\n' }, 'side commit');
  git(dev, ['checkout', '-q', 'main']);
  writeMarker(marker, { published_dev_sha: D, published_public_sha: D, first_release: 'v0.38.0' });
  assert.throws(query, /not an ancestor of HEAD/, 'a non-ancestor marker is refused');
  console.log('PASS (2) range resolution and marker boundaries');
}

// ── (3) per-commit transforms and mode preservation ──────────────────────
{
  const dev = initRepo(makeTmp('gsd-replay-dev-'));
  const pub = initRepo(makeTmp('gsd-replay-pub-'));
  commitAll(pub, 'empty public base');
  const base = baseOf(pub);

  const rootPkg = JSON.stringify(
    { dependencies: { [ENTERPRISE]: 'link:../simmetric-enterprise', dotenv: '^18.0.10' } },
    null,
    2,
  ) + '\n';
  const serverPkg = JSON.stringify(
    { dependencies: { [SAAS]: 'link:../../../simmetric-saas', '@simmetric-chat/shared': 'workspace:*' } },
    null,
    2,
  ) + '\n';
  const workspace = [
    'packages:',
    '  - "packages/*"',
    'overrides:',
    '  minimatch@10.2.6: 11.0.9',
    `  '${ENTERPRISE}': link:../simmetric-enterprise`,
    `  '${SAAS}': link:../simmetric-saas`,
    '',
  ].join('\n');
  const lockfile = [
    'overrides:',
    `  '${SAAS}': link:../simmetric-saas`,
    "  '@simmetric-chat/shared':",
    '    specifier: workspace:*',
    '    version: link:../shared',
    '',
  ].join('\n');

  commitFiles(dev, {
    'package.json': rootPkg,
    'packages/server/package.json': serverPkg,
    'pnpm-workspace.yaml': workspace,
    'pnpm-lock.yaml': lockfile,
    '.gitignore': ['node_modules/', 'license-tools/', '.planning', '.planning/graphs/', 'dist/', ''].join('\n'),
    '.planning/private.md': 'private\n',
    '.claude/settings.json': '{}\n',
    'storage/blob.bin': 'x',
    'graphify-out/g.json': '{}\n',
    'src-tauri/tauri.conf.json': '{}\n',
    'src-tauri/src/lib.rs': '// source\n',
    'src-tauri/target/debug/artifact': 'x',
    'src-tauri/binaries/node': 'x',
    'src-tauri/runtime/server/index.js': 'x',
    'dist/out.js': 'x',
    '.env.local': 'LOCAL_ONLY=1\n',
    '.env.example': 'PORT=3000\n',
    'packages/server/.env.test': 'DATABASE_URL=test\n',
    'README.md': '# readme\n',
    'bin/run.sh': '#!/bin/sh\necho hi\n',
  }, 'public tree');
  const bin = path.join(dev, 'bin/run.sh');
  fs.chmodSync(bin, 0o755);
  fs.symlinkSync('README.md', path.join(dev, 'readme-link'));
  const commit = commitAll(dev, 'modes');

  const replay = buildReplay({
    devRoot: dev,
    targetRepo: pub,
    commits: [commit],
    baseSha: base.sha,
    baseEntries: base.entries,
    baseTree: base.tree,
  });
  assert.strictEqual(replay.emitted.length, 1, 'one public commit is emitted');
  const entries = treeEntries(pub, replay.emitted[0].publicSha);
  const paths = entries.map((entry) => entry.path);

  for (const privatePath of [
    '.planning/private.md',
    '.claude/settings.json',
    'storage/blob.bin',
    'graphify-out/g.json',
    'src-tauri/target/debug/artifact',
    'src-tauri/binaries/node',
    'src-tauri/runtime/server/index.js',
    'dist/out.js',
    '.env.local',
  ]) {
    assert.ok(!paths.includes(privatePath), `${privatePath} must be excluded`);
  }
  assert.ok(paths.includes('.env.example'), 'root .env.example is kept');
  assert.ok(paths.includes('packages/server/.env.test'), 'server .env.test is kept');
  assert.ok(paths.includes('src-tauri/tauri.conf.json'), 'desktop source is published (TAURI-05)');
  assert.ok(paths.includes('src-tauri/src/lib.rs'), 'desktop Rust source is published (TAURI-05)');
  assert.ok(paths.includes('README.md'), 'ordinary files are kept');

  assert.strictEqual(entries.find((entry) => entry.path === 'bin/run.sh').mode, '100755', 'executable mode preserved');
  assert.strictEqual(entries.find((entry) => entry.path === 'readme-link').mode, '120000', 'symlink mode preserved');

  const publicSha = replay.emitted[0].publicSha;
  const pkg = show(pub, publicSha, 'package.json');
  assert.ok(!pkg.includes(ENTERPRISE), 'root private link stripped');
  assert.ok(pkg.includes('dotenv'), 'unrelated root dep kept');
  const server = show(pub, publicSha, 'packages/server/package.json');
  assert.ok(!server.includes(SAAS), 'server private link stripped');
  assert.ok(server.includes('workspace:*'), 'workspace dep kept');

  const publicIgnore = show(pub, publicSha, '.gitignore');
  assert.doesNotMatch(publicIgnore, /license-tools/, 'published .gitignore drops license-tools');
  assert.doesNotMatch(publicIgnore, /\.planning/, 'published .gitignore drops .planning');
  assert.match(publicIgnore, /node_modules\//, 'unrelated ignore lines kept');

  const publicWorkspace = show(pub, publicSha, 'pnpm-workspace.yaml');
  assert.ok(!publicWorkspace.includes(ENTERPRISE), 'workspace private link stripped');
  assert.match(publicWorkspace, /minimatch@10\.2\.6/, 'unrelated override kept');
  const publicLockfile = show(pub, publicSha, 'pnpm-lock.yaml');
  assert.ok(!publicLockfile.includes(SAAS), 'lockfile private link stripped');
  assert.match(publicLockfile, /workspace:\*/, 'workspace specifier kept');

  assert.strictEqual(
    replay.emitted[0].changedEntries.length,
    entries.length,
    'the first emitted commit scans its whole tree',
  );
  console.log('PASS (3) per-commit transforms, exclusions and mode preservation');
}

// ── (4) graft, skip and fast-forward plan ─────────────────────────────────
{
  const pub = initRepo(makeTmp('gsd-replay-pub-'));
  commitFiles(pub, { 'a.txt': '1\n' }, 'public base');
  const publicBase = baseOf(pub);

  const dev = initRepo(makeTmp('gsd-replay-dev-'));
  commitFiles(dev, { 'a.txt': '1\n' }, 'pre');
  const privateOnly = commitFiles(dev, { '.planning/x.md': 'x\n' }, 'private only');
  const publicChange = commitFiles(dev, { 'a.txt': '2\n' }, 'public change');

  const replay = buildReplay({
    devRoot: dev,
    targetRepo: pub,
    commits: [privateOnly, publicChange],
    baseSha: publicBase.sha,
    baseEntries: publicBase.entries,
    baseTree: publicBase.tree,
  });

  assert.strictEqual(replay.emitted.length, 1, 'the private-only commit is skipped');
  assert.strictEqual(replay.skipped[0].devSha, privateOnly, 'skip is reported');
  assert.strictEqual(replay.emitted[0].devSha, publicChange);

  const parentLine = git(pub, ['rev-list', '--parents', '-n', '1', replay.finalPublicSha]).trim().split(' ');
  assert.deepStrictEqual(parentLine, [replay.finalPublicSha, publicBase.sha], 'the graft parent is the public tip');
  execFileSync('git', ['-C', pub, 'merge-base', '--is-ancestor', publicBase.sha, replay.finalPublicSha]);
  assert.strictEqual(show(pub, replay.finalPublicSha, 'a.txt'), '2\n', 'final tree matches the filtered dev HEAD');

  const pushPlan = buildPublishPlan({
    publicDir: pub,
    baseSha: publicBase.sha,
    lastPublicSha: replay.finalPublicSha,
    tags: [],
  });
  assert.deepStrictEqual(pushPlan, [`git -C ${pub} push origin main`]);
  for (const command of pushPlan) {
    assert.doesNotMatch(command, /--force/);
    assert.doesNotMatch(command, /\s-f(\s|$)/);
    assert.doesNotMatch(command, /\s\+[^\s]*:/);
    assert.doesNotMatch(command, /simmetric-chat/, 'no dev-remote push exists');
  }
  console.log('PASS (4) graft onto the public tip, skip and fast-forward plan');
}

// ── (5) personal-data and credential scans abort before any ref moves ────
function singleCommitReplay(files, message) {
  const dev = initRepo(makeTmp('gsd-replay-dev-'));
  const pub = initRepo(makeTmp('gsd-replay-pub-'));
  commitAll(pub, 'empty public base');
  const base = baseOf(pub);
  const commit = commitFiles(dev, files, message);
  const replay = buildReplay({
    devRoot: dev,
    targetRepo: pub,
    commits: [commit],
    baseSha: base.sha,
    baseEntries: base.entries,
    baseTree: base.tree,
  });
  return { dev, pub, replay };
}
{
  const personal = singleCommitReplay(
    { 'leak.md': `owner: ${PERSONAL_PATTERNS[0]}\n` },
    'clean message',
  );
  const before = git(personal.pub, ['rev-list', '--all']).trim();
  assert.throws(
    () => runScans(personal.replay, { targetRepo: personal.pub }),
    /personal-data hit/,
    'a personal-data token in a file aborts',
  );
  assert.strictEqual(git(personal.pub, ['rev-list', '--all']).trim(), before, 'no ref moved on the abort');

  const messageLeak = singleCommitReplay(
    { 'clean.md': 'ok\n' },
    `subject\n\ncontact ${PERSONAL_PATTERNS[0]}`,
  );
  assert.throws(
    () => runScans(messageLeak.replay, { targetRepo: messageLeak.pub }),
    /personal-data hit/,
    'a personal-data token in the commit message aborts',
  );

  const fakeKey = ['sk', '-', 'x'.repeat(32)].join('');
  const credential = singleCommitReplay(
    { 'secret.txt': `key=${fakeKey}\n` },
    'clean message',
  );
  assert.throws(
    () => runScans(credential.replay, { targetRepo: credential.pub }),
    /credential-shaped hit/,
    'a credential-shaped value aborts',
  );

  const binaryKey = ['sk', '-', 'y'.repeat(32)].join('');
  const binaryCredential = singleCommitReplay(
    { 'blob.bin': Buffer.from(`\u0000\u0001${binaryKey}\u0000`, 'latin1') },
    'clean message',
  );
  assert.throws(
    () => runScans(binaryCredential.replay, { targetRepo: binaryCredential.pub }),
    /credential-shaped hit/,
    'a credential inside a NUL-containing blob is detected (latin1, no binary fail-open)',
  );

  const binaryPersonal = singleCommitReplay(
    { 'blob2.bin': Buffer.from(`\u0000${PERSONAL_PATTERNS[0]}\u0000`, 'latin1') },
    'clean message',
  );
  assert.throws(
    () => runScans(binaryPersonal.replay, { targetRepo: binaryPersonal.pub }),
    /personal-data hit/,
    'a personal-data token inside a NUL-containing blob is detected',
  );

  const clean = singleCommitReplay({ 'clean.txt': 'hello\n' }, 'clean message');
  assert.doesNotThrow(
    () => runScans(clean.replay, { targetRepo: clean.pub }),
    'a clean commit passes',
  );
  console.log('PASS (5) personal-data and secret scans abort before publication');
}

// ── (6) release tag mapping and drift ─────────────────────────────────────
{
  const dev = initRepo(makeTmp('gsd-replay-dev-'));
  commitFiles(dev, { 'a.txt': '1\n' }, 'pre');
  const release = commitFiles(dev, { 'b.txt': 'b\n' }, 'release');
  git(dev, ['tag', '-a', 'v0.38.0', '-m', 'v0.38.0 release message', release]);
  const after = commitFiles(dev, { 'c.txt': 'c\n' }, 'after');

  const pub = initRepo(makeTmp('gsd-replay-pub-'));
  commitAll(pub, 'empty public base');
  const base = baseOf(pub);
  const replay = buildReplay({
    devRoot: dev,
    targetRepo: pub,
    commits: [release, after],
    baseSha: base.sha,
    baseEntries: base.entries,
    baseTree: base.tree,
  });
  const devToPublic = new Map(replay.emitted.map((commit) => [commit.devSha, commit.publicSha]));
  assert.ok(devToPublic.has(release), 'the release commit is mapped');

  const tags = resolveReleaseTags({ devRoot: dev, publicDir: pub, commits: [release, after], devToPublic });
  const tag = tags.find((entry) => entry.name === 'v0.38.0');
  assert.ok(tag, 'v0.38.0 is planned');
  assert.strictEqual(tag.publicSha, devToPublic.get(release), 'the tag maps onto the public commit');
  assert.strictEqual(tag.exists, false, 'the tag is missing from the public repo');
  assert.match(tag.message, /v0\.38\.0 release message/, 'the annotated message is preserved');

  execFileSync('git', ['-C', pub, 'tag', '-a', 'v0.38.0', '-m', 'wrong target', base.sha], { stdio: 'ignore' });
  assert.throws(
    () => resolveReleaseTags({ devRoot: dev, publicDir: pub, commits: [release, after], devToPublic }),
    /drift/,
    'a public tag on a different commit aborts',
  );

  // A tag on a skipped (private-only) commit aborts.
  const dev2 = initRepo(makeTmp('gsd-replay-dev-'));
  commitFiles(dev2, { 'a.txt': '1\n' }, 'pre');
  const privateRelease = commitFiles(dev2, { '.planning/x.md': 'x\n' }, 'private release');
  git(dev2, ['tag', '-a', 'v0.38.0', '-m', 'private', privateRelease]);
  const pub2 = initRepo(makeTmp('gsd-replay-pub-'));
  commitFiles(pub2, { 'a.txt': '1\n' }, 'public base');
  const base2 = baseOf(pub2);
  const replay2 = buildReplay({
    devRoot: dev2,
    targetRepo: pub2,
    commits: [privateRelease],
    baseSha: base2.sha,
    baseEntries: base2.entries,
    baseTree: base2.tree,
  });
  assert.strictEqual(replay2.emitted.length, 0, 'the private-only release commit is skipped');
  assert.throws(
    () => resolveReleaseTags({ devRoot: dev2, publicDir: pub2, commits: [privateRelease], devToPublic: new Map() }),
    /no public content/,
    'a tag on a skipped commit aborts',
  );
  // (6b) The annotated message is scanned; the tagger identity line is not.
  const devTag = initRepo(makeTmp('gsd-replay-dev-'));
  commitFiles(devTag, { 'a.txt': '1\n' }, 'pre');
  const badRelease = commitFiles(devTag, { 'b.txt': 'b\n' }, 'release');
  git(devTag, ['tag', '-a', 'v0.38.0', '-m', `release notes mentioning ${PERSONAL_PATTERNS[0]}`, badRelease]);
  const pubTag = initRepo(makeTmp('gsd-replay-pub-'));
  commitAll(pubTag, 'empty public base');
  const baseTag = baseOf(pubTag);
  const replayTag = buildReplay({
    devRoot: devTag,
    targetRepo: pubTag,
    commits: [badRelease],
    baseSha: baseTag.sha,
    baseEntries: baseTag.entries,
    baseTree: baseTag.tree,
  });
  const mapTag = new Map(replayTag.emitted.map((commit) => [commit.devSha, commit.publicSha]));
  assert.throws(
    () => resolveReleaseTags({ devRoot: devTag, publicDir: pubTag, commits: [badRelease], devToPublic: mapTag }),
    /personal-data hit/,
    'a personal-data token in the tag message aborts before mirroring',
  );

  const devClean = initRepo(makeTmp('gsd-replay-dev-'));
  commitFiles(devClean, { 'a.txt': '1\n' }, 'pre');
  const cleanRelease = commitFiles(devClean, { 'b.txt': 'b\n' }, 'release');
  git(devClean, ['tag', '-a', 'v0.38.0', '-m', 'v0.38.0 clean release notes', cleanRelease]);
  const pubClean = initRepo(makeTmp('gsd-replay-pub-'));
  commitAll(pubClean, 'empty public base');
  const baseClean = baseOf(pubClean);
  const replayClean = buildReplay({
    devRoot: devClean,
    targetRepo: pubClean,
    commits: [cleanRelease],
    baseSha: baseClean.sha,
    baseEntries: baseClean.entries,
    baseTree: baseClean.tree,
  });
  const mapClean = new Map(replayClean.emitted.map((commit) => [commit.devSha, commit.publicSha]));
  const planned = resolveReleaseTags({
    devRoot: devClean,
    publicDir: pubClean,
    commits: [cleanRelease],
    devToPublic: mapClean,
  });
  const cleanTag = planned.find((entry) => entry.name === 'v0.38.0');
  assert.ok(cleanTag, 'a clean tag message is planned');
  createMirroredTag(devClean, pubClean, cleanTag);
  assert.strictEqual(
    git(pubClean, ['rev-parse', 'refs/tags/v0.38.0^{commit}']).trim(),
    cleanTag.publicSha,
    'the clean tag is mirrored onto the mapped public commit',
  );
  const mirroredRaw = git(pubClean, ['cat-file', 'tag', 'refs/tags/v0.38.0']);
  assert.match(mirroredRaw, new RegExp(`^object ${cleanTag.publicSha}$`, 'm'));
  assert.match(mirroredRaw, /clean release notes/, 'the annotated message is preserved');
  assert.match(mirroredRaw, /Test Maintainer/, 'the tagger identity is preserved (not scanned)');

  console.log('PASS (6) release tags map lockstep and drift aborts');
  console.log('PASS (6b) release-tag messages are scanned and clean messages are mirrored');
}

// ── (6c) snapshot-tip predicate (marker-absent safety) ────────────────────
{
  assert.strictEqual(
    isSnapshotTip('chore(release): sync from dev abcdef12345 — v0.37.0 (2026-12-05T00:00:00Z)'),
    true,
    'the v0.37.0 sync commit is a snapshot tip',
  );
  assert.strictEqual(isSnapshotTip('chore(release): sync from dev abcdef1'), true, 'the short-sha form matches');
  assert.strictEqual(isSnapshotTip('feat(replay): filtered dev history'), false, 'a replayed commit is not a snapshot tip');
  assert.strictEqual(isSnapshotTip('chore(release): v0.38.0'), false, 'a release bump commit is not a snapshot tip');
  console.log('PASS (6c) the snapshot-tip predicate recognises only sync commits');
}

// ── (6d) push ordering: main, then the marker, then the tags ──────────────
{
  const tags = [{ name: 'v0.38.0' }, { name: 'v0.39.0' }];

  const events = [];
  const ok = runPushSequence({
    pushMain: () => events.push('main'),
    advanceMarker: () => events.push('marker'),
    pushTag: (tag) => events.push(`tag:${tag.name}`),
    tags,
  });
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(
    events,
    ['main', 'marker', 'tag:v0.38.0', 'tag:v0.39.0'],
    'the marker advances after main and before the tags',
  );

  const mainEvents = [];
  const mainFailure = runPushSequence({
    pushMain: () => {
      throw new Error('main push failed');
    },
    advanceMarker: () => mainEvents.push('marker'),
    pushTag: () => mainEvents.push('tag'),
    tags,
  });
  assert.strictEqual(mainFailure.ok, false);
  assert.strictEqual(mainFailure.stage, 'main');
  assert.deepStrictEqual(mainEvents, [], 'a failed main push never advances the marker');
  assert.deepStrictEqual(mainFailure.remaining, tags, 'no tag was pushed');

  const tagEvents = [];
  const tagFailure = runPushSequence({
    pushMain: () => tagEvents.push('main'),
    advanceMarker: () => tagEvents.push('marker'),
    pushTag: (tag) => {
      tagEvents.push(`tag:${tag.name}`);
      if (tag.name === 'v0.39.0') throw new Error('tag push failed');
    },
    tags,
  });
  assert.strictEqual(tagFailure.ok, false);
  assert.strictEqual(tagFailure.stage, 'tag');
  assert.strictEqual(tagFailure.failed.name, 'v0.39.0');
  assert.deepStrictEqual(tagFailure.remaining.map((tag) => tag.name), ['v0.39.0']);
  assert.deepStrictEqual(
    tagEvents,
    ['main', 'marker', 'tag:v0.38.0', 'tag:v0.39.0'],
    'the marker was already advanced when the tag push failed',
  );
  console.log('PASS (6d) the marker advances after main and before the tag pushes');
}

// ── (7) marker round-trip ─────────────────────────────────────────────────
{
  const dir = makeTmp('gsd-replay-marker-');
  const file = path.join(dir, 'nested', 'public-release-marker.json');
  const devSha = 'a'.repeat(40);
  const pubSha = 'b'.repeat(40);

  assert.strictEqual(readMarker(file), null, 'an absent marker reads as null');
  writeMarker(file, { published_dev_sha: devSha, published_public_sha: pubSha, first_release: 'v0.38.0' });
  const data = readMarker(file);
  assert.strictEqual(data.published_dev_sha, devSha);
  assert.strictEqual(data.published_public_sha, pubSha);
  assert.strictEqual(data.first_release, 'v0.38.0');
  assert.match(data.updated_at, /^\d{4}-\d{2}-\d{2}T/, 'updated_at is an ISO timestamp');
  assert.ok(!fs.existsSync(`${file}.tmp-${process.pid}`), 'the temporary file is renamed away');

  assert.throws(
    () => writeMarker(file, { published_dev_sha: 'nope', published_public_sha: pubSha }),
    /40-hex/,
    'a malformed dev sha is refused',
  );
  fs.writeFileSync(file, '{"published_dev_sha":"bad"}');
  assert.throws(() => readMarker(file), /40-hex/, 'a malformed marker is refused');
  console.log('PASS (7) marker round-trip and atomic write');
}

// ── (8) CLI guard spawns ──────────────────────────────────────────────────
{
  const help = spawnSync('node', [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.strictEqual(help.status, 0, '--help must exit 0');
  assert.match(help.stdout, /--confirm-publish/, '--help documents the publish gate');
  assert.match(help.stdout, /HART/, '--help restates the owner-only rule');

  const bogus = spawnSync('node', [SCRIPT, '--nope'], { encoding: 'utf8' });
  assert.strictEqual(bogus.status, 2, 'an unknown argument must exit 2');
  assert.match(bogus.stderr, /unknown argument/);
  console.log('PASS (8) CLI guard spawns');
}

console.log('\nreplay-public-history self-test: OK');
