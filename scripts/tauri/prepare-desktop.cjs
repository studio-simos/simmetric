#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/prepare-desktop.cjs
 *
 * Build the pinned, self-hosted runtime payload the Tauri desktop bundles:
 * PostgreSQL 19.0 + pgvector 0.8.7 + Node 26.13.1, plus every `src-tauri/runtime`
 * tree the bundle config and the boot path read.
 *
 * Zero dependencies. Paths come from `__dirname`, never `process.cwd()`.
 *
 * Modes (exactly one):
 *   --check    offline, write-free: validate pins, print every pinned artifact,
 *              every runtime destination, the sharp payload path and the
 *              single schema-engine payload path.
 *   --payload  download + verify + extract the PostgreSQL/pgvector .debs and the
 *              bundled Node binary only (no workspace build).
 *   --spike    --payload, then an ubuntu:22.04 container probe: initdb as a
 *              non-root account, CREATE EXTENSION vector, an HNSW index, and the
 *              bundled Node version. Prints SPIKE_PAYLOAD_OK on success.
 *   (none)     --payload plus `stageRuntime()` and `pruneRuntime()`: the
 *              complete runtime tree, pruned to the Linux x64 runtime.
 *   --prune    prune an already staged `src-tauri/runtime` (no downloads).
 *
 * Never reads an environment variable as a bypass.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const SRC_TAURI = path.join(REPO_ROOT, 'src-tauri');
const RUNTIME_ROOT = path.join(SRC_TAURI, 'runtime');
const PG_ROOT = path.join(RUNTIME_ROOT, 'pg');
const BINARIES_ROOT = path.join(SRC_TAURI, 'binaries');
const CACHE_ROOT = path.join(REPO_ROOT, '.cache', 'tauri');

const NODE_VERSION = '26.13.1';
const NODE_SHA256 = '5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864';
const NODE_BIN_NAME = 'simmetric-node-x86_64-unknown-linux-gnu';
const NODE_URL = `https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz`;

// Pinned PGDG jammy packages (verified 2026-12-08, re-homed 2026-12-11).
// The main pool prunes superseded revisions: 0.8.7-1 was removed when the pool
// moved to 1.0.0, so the build 404'd on a URL that had worked the day before.
// The exact files now come from the official PGDG archive (byte-identical, and
// the pinned sha256 still guards every download).
const PG_ARTIFACTS = [
  {
    id: 'postgresql-19',
    version: '19.0-1.pgdg22.04+1',
    sha256: '1db3f04194118f0de70ed5c440b93109e5f707a4b6b8d4b92aa70abc05df2915',
    url: 'https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/postgresql-19/postgresql-19_19.0-1.pgdg22.04+1_amd64.deb',
  },
  {
    id: 'postgresql-19-pgvector',
    version: '0.8.7-1.pgdg22.04+1',
    sha256: '467a43527ccc9dffcfb780653e9db71d95c5d032920126bc942dca13a3248b54',
    url: 'https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/pgvector/postgresql-19-pgvector_0.8.7-1.pgdg22.04+1_amd64.deb',
  },
  {
    id: 'postgresql-client-19',
    version: '19.0-1.pgdg22.04+1',
    sha256: '1ba8c86427499a2675fc6cf3b5e2d7e5afcc14c7d75eb939aac1d78e37375454',
    url: 'https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/postgresql-19/postgresql-client-19_19.0-1.pgdg22.04+1_amd64.deb',
  },
  {
    id: 'libpq5',
    version: '19.0-1.pgdg22.04+1',
    sha256: '56e72477174619d241bb37f9dcda3e550848cdf442b91720b2b5d45a15f69fb7',
    url: 'https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/postgresql-19/libpq5_19.0-1.pgdg22.04+1_amd64.deb',
  },
];

// Windows x64 payload pins (verified 2026-12-25, 284-RESEARCH.md).
// Node win-x64 is the official nodejs.org zip; the PostgreSQL binaries are the
// EDB 19.0-4 Windows x64 zip; pgvector 0.8.7 is built from the pinned source
// tarball by the Windows staging path.
const WINDOWS_NODE_VERSION = '26.13.1';
const WINDOWS_NODE_SHA256 = 'e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7';
const WINDOWS_NODE_URL = `https://nodejs.org/dist/v${WINDOWS_NODE_VERSION}/node-v${WINDOWS_NODE_VERSION}-win-x64.zip`;

const WINDOWS_PINS = [
  {
    id: 'postgresql-19-windows',
    version: '19.0-4',
    sha256: 'f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80',
    url: 'https://get.enterprisedb.com/postgresql/postgresql-19.0-4-windows-x64-binaries.zip',
  },
  {
    id: 'pgvector-0.8.7-source',
    version: '0.8.7',
    sha256: 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
    url: 'https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz',
  },
];

// macOS payload pins (verified 2026-12-26, 285-RESEARCH.md). Node ships one
// official darwin tarball per arch; EDB 19.0-3 macOS binaries are universal
// (thinned to the target arch during staging) and pgvector 0.8.7 is built
// from the same pinned source tarball through PGXS.
const MACOS_NODE_VERSION = '26.13.1';
const MACOS_NODE_SHA256 = {
  arm64: 'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
  x64: '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
};

function macosNodeUrl(arch) {
  return `https://nodejs.org/dist/v${MACOS_NODE_VERSION}/node-v${MACOS_NODE_VERSION}-darwin-${arch}.tar.gz`;
}

const MACOS_PINS = [
  {
    id: 'postgresql-19-macos',
    version: '19.0-3',
    sha256: '502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b',
    url: 'https://get.enterprisedb.com/postgresql/postgresql-19.0-3-osx-binaries.zip',
  },
  {
    id: 'pgvector-0.8.7-source',
    version: '0.8.7',
    sha256: 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
    url: 'https://github.com/pgvector/pgvector/archive/refs/tags/v0.8.7.tar.gz',
  },
];

// Microsoft VC++ runtime DLLs the EDB PostgreSQL 19 binaries import (D-02).
const VC_RUNTIME_DLLS = ['vcruntime140.dll', 'vcruntime140_1.dll', 'msvcp140.dll'];
const WINDOWS_PGVECTOR_VERSION = '0.8.7';

// Sonames Fedora 45 lacks, verified with `ldconfig -p` in 265-RESEARCH.md.
// The minimal ubuntu:22.04 image lacks the same set plus a few more (xml2,
// numa, uring, readline); the pinned library payload below supplies the whole
// closure so the same tree runs on both distros (D-01). 265-08 adds the
// redistribution notices.
const FEDORA_MISSING_SONAMES = [
  'libicuuc.so.70',
  'libicui18n.so.70',
  'libicudata.so.70',
  'libldap-2.5.so.0',
  'liblber-2.5.so.0',
  'libpq.so.5',
  'libsasl2.so.2',
  // Fedora 45 ships OpenSSL 4 (libcrypto.so.4); the PGDG jammy binaries are
  // linked against OpenSSL 3 (verified by the Fedora spike: initdb failed
  // with `libssl.so.3: cannot open shared object file`).
  'libssl.so.3',
  'libcrypto.so.3',
];

// Ubuntu jammy packages providing the non-glibc shared-library closure the
// PGDG binaries need. Every URL is pinned by sha256 and checked before
// extraction; only the matching library files are staged.
const RUNTIME_LIB_ARTIFACTS = [
  {
    id: 'libicu70',
    version: '70.1-2ubuntu1.2',
    sha256: '32669b090f1451b81f79b41995889f9c8e4594debacb081e2f08d6b0d01357c0',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/i/icu/libicu70_70.1-2ubuntu1.2_amd64.deb',
    prefixes: ['libicuuc.so', 'libicui18n.so', 'libicudata.so'],
  },
  {
    id: 'libxml2',
    version: '2.9.13+dfsg-1ubuntu0.14',
    sha256: '16e395b2c52d6ab232053468febc69f0876956ec2fae357a941a2a8dab36574f',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/libx/libxml2/libxml2_2.9.13%2Bdfsg-1ubuntu0.14_amd64.deb',
    prefixes: ['libxml2.so'],
  },
  {
    id: 'libnuma1',
    version: '2.0.14-3ubuntu2',
    sha256: '0721c89001fbbd1ada23e89da5d60e762763c1a7b3dc814a2e9a518480a8043d',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/n/numactl/libnuma1_2.0.14-3ubuntu2_amd64.deb',
    prefixes: ['libnuma.so'],
  },
  {
    id: 'libldap-2.5-0',
    version: '2.5.20+dfsg-0ubuntu0.22.04.1',
    sha256: 'a3ee4ac116a2c50c9ddfe9de91c0781a50704244771474334340cdce02f5cd4f',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/o/openldap/libldap-2.5-0_2.5.20%2Bdfsg-0ubuntu0.22.04.1_amd64.deb',
    prefixes: ['libldap-2.5.so', 'liblber-2.5.so'],
  },
  {
    id: 'liburing2',
    version: '2.1-2build1',
    sha256: 'f6e9bdf50c9683cd9a74ad92d51dde085f40baf0a5fcd8a56fc68425c1bd3c5f',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/libu/liburing/liburing2_2.1-2build1_amd64.deb',
    prefixes: ['liburing.so'],
  },
  {
    id: 'libreadline8',
    version: '8.1.2-1',
    sha256: '51fd16f608efa710c987e4b071ffba0bec63a9ac8e55eddd5770f5e5252edc09',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/r/readline/libreadline8_8.1.2-1_amd64.deb',
    prefixes: ['libreadline.so'],
  },
  {
    id: 'libsasl2-2',
    version: '2.1.27+dfsg2-3ubuntu1.4',
    sha256: 'e6d9e0139aa982e014fca56b6208930ab6c036a312a323ee7e18d27afd457db2',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/c/cyrus-sasl2/libsasl2-2_2.1.27%2Bdfsg2-3ubuntu1.4_amd64.deb',
    prefixes: ['libsasl2.so'],
  },
  {
    id: 'libatomic1',
    version: '12.3.0-1ubuntu1~22.04.5',
    sha256: 'fc9bf713bea6a2bf6c7a5e9a1b7bdd3c40e2089eb88ad45cd3178a8ce8560272',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/g/gcc-12/libatomic1_12.3.0-1ubuntu1%7e22.04.5_amd64.deb',
    prefixes: ['libatomic.so'],
  },
  {
    id: 'libssl3',
    version: '3.0.2-0ubuntu1.31',
    sha256: 'b8ace115e360edf9e1da646a5a3c8f5fa8f721b9db613081a81634039b7a868e',
    url: 'https://archive.ubuntu.com/ubuntu/pool/main/o/openssl/libssl3_3.0.2-0ubuntu1.31_amd64.deb',
    prefixes: ['libssl.so.3', 'libcrypto.so.3'],
  },
];

// The sonames the bundled tree must contain: the Fedora-missing set plus the
// libraries the minimal ubuntu:22.04 image also lacks (and libatomic for Node).
const REQUIRED_BUNDLED_SONAMES = [
  ...FEDORA_MISSING_SONAMES,
  'libxml2.so.2',
  'libnuma.so.1',
  'liburing.so.2',
  'libreadline.so.8',
  'libatomic.so.1',
];

const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
const MODEL_RERANKER_ID = 'Xenova/bge-reranker-base';
// Pinned Hugging Face revisions (commit shas) for the two bundled models. The
// release build downloads with `revision` set, so the artifact cannot pick up a
// moving upstream tip; the staged MANIFEST.json records these revisions and a
// cache staged from a different revision fails closed instead of shipping.
const MODEL_REVISION = '751bff37182d3f1213fa05d7196b954e230abad9';
const MODEL_RERANKER_REVISION = '280bcc27a84e0b898c251e06fddb25171bd9b101';

const GITIGNORE_CONTRACT = [
  'src-tauri/target/',
  'src-tauri/binaries/',
  'src-tauri/runtime/',
  '.cache/tauri/',
];

function rel(p) {
  return path.relative(REPO_ROOT, p).split(path.sep).join('/');
}

function runCommand(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    ...options,
  });
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function checksumMatches(file, expected) {
  if (!fs.existsSync(file)) return false;
  return sha256File(file) === expected;
}

/* ─────────────────────────── pin validation ─────────────────────────── */

function pinFailures(targetId = 'linux-x64') {
  const target = targetDescriptor(targetId);
  const failures = [];
  const validate = (label, pin) => {
    if (!/^[0-9a-f]{64}$/.test(pin.sha256 || '')) {
      failures.push(`pin ${label}: sha256 is not 64 lowercase hex characters`);
    }
    if (!String(pin.url || '').startsWith('https://')) {
      failures.push(`pin ${label}: url is not https`);
    }
  };
  for (const artifact of target.pins) validate(artifact.id, artifact);
  validate('node', target.node);
  for (const artifact of target.runtimeLibs || []) validate(artifact.id, artifact);
  return failures;
}

function pinFailuresFor(targetId = 'linux-x64') {
  return pinFailures(targetId);
}

function gitignoreFailures(root = REPO_ROOT) {
  const failures = [];
  const gitignorePath = path.join(root, '.gitignore');
  let content = '';
  try {
    content = fs.readFileSync(gitignorePath, 'utf8');
  } catch {
    failures.push('.gitignore is missing');
    return failures;
  }
  for (const entry of GITIGNORE_CONTRACT) {
    if (!content.split(/\r?\n/).some((line) => line.trim() === entry)) {
      failures.push(`.gitignore is missing the entry: ${entry}`);
    }
  }
  if (/^\s*\/?src-tauri\/Cargo\.lock\s*$/m.test(content)) {
    failures.push('.gitignore must not ignore src-tauri/Cargo.lock (tracked on purpose)');
  }
  return failures;
}

/* ─────────────────────────── payload assembly ───────────────────────── */

function downloadVerified(artifact) {
  fs.mkdirSync(CACHE_ROOT, { recursive: true });
  let cacheName;
  try {
    cacheName = decodeURIComponent(path.basename(new URL(artifact.url).pathname));
  } catch {
    cacheName = path.basename(new URL(artifact.url).pathname);
  }
  const dest = path.join(CACHE_ROOT, cacheName);
  if (checksumMatches(dest, artifact.sha256)) {
    console.log(`cache hit: ${path.basename(dest)}`);
    return dest;
  }

  const partial = `${dest}.part`;
  fs.rmSync(partial, { force: true });
  const result = runCommand('curl', [
    '-fsSL',
    '--retry',
    '3',
    '--connect-timeout',
    '20',
    '-o',
    partial,
    artifact.url,
  ]);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    fs.rmSync(partial, { force: true });
    throw new Error(`download failed: ${artifact.url}\n${result.stderr || ''}`);
  }
  if (!checksumMatches(partial, artifact.sha256)) {
    fs.rmSync(partial, { force: true });
    // The mismatch line is printed before any extraction can run.
    throw new Error(`sha256 mismatch: ${path.basename(dest)}`);
  }
  fs.renameSync(partial, dest);
  console.log(`downloaded: ${path.basename(dest)}`);
  return dest;
}

/* ────────────────────── archive validation / extraction ──────────────── */

/**
 * Resolve the 7-Zip executable: `7Z` env override, the pinned Windows
 * installation path, or `7z` from PATH. Never a download: 7-Zip is a build
 * host tool (the Windows runner and this Linux host ship it).
 */
function resolveSevenZip(env = process.env, platform = process.platform) {
  if (env && env['7Z']) return env['7Z'];
  const windowsDefault = 'C:\\Program Files\\7-Zip\\7z.exe';
  if (platform === 'win32' && fs.existsSync(windowsDefault)) return windowsDefault;
  return '7z';
}

/**
 * Command interpreter for a Windows child spawn: `ComSpec` when available,
 * then `%SystemRoot%\System32\cmd.exe`, then the canonical
 * `C:\Windows\System32\cmd.exe` — never a bare relative lookup (the Windows
 * search order includes the current directory). Mirrors
 * `oauth_loopback.rs` `windows_cmd_program` (IN-02). Node 22+/26 refuses to
 * spawn `.cmd`/`.bat` files without a shell (CVE-2024-27980), so Windows
 * commands that must run through cmd.exe go through this helper plus
 * `windowsVerbatimArguments: true` (CR-03, CR-04).
 */
function windowsCmdCommand(env = process.env) {
  if (env && env.ComSpec) return env.ComSpec;
  if (env && env.SystemRoot) {
    const root = String(env.SystemRoot).replace(/[\\/]+$/, '');
    if (root) return `${root}\\System32\\cmd.exe`;
  }
  return 'C:\\Windows\\System32\\cmd.exe';
}

function parseArchiveListPaths(stdout, archivePath) {
  const paths = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const match = /^Path = (.*)$/.exec(line.trim());
    if (match) paths.push(match[1]);
  }
  const normalize = (value) => String(value || '').replace(/\\/g, '/');
  if (paths.length > 0) {
    const first = normalize(paths[0]);
    const archive = normalize(archivePath);
    // `7z l -slt` starts with the archive itself; drop that header block.
    if (first === archive || first === path.basename(archive)) paths.shift();
  }
  return paths;
}

function listZipEntries(archivePath, run = runCommand, options = {}) {
  const sevenZip = options.sevenZip || resolveSevenZip();
  const result = run(sevenZip, ['l', '-slt', archivePath]);
  if (result.error) {
    throw new Error(`7z listing failed for ${archivePath}: ${result.error.message || result.error}`);
  }
  if (result.status !== 0) {
    throw new Error(`7z listing failed for ${archivePath}\n${result.stderr || ''}`);
  }
  return parseArchiveListPaths(result.stdout, archivePath);
}

/**
 * Reject archive entries that could escape the destination directory (zip-slip
 * guard, T-284-04): empty names, absolute paths, drive-rooted paths and any
 * `..` segment fail closed naming the offending entry.
 */
function validateArchiveEntries(entries) {
  if (!Array.isArray(entries)) throw new Error('archive entry list must be an array');
  for (const raw of entries) {
    const entry = String(raw == null ? '' : raw);
    const normalized = entry.replace(/\\/g, '/');
    let problem = null;
    if (!entry.trim()) problem = 'empty entry';
    else if (normalized.startsWith('/')) problem = 'absolute path';
    else if (/^[A-Za-z]:/.test(normalized)) problem = 'drive-rooted path';
    else if (normalized.split('/').includes('..')) problem = 'parent-directory traversal';
    if (problem) {
      throw new Error(`unsafe archive entry (${problem}): ${JSON.stringify(entry)}`);
    }
  }
  return entries;
}

function extractZipVerified(archivePath, destRoot, run = runCommand, options = {}) {
  const entries = listZipEntries(archivePath, run, options);
  validateArchiveEntries(entries);
  const sevenZip = options.sevenZip || resolveSevenZip();
  fs.mkdirSync(destRoot, { recursive: true });
  const result = run(sevenZip, ['x', '-y', `-o${destRoot}`, archivePath]);
  if (result.error) {
    throw new Error(`7z extraction failed for ${archivePath}: ${result.error.message || result.error}`);
  }
  if (result.status !== 0) {
    throw new Error(`7z extraction failed for ${archivePath}\n${result.stderr || ''}`);
  }
  return entries;
}

/**
 * Extract a gzip-compressed tar in two stages: 7-Zip first exposes the .tar
 * member, whose entries are validated before the second extraction. The final
 * destination therefore holds the source tree, never a bare .tar.
 */
function extractTarGzVerified(archivePath, destRoot, run = runCommand, options = {}) {
  const sevenZip = options.sevenZip || resolveSevenZip();
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-tar-gz-'));
  try {
    const stageResult = run(sevenZip, ['x', '-y', `-o${stage}`, archivePath]);
    if (stageResult.error) {
      throw new Error(
        `7z gzip stage failed for ${archivePath}: ${stageResult.error.message || stageResult.error}`,
      );
    }
    if (stageResult.status !== 0) {
      throw new Error(`7z gzip stage failed for ${archivePath}\n${stageResult.stderr || ''}`);
    }
    const members = fs
      .readdirSync(stage)
      .filter((name) => name.toLowerCase().endsWith('.tar'));
    if (members.length !== 1) {
      throw new Error(
        `gzip archive did not yield exactly one .tar member: ${path.basename(archivePath)}`,
      );
    }
    const tarPath = path.join(stage, members[0]);
    const entries = listZipEntries(tarPath, run, options);
    validateArchiveEntries(entries);
    fs.mkdirSync(destRoot, { recursive: true });
    const result = run(sevenZip, ['x', '-y', `-o${destRoot}`, tarPath]);
    if (result.error) {
      throw new Error(
        `7z tar stage failed for ${path.basename(tarPath)}: ${result.error.message || result.error}`,
      );
    }
    if (result.status !== 0) {
      throw new Error(`7z tar stage failed for ${path.basename(tarPath)}\n${result.stderr || ''}`);
    }
    return entries;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function extractArchiveVerified(archivePath, destRoot, run = runCommand, options = {}) {
  if (/\.(?:tar\.gz|tgz)$/i.test(archivePath)) {
    return extractTarGzVerified(archivePath, destRoot, run, options);
  }
  return extractZipVerified(archivePath, destRoot, run, options);
}

function extractDataArchive(archivePath, destRoot) {
  fs.mkdirSync(destRoot, { recursive: true });
  const result = runCommand('tar', ['-xf', archivePath, '--no-same-owner', '-C', destRoot]);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`tar extraction failed: ${archivePath}\n${result.stderr || ''}`);
  }
}

function extractIfVerified(archivePath, expectedSha256, destRoot) {
  if (!checksumMatches(archivePath, expectedSha256)) return false;
  extractDataArchive(archivePath, destRoot);
  return true;
}

function hasDpkgDeb() {
  return runCommand('dpkg-deb', ['--version']).status === 0;
}

function extractDeb(debPath, destRoot) {
  if (hasDpkgDeb()) {
    fs.mkdirSync(destRoot, { recursive: true });
    const result = runCommand('dpkg-deb', ['-x', debPath, destRoot]);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`dpkg-deb extraction failed: ${debPath}\n${result.stderr || ''}`);
    }
    return;
  }

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-deb-'));
  try {
    const result = runCommand('ar', ['x', debPath], { cwd: scratch });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`ar extraction failed: ${debPath}\n${result.stderr || ''}`);
    }
    const dataFile = fs.readdirSync(scratch).find((name) => /^data\.tar/.test(name));
    if (!dataFile) throw new Error(`no data.tar.* inside ${path.basename(debPath)}`);
    extractDataArchive(path.join(scratch, dataFile), destRoot);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function extractNode(tarPath) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-node-'));
  try {
    const result = runCommand('tar', ['-xf', tarPath, '--no-same-owner', '-C', scratch]);
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`Node extraction failed: ${tarPath}\n${result.stderr || ''}`);
    }
    const dir = fs.readdirSync(scratch).find((name) => name.startsWith('node-v'));
    if (!dir) throw new Error(`unexpected Node tarball layout: ${path.basename(tarPath)}`);
    const source = path.join(scratch, dir, 'bin', 'node');
    if (!fs.existsSync(source)) throw new Error(`Node tarball has no bin/node: ${path.basename(tarPath)}`);
    fs.mkdirSync(BINARIES_ROOT, { recursive: true });
    const dest = path.join(BINARIES_ROOT, NODE_BIN_NAME);
    fs.copyFileSync(source, dest);
    fs.chmodSync(dest, 0o755);
    console.log(`staged binaries/${NODE_BIN_NAME}`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/* ─────────────────────── Windows payload staging ────────────────────── */

/**
 * The Windows payload is assembled on Windows only: the runner supplies VS 2022
 * (vswhere/nmake/vcvars64) and must execute the staged node/pnpm binaries.
 * Failing closed before any download keeps a Linux/macOS host from producing a
 * half-staged Windows tree.
 */
function assertWindowsHost(platform = process.platform) {
  if (platform !== 'win32') {
    throw new Error(`the windows-x64 target must be staged on win32 (current host: ${platform})`);
  }
}

/**
 * The macOS payload is assembled on macOS only: lipo, codesign, make and the
 * bundled Node/Prisma binaries for the target arch must execute natively.
 * Failing closed before any download keeps a Linux host from producing a
 * half-staged macOS tree.
 */
function assertMacHost(platform = process.platform, targetId = 'macos') {
  if (platform !== 'darwin') {
    throw new Error(`the ${targetId} target must be staged on darwin (current host: ${platform})`);
  }
}

function stageWindowsNode(zipPath, root = SRC_TAURI, run = runCommand, options = {}) {
  const target = options.target || targetDescriptor('windows-x64');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-win-node-'));
  try {
    extractZipVerified(zipPath, scratch, run, options);
    const topDir = `node-v${WINDOWS_NODE_VERSION}-win-x64`;
    const source = path.join(scratch, topDir, 'node.exe');
    if (!fs.existsSync(source)) {
      throw new Error(`Windows Node zip is missing ${topDir}/node.exe: ${path.basename(zipPath)}`);
    }
    const binDir = path.join(root, 'binaries');
    fs.mkdirSync(binDir, { recursive: true });
    const dest = path.join(binDir, target.nodeBinaryName);
    fs.copyFileSync(source, dest);
    console.log(`staged binaries/${target.nodeBinaryName}`);
    return dest;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Map the EDB PostgreSQL 19 tree (single top-level `pgsql/`) into the runtime
 * contract: `runtime/pg/{bin,lib,share}` plus `include`, which stays staged
 * until the pgvector build consumes its headers.
 */
function stageWindowsPostgres(zipPath, root = SRC_TAURI, run = runCommand, options = {}) {
  const target = options.target || targetDescriptor('windows-x64');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-win-pg-'));
  try {
    extractZipVerified(zipPath, scratch, run, options);
    const pgsql = path.join(scratch, 'pgsql');
    if (!fs.existsSync(path.join(pgsql, 'bin', 'postgres.exe'))) {
      throw new Error(
        `EDB PostgreSQL zip is missing pgsql/bin/postgres.exe: ${path.basename(zipPath)}`,
      );
    }
    const pgRoot = path.join(root, target.pgLayout.root);
    const mapping = [
      ['bin', target.pgLayout.bin],
      ['lib', target.pgLayout.lib],
      ['share', target.pgLayout.share],
      ['include', 'include'],
    ];
    const staged = [];
    for (const [sourceName, destRel] of mapping) {
      const from = path.join(pgsql, sourceName);
      if (!fs.existsSync(from)) {
        throw new Error(`EDB PostgreSQL tree is missing pgsql/${sourceName}`);
      }
      const to = path.join(pgRoot, destRel);
      fs.rmSync(to, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.cpSync(from, to, { recursive: true, force: true, dereference: false });
      staged.push(`${target.pgLayout.root}/${destRel}`);
    }
    console.log(`staged PostgreSQL tree: ${staged.join(', ')}`);
    return staged;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function defaultVswherePath() {
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  return path.join(programFilesX86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
}

function resolveVsInstallationPath(run = runCommand, options = {}) {
  const vswhere = options.vswhere || process.env.VSWHERE || defaultVswherePath();
  const result = run(vswhere, ['-latest', '-products', '*', '-property', 'installationPath']);
  if (result.error) {
    throw new Error(
      `vswhere is unavailable (${vswhere}): ${result.error.message || result.error}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `vswhere found no Visual Studio installation (${vswhere}): ${result.stderr || ''}`,
    );
  }
  const installPath = String(result.stdout || '')
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)[0];
  if (!installPath) {
    throw new Error(`vswhere found no Visual Studio installation (${vswhere})`);
  }
  return installPath;
}

function resolveVcRedistDir(run = runCommand, options = {}) {
  const installPath = (options.resolveInstallPath || ((r) => resolveVsInstallationPath(r, options)))(
    run,
  );
  const redistRoot = path.join(installPath, 'VC', 'Redist', 'MSVC');
  let versions;
  try {
    versions = fs
      .readdirSync(redistRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  } catch {
    throw new Error(`VC redist directory is missing: ${redistRoot}`);
  }
  for (const version of versions) {
    const candidate = path.join(redistRoot, version, 'x64', 'Microsoft.VC143.CRT');
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`Microsoft.VC143.CRT x64 redist directory not found under ${redistRoot}`);
}

function redistVersionFromDir(redistDir) {
  const parts = path.normalize(redistDir).split(path.sep);
  const index = parts.lastIndexOf('Microsoft.VC143.CRT');
  if (index >= 2 && /^\d+\./.test(parts[index - 2])) return parts[index - 2];
  return 'VC143';
}

function stageWindowsVcRuntime(
  root,
  resolveRedistDir = () => resolveVcRedistDir(),
  options = {},
) {
  const target = options.target || targetDescriptor('windows-x64');
  let redistDir;
  try {
    redistDir = resolveRedistDir();
  } catch (error) {
    throw new Error(`VC runtime redist could not be resolved: ${error.message}`);
  }
  if (!redistDir || !fs.existsSync(redistDir)) {
    throw new Error(`VC runtime redist directory is missing: ${redistDir || '(unresolved)'}`);
  }
  const destDir = path.join(root, target.pgLayout.root, target.pgLayout.bin);
  fs.mkdirSync(destDir, { recursive: true });
  const version = redistVersionFromDir(redistDir);
  const staged = [];
  for (const dll of VC_RUNTIME_DLLS) {
    const source = path.join(redistDir, dll);
    if (!fs.existsSync(source)) {
      throw new Error(`missing VC runtime DLL ${dll} in ${redistDir}`);
    }
    const dest = path.join(destDir, dll);
    fs.copyFileSync(source, dest);
    staged.push({
      file: dll,
      sha256: sha256File(dest),
      extractedTo: `${target.pgLayout.root}/${target.pgLayout.bin}/${dll}`,
      version,
    });
  }
  console.log(`staged VC runtime DLLs: ${staged.map((entry) => entry.file).join(', ')}`);
  return staged;
}

function pgvectorBuildCommands({ vcvars64, pgRoot }) {
  if (!vcvars64) throw new Error('pgvector build requires vcvars64.bat');
  if (!pgRoot) throw new Error('pgvector build requires the staged PostgreSQL PGROOT');
  const prefix = `call "${vcvars64}" && set "PGROOT=${pgRoot}"`;
  return [
    `${prefix} && nmake /F Makefile.win`,
    `${prefix} && nmake /F Makefile.win install`,
  ];
}

function vcvars64ForInstallation(installPath) {
  return path.join(installPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
}

function resolveVcvars64(run = runCommand, options = {}) {
  const installPath = (options.resolveInstallPath || ((r) => resolveVsInstallationPath(r, options)))(
    run,
  );
  const vcvars64 = vcvars64ForInstallation(installPath);
  if (!fs.existsSync(vcvars64)) {
    throw new Error(
      `missing vcvars64.bat at ${vcvars64} (Visual Studio installation: ${installPath})`,
    );
  }
  return vcvars64;
}

/**
 * Build pgvector 0.8.7 from the pinned source tarball against the staged
 * PostgreSQL 19 root. `Makefile.win` must exist before nmake runs; a build or
 * install failure, or any missing output, stops the staging without touching
 * the pin.
 */
function buildPgvectorWindows(root, sourceTar, run = runCommand, options = {}) {
  const target = options.target || targetDescriptor('windows-x64');
  const pgRoot = path.join(root, target.pgLayout.root);
  const pgvectorPin = target.pins.find((pin) => pin.id === 'pgvector-0.8.7-source');
  const version =
    options.version || (pgvectorPin && pgvectorPin.version) || WINDOWS_PGVECTOR_VERSION;
  const resolveInstallPath =
    options.resolveInstallPath || ((r) => resolveVsInstallationPath(r, options));
  const installPath = resolveInstallPath(run);
  const vcvars64 = options.vcvars64 || vcvars64ForInstallation(installPath);
  if (!fs.existsSync(vcvars64)) {
    throw new Error(
      `missing vcvars64.bat at ${vcvars64} (Visual Studio installation: ${installPath})`,
    );
  }

  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-pgvector-'));
  try {
    extractTarGzVerified(sourceTar, scratch, run, options);
    let sourceDir = path.join(scratch, `pgvector-${version}`);
    if (!fs.existsSync(sourceDir)) {
      const candidates = fs
        .readdirSync(scratch, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^pgvector-/.test(entry.name))
        .map((entry) => path.join(scratch, entry.name));
      if (candidates.length === 0) {
        throw new Error(
          `pgvector source tree (pgvector-${version}) is missing from ${path.basename(sourceTar)}`,
        );
      }
      if (candidates.length > 1) {
        throw new Error(`multiple pgvector source trees found in ${path.basename(sourceTar)}`);
      }
      sourceDir = candidates[0];
    }
    const makefileWin = path.join(sourceDir, 'Makefile.win');
    if (!fs.existsSync(makefileWin)) {
      throw new Error(`pgvector source tree is missing Makefile.win: ${makefileWin}`);
    }

    const commands = pgvectorBuildCommands({ vcvars64, pgRoot });
    for (const command of commands) {
      // Node applies MSVC-style `\"` escaping to default spawn arguments, which
      // cmd.exe mis-parses (vcvars64.bat always lives under "Program Files" on
      // the Windows runner). Pass the whole command as one verbatim argument
      // after `/d /s /c` (CR-03).
      const result = run(
        windowsCmdCommand(options.env),
        ['/d', '/s', '/c', command],
        { cwd: sourceDir, windowsVerbatimArguments: true },
      );
      if (result.error) {
        throw new Error(`pgvector build failed: ${result.error.message || result.error}`);
      }
      if (result.status !== 0) {
        throw new Error(`pgvector build failed (nmake): ${result.stderr || ''}`);
      }
    }

    const outputs = [
      {
        artifact: 'pgvector-vector.dll',
        file: 'vector.dll',
        extractedTo: `${target.pgLayout.root}/${target.pgLayout.lib}/vector.dll`,
        full: path.join(pgRoot, target.pgLayout.lib, 'vector.dll'),
      },
      {
        artifact: 'pgvector-vector.control',
        file: 'vector.control',
        extractedTo: `${target.pgLayout.root}/${target.pgLayout.share}/extension/vector.control`,
        full: path.join(pgRoot, target.pgLayout.share, 'extension', 'vector.control'),
      },
      {
        artifact: `pgvector-vector--${version}.sql`,
        file: `vector--${version}.sql`,
        extractedTo: `${target.pgLayout.root}/${target.pgLayout.share}/extension/vector--${version}.sql`,
        full: path.join(pgRoot, target.pgLayout.share, 'extension', `vector--${version}.sql`),
      },
    ];
    return outputs.map((output) => {
      if (!fs.existsSync(output.full)) {
        throw new Error(`pgvector build did not produce ${output.extractedTo}`);
      }
      return {
        artifact: output.artifact,
        file: output.file,
        sha256: sha256File(output.full),
        extractedTo: output.extractedTo,
      };
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Stage the pinned non-glibc shared-library closure into the bundled lib
 * directory. Every package is checksum-verified before extraction and only the
 * matching `lib*.so*` entries (symlink + versioned file) are copied, so the same
 * tree runs on the minimal ubuntu:22.04 image and on Fedora 45.
 */
function stageRuntimeLibs() {
  const libDir = path.join(PG_ROOT, 'usr', 'lib', 'x86_64-linux-gnu');
  fs.mkdirSync(libDir, { recursive: true });
  const staged = [];

  for (const artifact of RUNTIME_LIB_ARTIFACTS) {
    const archive = downloadVerified(artifact);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-lib-'));
    try {
      extractDeb(archive, scratch);
      // Debian packages ship libs under either usr/lib or the pre-merge /lib.
      const sourceDirs = [
        path.join(scratch, 'usr', 'lib', 'x86_64-linux-gnu'),
        path.join(scratch, 'lib', 'x86_64-linux-gnu'),
      ].filter((dir) => fs.existsSync(dir));
      const matches = [];
      for (const sourceDir of sourceDirs) {
        for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
          if (artifact.prefixes.some((prefix) => entry.name.startsWith(prefix))) {
            matches.push({ source: path.join(sourceDir, entry.name), name: entry.name });
          }
        }
      }
      if (matches.length === 0) {
        throw new Error(`package ${artifact.id} did not contain ${artifact.prefixes.join(', ')}`);
      }
      for (const entry of matches) {
        const dest = path.join(libDir, entry.name);
        fs.rmSync(dest, { recursive: true, force: true });
        fs.cpSync(entry.source, dest, {
          recursive: true,
          force: true,
          dereference: false,
          // Keep the package's relative soname symlinks relative; the default
          // rewrites them to absolute temp paths that break after cleanup.
          verbatimSymlinks: true,
        });
        staged.push(entry.name);
      }
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }

  for (const soname of REQUIRED_BUNDLED_SONAMES) {
    if (!fs.existsSync(path.join(libDir, soname))) {
      throw new Error(`bundled library closure is missing ${soname}`);
    }
  }
  console.log(`bundled library closure: ${staged.length} files`);
}

/**
 * Remove symlinks whose target is not part of the extracted tree.
 *
 * PGDG packages carry doc symlinks (for example
 * usr/share/doc/postgresql-19/README.Debian.gz -> ../postgresql-common/...)
 * whose target package is not staged. Tauri copies `bundle.resources`
 * recursively and aborts on a dangling link, so the staged tree must be
 * self-contained. Only links are touched; every regular file is kept.
 */
function removeDanglingSymlinks(root) {
  let removed = 0;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) {
        try {
          fs.statSync(full);
        } catch {
          fs.unlinkSync(full);
          removed += 1;
        }
      } else if (stat.isDirectory()) {
        stack.push(full);
      }
    }
  }
  if (removed > 0) {
    console.log(`removed ${removed} dangling symlink(s) from ${rel(root)}`);
  }
  return removed;
}

function mergeManifest(root, extra) {  const manifestPath = path.join(root, 'runtime', 'MANIFEST.json');
  let current = {};
  try {
    current = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    current = {};
  }
  const next = { ...current, ...extra, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

function targetFields(target) {
  return { os: target.os, arch: target.arch, targetTriple: target.targetTriple };
}

/**
 * Linux manifest payload (D-03): every artifact entry keeps its historical
 * fields and additionally carries the target identity `{os, arch,
 * targetTriple}` so both targets share the same manifest schema.
 */
function linuxManifest(target = targetDescriptor('linux-x64')) {
  const fields = targetFields(target);
  return {
    ...fields,
    artifacts: PG_ARTIFACTS.map((artifact) => ({
      artifact: artifact.id,
      ...fields,
      version: artifact.version,
      sha256: artifact.sha256,
      extractedTo: 'runtime/pg',
    })),
    runtimeLibs: RUNTIME_LIB_ARTIFACTS.map((artifact) => ({
      artifact: artifact.id,
      ...fields,
      version: artifact.version,
      sha256: artifact.sha256,
      extractedTo: 'runtime/pg/usr/lib/x86_64-linux-gnu',
    })),
    node: {
      ...fields,
      version: NODE_VERSION,
      sha256: NODE_SHA256,
      extractedTo: `binaries/${NODE_BIN_NAME}`,
    },
  };
}

/**
 * Windows manifest payload (D-03): one `{os, arch, targetTriple, version,
 * sha256, extractedTo}` entry per artifact — Node, EDB PostgreSQL, pgvector
 * source and build outputs, VC runtime DLLs, Prisma schema engine and native
 * rrf.node.
 */
function windowsManifest(target = targetDescriptor('windows-x64'), parts = {}) {
  const fields = targetFields(target);
  const edbPin = target.pins.find((pin) => pin.id === 'postgresql-19-windows');
  const pgvectorPin = target.pins.find((pin) => pin.id === 'pgvector-0.8.7-source');
  if (!edbPin) throw new Error('pin postgresql-19-windows is missing from the windows-x64 target');
  if (!pgvectorPin) {
    throw new Error('pin pgvector-0.8.7-source is missing from the windows-x64 target');
  }
  const artifacts = [
    {
      artifact: 'node',
      ...fields,
      version: target.node.version,
      sha256: target.node.sha256,
      extractedTo: `binaries/${target.nodeBinaryName}`,
    },
    {
      artifact: edbPin.id,
      ...fields,
      version: edbPin.version,
      sha256: edbPin.sha256,
      extractedTo: 'runtime/pg',
    },
    {
      artifact: pgvectorPin.id,
      ...fields,
      version: pgvectorPin.version,
      sha256: pgvectorPin.sha256,
      extractedTo: 'runtime/pg',
    },
  ];
  for (const output of parts.pgvectorOutputs || []) {
    artifacts.push({
      artifact: output.artifact || output.file,
      ...fields,
      version: pgvectorPin.version,
      sha256: output.sha256,
      extractedTo: output.extractedTo,
    });
  }
  for (const dll of parts.vcDlls || []) {
    artifacts.push({
      artifact: `vc-runtime-${dll.file}`,
      ...fields,
      version: dll.version || 'VC143',
      sha256: dll.sha256,
      extractedTo: dll.extractedTo || `runtime/pg/bin/${dll.file}`,
    });
  }
  if (parts.schemaEngine) {
    artifacts.push({
      artifact: 'prisma-schema-engine-windows',
      ...fields,
      version: parts.schemaEngineVersion || '7.10.1',
      sha256: parts.schemaEngineSha256,
      extractedTo: parts.schemaEngine,
    });
  }
  if (parts.rrfNode) {
    artifacts.push({
      artifact: 'native-rrf-node',
      ...fields,
      version: parts.rrfNodeVersion || '0.1.0',
      sha256: parts.rrfNodeSha256,
      extractedTo: parts.rrfNode,
    });
  }
  return {
    ...fields,
    artifacts,
    node: {
      ...fields,
      version: target.node.version,
      sha256: target.node.sha256,
      extractedTo: `binaries/${target.nodeBinaryName}`,
    },
  };
}

function payload() {
  for (const artifact of PG_ARTIFACTS) {
    const archive = downloadVerified(artifact);
    // Bytes are verified before this call; dpkg-deb is used when present,
    // ar + tar otherwise (the Fedora build host has no dpkg-deb).
    extractDeb(archive, PG_ROOT);
  }

  const node = downloadVerified({
    id: 'node',
    version: NODE_VERSION,
    sha256: NODE_SHA256,
    url: NODE_URL,
  });
  extractNode(node);
  stageRuntimeLibs();
  removeDanglingSymlinks(PG_ROOT);

  mergeManifest(SRC_TAURI, linuxManifest());
  console.log('payload: PostgreSQL 19.0 + pgvector 0.8.7 + Node 26.13.1 assembled');
}

/**
 * Target-dispatched payload entry point. Linux keeps the original `payload()`
 * path byte-for-byte; Windows verifies every pinned download before
 * extraction, stages Node/EDB/VC runtime, builds pgvector, runs the target-aware
 * runtime staging and prune, and records the Windows manifest.
 */
function payloadFor(targetId, root = SRC_TAURI, deps = {}) {
  const target = targetDescriptor(targetId);
  if (target.id === 'linux-x64') {
    payload();
    return null;
  }
  if (target.os === 'macos') {
    assertMacHost(deps.platform || process.platform, target.id);
    return payloadMacos(targetId, root, deps);
  }
  assertWindowsHost(deps.platform || process.platform);
  const run = deps.run || runCommand;
  const download = deps.download || downloadVerified;
  const failures = pinFailures(target.id);
  if (failures.length > 0) throw new Error(`invalid pins: ${failures.join('; ')}`);
  const edbPin = target.pins.find((pin) => pin.id === 'postgresql-19-windows');
  const pgvectorPin = target.pins.find((pin) => pin.id === 'pgvector-0.8.7-source');
  if (!edbPin) throw new Error('pin postgresql-19-windows is missing from the windows-x64 target');
  if (!pgvectorPin) {
    throw new Error('pin pgvector-0.8.7-source is missing from the windows-x64 target');
  }

  const nodeZip = download({
    id: 'node',
    version: target.node.version,
    sha256: target.node.sha256,
    url: target.node.url,
  });
  const edbZip = download(edbPin);
  const pgvectorTar = download(pgvectorPin);

  stageWindowsNode(nodeZip, root, run, { ...deps, target });
  stageWindowsPostgres(edbZip, root, run, { ...deps, target });
  const vcDlls = stageWindowsVcRuntime(
    root,
    deps.resolveRedistDir || (() => resolveVcRedistDir(run, deps)),
    { ...deps, target },
  );
  const pgvectorOutputs = buildPgvectorWindows(root, pgvectorTar, run, { ...deps, target });

  const stageOptions = deps.stageOptions || {};
  const staged = stageRuntime(root, { ...stageOptions, target, run: stageOptions.run || run });
  pruneRuntime(root, target.id);

  const schemaEngineRel = staged && staged.schemaEngine;
  if (!schemaEngineRel) throw new Error('runtime staging did not record a schema engine');
  const schemaEnginePath = path.join(root, schemaEngineRel);
  if (!fs.existsSync(schemaEnginePath)) {
    throw new Error(`runtime staging did not produce ${schemaEngineRel}`);
  }
  const rrfRel = 'runtime/server/native/rrf.node';
  const rrfPath = path.join(root, rrfRel);
  if (!fs.existsSync(rrfPath)) {
    throw new Error(`runtime staging is missing ${rrfRel}`);
  }

  const manifest = mergeManifest(
    root,
    windowsManifest(target, {
      vcDlls,
      pgvectorOutputs,
      schemaEngine: schemaEngineRel,
      schemaEngineSha256: sha256File(schemaEnginePath),
      schemaEngineVersion: '7.10.1',
      rrfNode: rrfRel,
      rrfNodeSha256: sha256File(rrfPath),
      rrfNodeVersion: '0.1.0',
    }),
  );
  console.log(`payload: Windows x64 assembled (${manifest.artifacts.length} artifacts)`);
  return manifest;
}

/* ──────────────────────── macOS payload staging ──────────────────────── */

function sha256String(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function sha256IfExists(file) {
  return file && fs.existsSync(file) && fs.statSync(file).isFile() ? sha256File(file) : undefined;
}

/** Mach-O magic numbers: thin 32/64-bit and FAT (both endiannesses). */
const MACHO_MAGICS = new Set([
  0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca,
]);

function isMachOFile(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const header = Buffer.alloc(4);
    if (fs.readSync(fd, header, 0, 4, 0) < 4) return false;
    return MACHO_MAGICS.has(header.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Extract a zip with the host `unzip` tool after validating its entry listing
 * (D-02/T-285-03). macOS staging never uses 7-Zip; the listing runs first and
 * a non-zero status or unsafe entry aborts before extraction.
 */
function extractZipUnixVerified(archivePath, destRoot, run = runCommand) {
  const listing = run('unzip', ['-Z1', archivePath]);
  if (listing.error) {
    throw new Error(
      `unzip listing failed for ${archivePath}: ${listing.error.message || listing.error}`,
    );
  }
  if (listing.status !== 0) {
    throw new Error(`unzip listing failed for ${archivePath}\n${listing.stderr || ''}`);
  }
  const entries = String(listing.stdout || '')
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  validateArchiveEntries(entries);
  fs.mkdirSync(destRoot, { recursive: true });
  const result = run('unzip', ['-q', archivePath, '-d', destRoot]);
  if (result.error) {
    throw new Error(
      `unzip extraction failed for ${archivePath}: ${result.error.message || result.error}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(`unzip extraction failed for ${archivePath}\n${result.stderr || ''}`);
  }
  return entries;
}

/**
 * Extract a gzip tar with the host `tar` tool after validating its listing
 * (D-02/T-285-03); never invokes 7-Zip.
 */
function extractTarGzUnixVerified(archivePath, destRoot, run = runCommand) {
  const listing = run('tar', ['-tzf', archivePath]);
  if (listing.error) {
    throw new Error(
      `tar listing failed for ${archivePath}: ${listing.error.message || listing.error}`,
    );
  }
  if (listing.status !== 0) {
    throw new Error(`tar listing failed for ${archivePath}\n${listing.stderr || ''}`);
  }
  const entries = String(listing.stdout || '')
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
  validateArchiveEntries(entries);
  fs.mkdirSync(destRoot, { recursive: true });
  const result = run('tar', ['-xzf', archivePath, '-C', destRoot]);
  if (result.error) {
    throw new Error(
      `tar extraction failed for ${archivePath}: ${result.error.message || result.error}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(`tar extraction failed for ${archivePath}\n${result.stderr || ''}`);
  }
  return entries;
}

/**
 * The Mach-O architecture name that lipo and clang expect for a target arch.
 * `x64` is the platform vocabulary (`macos-x64`, npm `darwin-x64`); Mach-O
 * names the architecture `x86_64` — `lipo -thin x64` fails with "unknown
 * architecture specification flag: x64" (CI run 52609208431, macos-15-intel).
 */
function machoArchName(arch) {
  return arch === 'x64' ? 'x86_64' : arch;
}

/**
 * Rewrite `pg_config --cflags` for a single target arch. The EDB macOS
 * PostgreSQL binaries are configured universal (`-arch x86_64 -arch arm64`):
 * PGXS compiles AND links pgvector with those CFLAGS (COMPILER = CC + CFLAGS),
 * but the staged `postgres` bundle loader is thinned to the target arch, so
 * the other slice fails to link (`symbol(s) not found for architecture ...`,
 * CI run 52609208431, macos-latest). Strip the universal `-arch` pairs and pin
 * the target slice.
 */
function macosPgCflagsForArch(baseCflags, arch) {
  const stripped = String(baseCflags || '')
    .replace(/(^|\s)-arch\s+\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const target = machoArchName(arch);
  return stripped.length > 0 ? `${stripped} -arch ${target}` : `-arch ${target}`;
}

/**
 * Thin every Mach-O under `<pgRoot>/{bin,lib,lib/postgresql}` to `arch` and
 * re-sign it ad-hoc (D-02/T-285-04). lipo -thin invalidates the EDB signature,
 * and arm64 refuses to load unsigned Mach-O files. Symlinks are skipped; each
 * file is replaced atomically. Returns the number of thinned files.
 */
function thinMachOBinaries(pgRoot, arch, run = runCommand) {
  const dirs = [
    path.join(pgRoot, 'bin'),
    path.join(pgRoot, 'lib'),
    path.join(pgRoot, 'lib', 'postgresql'),
  ];
  // `lib` already recurses into `lib/postgresql`; keep a Set so each file is
  // thinned and signed exactly once.
  const files = new Set();
  const stack = dirs.filter((dir) => fs.existsSync(dir));
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && isMachOFile(full)) files.add(full);
    }
  }
  let count = 0;
  for (const file of files) {
    const thin = `${file}.thin`;
    const lipo = run('lipo', ['-thin', arch, file, '-output', thin]);
    if (lipo.error) {
      fs.rmSync(thin, { force: true });
      throw new Error(
        `lipo -thin ${arch} failed for ${file}: ${lipo.error.message || lipo.error}`,
      );
    }
    if (lipo.status !== 0) {
      fs.rmSync(thin, { force: true });
      throw new Error(`lipo -thin ${arch} failed for ${file}\n${lipo.stderr || ''}`);
    }
    fs.renameSync(thin, file);
    const sign = run('codesign', ['--force', '--sign', '-', file]);
    if (sign.error) {
      throw new Error(
        `codesign --force --sign - failed for ${file}: ${sign.error.message || sign.error}`,
      );
    }
    if (sign.status !== 0) {
      throw new Error(`codesign --force --sign - failed for ${file}\n${sign.stderr || ''}`);
    }
    count += 1;
  }
  return count;
}

/**
 * Stage the Node darwin tarball into `binaries/<nodeBinaryName>` (Tauri
 * externalBin strips the triple suffix on macOS).
 */
function stageMacosNode(tarPath, root = SRC_TAURI, run = runCommand, options = {}) {
  const target = options.target || targetDescriptor('macos-arm64');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-mac-node-'));
  try {
    extractTarGzUnixVerified(tarPath, scratch, run);
    const topDir = `node-v${MACOS_NODE_VERSION}-darwin-${target.arch}`;
    const source = path.join(scratch, topDir, 'bin', 'node');
    if (!fs.existsSync(source)) {
      throw new Error(
        `macOS Node tarball is missing ${topDir}/bin/node: ${path.basename(tarPath)}`,
      );
    }
    const binDir = path.join(root, 'binaries');
    fs.mkdirSync(binDir, { recursive: true });
    const dest = path.join(binDir, target.nodeBinaryName);
    fs.copyFileSync(source, dest);
    fs.chmodSync(dest, 0o755);
    console.log(`staged binaries/${target.nodeBinaryName}`);
    return dest;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Map the EDB PostgreSQL 19 macOS tree (single top-level `pgsql/`) into
 * `runtime/pg/{bin,lib,share,include}`. The archive nests its share tree under
 * `pgsql/share/postgresql`, so `pgsql/share` maps to `runtime/pg/share` (never
 * `runtime/pg/share/postgresql`, which would produce a duplicated
 * `postgresql/postgresql`). License files are kept as redistribution notices,
 * and every staged Mach-O is thinned and ad-hoc re-signed for `target.arch`.
 */
function stageMacosPostgres(zipPath, root = SRC_TAURI, run = runCommand, options = {}) {
  const target = options.target || targetDescriptor('macos-arm64');
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-mac-pg-'));
  try {
    extractZipUnixVerified(zipPath, scratch, run);
    const pgsql = path.join(scratch, 'pgsql');
    if (!fs.existsSync(path.join(pgsql, 'bin', 'postgres'))) {
      throw new Error(
        `EDB PostgreSQL zip is missing pgsql/bin/postgres: ${path.basename(zipPath)}`,
      );
    }
    if (!fs.existsSync(path.join(pgsql, 'share', 'postgresql'))) {
      throw new Error(
        `EDB PostgreSQL zip is missing pgsql/share/postgresql: ${path.basename(zipPath)}`,
      );
    }
    const pgRoot = path.join(root, target.pgLayout.root);
    const mapping = [
      ['bin', target.pgLayout.bin],
      ['lib', target.pgLayout.lib],
      ['share', 'share'],
      ['include', 'include'],
    ];
    const staged = [];
    for (const [sourceName, destRel] of mapping) {
      const from = path.join(pgsql, sourceName);
      if (!fs.existsSync(from)) {
        throw new Error(`EDB PostgreSQL tree is missing pgsql/${sourceName}`);
      }
      const to = path.join(pgRoot, destRel);
      fs.rmSync(to, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.cpSync(from, to, {
        recursive: true,
        force: true,
        dereference: false,
        verbatimSymlinks: true,
      });
      staged.push(`${target.pgLayout.root}/${destRel}`);
    }
    for (const license of [
      'server_license.txt',
      'commandlinetools_3rd_party_licenses.txt',
    ]) {
      const from = path.join(pgsql, license);
      if (!fs.existsSync(from)) continue;
      const to = path.join(pgRoot, license);
      fs.copyFileSync(from, to);
      staged.push(`${target.pgLayout.root}/${license}`);
    }
    thinMachOBinaries(pgRoot, machoArchName(target.arch), run);
    console.log(`staged macOS PostgreSQL tree: ${staged.join(', ')}`);
    return staged;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The two PGXS make commands that build and install pgvector on macOS.
 * `cflags` pins the target `-arch` slice (see macosPgCflagsForArch); when
 * absent the commands are printed without the CFLAGS override.
 */
function pgvectorBuildCommandsMacos(
  root,
  sourceDir,
  target = targetDescriptor('macos-arm64'),
  cflags = '',
) {
  const pgConfig = path.join(root, target.pgLayout.root, target.pgLayout.bin, 'pg_config');
  const cflagsArg = cflags ? ` CFLAGS=${cflags}` : '';
  return [
    `make -C ${sourceDir} PG_CONFIG=${pgConfig}${cflagsArg}`,
    `make -C ${sourceDir} PG_CONFIG=${pgConfig}${cflagsArg} install`,
  ];
}

/**
 * Build pgvector 0.8.7 from the pinned source tarball against the staged
 * PostgreSQL 19 root through PGXS. Fails closed when the source tree, the make
 * steps or any required output (vector.dylib, vector.control, SQL) is missing.
 */
function buildPgvectorMacos(root, tarPath, run = runCommand, options = {}) {
  const target = options.target || targetDescriptor('macos-arm64');
  const pgRoot = path.join(root, target.pgLayout.root);
  const pgvectorPin = target.pins.find((pin) => pin.id === 'pgvector-0.8.7-source');
  const version =
    options.version || (pgvectorPin && pgvectorPin.version) || '0.8.7';
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-mac-pgvector-'));
  try {
    extractTarGzUnixVerified(tarPath, scratch, run);
    let sourceDir = path.join(scratch, `pgvector-${version}`);
    if (!fs.existsSync(sourceDir)) {
      const candidates = fs
        .readdirSync(scratch, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^pgvector-/.test(entry.name))
        .map((entry) => path.join(scratch, entry.name));
      if (candidates.length === 0) {
        throw new Error(
          `pgvector source tree (pgvector-${version}) is missing from ${path.basename(tarPath)}`,
        );
      }
      if (candidates.length > 1) {
        throw new Error(`multiple pgvector source trees found in ${path.basename(tarPath)}`);
      }
      sourceDir = candidates[0];
    }
    if (!fs.existsSync(path.join(sourceDir, 'Makefile'))) {
      throw new Error(`pgvector source tree is missing Makefile: ${path.join(sourceDir, 'Makefile')}`);
    }

    const pgConfig = path.join(root, target.pgLayout.root, target.pgLayout.bin, 'pg_config');
    // EDB's pg_config reports universal CFLAGS (`-arch x86_64 -arch arm64`);
    // pin the target slice so the PGXS build AND link match the thinned
    // bundle loader (`postgres`).
    const cflagsResult = run(pgConfig, ['--cflags']);
    if (cflagsResult.error || cflagsResult.status !== 0) {
      throw new Error(
        `pgvector build failed: pg_config --cflags failed${cflagsResult.stderr ? `\n${cflagsResult.stderr}` : ''}`,
      );
    }
    const cflags = macosPgCflagsForArch(cflagsResult.stdout, target.arch);
    const steps = [
      ['-C', sourceDir, `PG_CONFIG=${pgConfig}`, `CFLAGS=${cflags}`],
      ['-C', sourceDir, `PG_CONFIG=${pgConfig}`, `CFLAGS=${cflags}`, 'install'],
    ];
    for (const args of steps) {
      const result = run('make', args, { cwd: sourceDir });
      if (result.error) {
        throw new Error(`pgvector build failed: ${result.error.message || result.error}`);
      }
      if (result.status !== 0) {
        throw new Error(`pgvector build failed (make): ${result.stderr || ''}`);
      }
    }

    const outputs = [
      {
        artifact: 'pgvector-vector.dylib',
        file: 'vector.dylib',
        full: path.join(pgRoot, target.pgLayout.lib, 'postgresql', 'vector.dylib'),
        extractedTo: `${target.pgLayout.root}/${target.pgLayout.lib}/postgresql/vector.dylib`,
      },
      {
        artifact: 'pgvector-vector.control',
        file: 'vector.control',
        full: path.join(pgRoot, target.pgLayout.share, 'extension', 'vector.control'),
        extractedTo: `${target.pgLayout.root}/${target.pgLayout.share}/extension/vector.control`,
      },
      {
        artifact: `pgvector-vector--${version}.sql`,
        file: `vector--${version}.sql`,
        full: path.join(
          pgRoot,
          target.pgLayout.share,
          'extension',
          `vector--${version}.sql`,
        ),
        extractedTo: `${target.pgLayout.root}/${target.pgLayout.share}/extension/vector--${version}.sql`,
      },
    ];
    return outputs.map((output) => {
      if (!fs.existsSync(output.full)) {
        throw new Error(`pgvector build did not produce ${output.extractedTo}`);
      }
      return {
        artifact: output.artifact,
        file: output.file,
        sha256: sha256File(output.full),
        extractedTo: output.extractedTo,
      };
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

const MACOS_MODULE_VERSIONS = {
  sharp: '0.35.6',
  onnxruntime: '1.30.0',
  lancedb: '0.42.1',
};

/**
 * macOS manifest payload (D-02): the six-field target identity on every
 * artifact — Node, EDB PostgreSQL, pgvector source and outputs, Prisma schema
 * engine, native rrf.node, sharp and (arm64 only) onnxruntime-node and
 * LanceDB. x64 records `localRag: false` and explicit limitations; it never
 * claims local RAG parity.
 */
function macosManifest(target = targetDescriptor('macos-arm64'), parts = {}) {
  const fields = targetFields(target);
  const edbPin = target.pins.find((pin) => pin.id === 'postgresql-19-macos');
  const pgvectorPin = target.pins.find((pin) => pin.id === 'pgvector-0.8.7-source');
  if (!edbPin) throw new Error('pin postgresql-19-macos is missing from the macos target');
  if (!pgvectorPin) throw new Error('pin pgvector-0.8.7-source is missing from the macos target');
  const artifacts = [
    {
      artifact: 'node',
      ...fields,
      version: target.node.version,
      sha256: target.node.sha256,
      extractedTo: `binaries/${target.nodeBinaryName}`,
    },
    {
      artifact: edbPin.id,
      ...fields,
      version: edbPin.version,
      sha256: edbPin.sha256,
      extractedTo: 'runtime/pg',
    },
    {
      artifact: pgvectorPin.id,
      ...fields,
      version: pgvectorPin.version,
      sha256: pgvectorPin.sha256,
      extractedTo: 'runtime/pg',
    },
  ];
  for (const output of parts.pgvectorOutputs || []) {
    artifacts.push({
      artifact: output.artifact || output.file,
      ...fields,
      version: pgvectorPin.version,
      sha256: output.sha256,
      extractedTo: output.extractedTo,
    });
  }
  if (parts.schemaEngine) {
    artifacts.push({
      artifact:
        target.arch === 'arm64'
          ? 'prisma-schema-engine-darwin-arm64'
          : 'prisma-schema-engine-darwin',
      ...fields,
      version: parts.schemaEngineVersion || '7.10.1',
      sha256: parts.schemaEngineSha256,
      extractedTo: parts.schemaEngine,
    });
  }
  if (parts.rrfNode) {
    artifacts.push({
      artifact: 'native-rrf-node',
      ...fields,
      version: parts.rrfNodeVersion || '0.1.0',
      sha256: parts.rrfNodeSha256,
      extractedTo: parts.rrfNode,
    });
  }
  const sharpVersion = parts.sharpVersion || MACOS_MODULE_VERSIONS.sharp;
  const sharpArtifact = `sharp-darwin-${target.arch}`;
  artifacts.push({
    artifact: sharpArtifact,
    ...fields,
    version: sharpVersion,
    sha256: parts.sharpSha256 || sha256String(`${sharpArtifact}@${sharpVersion}`),
    extractedTo: `server/node_modules/@img/sharp-darwin-${target.arch}/package.json`,
  });
  if (target.arch === 'arm64') {
    const onnxVersion = parts.onnxVersion || MACOS_MODULE_VERSIONS.onnxruntime;
    artifacts.push({
      artifact: 'onnxruntime-node-darwin-arm64',
      ...fields,
      version: onnxVersion,
      sha256: parts.onnxSha256 || sha256String(`onnxruntime-node-darwin-arm64@${onnxVersion}`),
      extractedTo:
        'collector/node_modules/onnxruntime-node/bin/napi-v6/darwin/arm64/onnxruntime_binding.node',
    });
    const lancedbVersion = parts.lancedbVersion || MACOS_MODULE_VERSIONS.lancedb;
    artifacts.push({
      artifact: 'lancedb-darwin-arm64',
      ...fields,
      version: lancedbVersion,
      sha256: parts.lancedbSha256 || sha256String(`lancedb-darwin-arm64@${lancedbVersion}`),
      extractedTo: 'collector/node_modules/@lancedb/lancedb-darwin-arm64/package.json',
    });
  }
  return {
    ...fields,
    localRag: target.arch === 'arm64',
    limitations:
      target.arch === 'arm64'
        ? []
        : ['local-onnx-embeddings-unavailable', 'local-lancedb-unavailable'],
    artifacts,
    node: {
      ...fields,
      version: target.node.version,
      sha256: target.node.sha256,
      extractedTo: `binaries/${target.nodeBinaryName}`,
    },
  };
}

/**
 * macOS payload entry point (D-02): verify every pinned download before
 * extraction, stage Node/EDB (unzip + lipo/codesign), build pgvector through
 * PGXS, run the target-aware runtime staging and prune, then record the
 * arch-aware macOS manifest.
 */
function payloadMacos(targetId, root = SRC_TAURI, deps = {}) {
  const target = targetDescriptor(targetId);
  if (target.os !== 'macos') {
    throw new Error(`payloadMacos requires a macos target, got ${target.id}`);
  }
  assertMacHost(deps.platform || process.platform, target.id);
  const run = deps.run || runCommand;
  const download = deps.download || downloadVerified;
  const failures = pinFailures(target.id);
  if (failures.length > 0) throw new Error(`invalid pins: ${failures.join('; ')}`);
  const edbPin = target.pins.find((pin) => pin.id === 'postgresql-19-macos');
  const pgvectorPin = target.pins.find((pin) => pin.id === 'pgvector-0.8.7-source');
  if (!edbPin) throw new Error('pin postgresql-19-macos is missing from the macos target');
  if (!pgvectorPin) {
    throw new Error('pin pgvector-0.8.7-source is missing from the macos target');
  }

  const nodeTar = download({
    id: 'node',
    version: target.node.version,
    sha256: target.node.sha256,
    url: target.node.url,
  });
  const edbZip = download(edbPin);
  const pgvectorTar = download(pgvectorPin);

  stageMacosNode(nodeTar, root, run, { ...deps, target });
  stageMacosPostgres(edbZip, root, run, { ...deps, target });
  const pgvectorOutputs = buildPgvectorMacos(root, pgvectorTar, run, { ...deps, target });

  const stageOptions = deps.stageOptions || {};
  const staged = stageRuntime(root, { ...stageOptions, target, run: stageOptions.run || run });
  pruneRuntime(root, target.id);

  const schemaEngineRel = staged && staged.schemaEngine;
  if (!schemaEngineRel) throw new Error('runtime staging did not record a schema engine');
  const schemaEnginePath = path.join(root, schemaEngineRel);
  if (!fs.existsSync(schemaEnginePath)) {
    throw new Error(`runtime staging did not produce ${schemaEngineRel}`);
  }
  const rrfRel = 'runtime/server/native/rrf.node';
  const rrfPath = path.join(root, rrfRel);
  if (!fs.existsSync(rrfPath)) {
    throw new Error(`runtime staging is missing ${rrfRel}`);
  }

  const serverModules = path.join(root, 'runtime', 'server', 'node_modules');
  const collectorModules = path.join(root, 'runtime', 'collector', 'node_modules');
  const manifest = mergeManifest(
    root,
    macosManifest(target, {
      pgvectorOutputs,
      schemaEngine: schemaEngineRel,
      schemaEngineSha256: sha256File(schemaEnginePath),
      schemaEngineVersion: '7.10.1',
      rrfNode: rrfRel,
      rrfNodeSha256: sha256File(rrfPath),
      rrfNodeVersion: '0.1.0',
      sharpSha256: sha256IfExists(path.join(serverModules, 'sharp', 'package.json')),
      onnxSha256: sha256IfExists(
        path.join(
          collectorModules,
          'onnxruntime-node',
          'bin',
          'napi-v6',
          'darwin',
          'arm64',
          'onnxruntime_binding.node',
        ),
      ),
      lancedbSha256: sha256IfExists(
        path.join(collectorModules, '@lancedb', 'lancedb-darwin-arm64', 'package.json'),
      ),
    }),
  );
  console.log(`payload: macOS ${target.arch} assembled (${manifest.artifacts.length} artifacts)`);
  return manifest;
}

/* ─────────────────────────── runtime staging ────────────────────────── */

function planRuntimeStaging(root = SRC_TAURI) {
  return [
    {
      kind: 'deploy',
      package: '@simmetric-chat/server',
      to: path.join(root, 'runtime', 'server'),
    },
    {
      kind: 'deploy',
      package: '@simmetric-chat/collector',
      to: path.join(root, 'runtime', 'collector'),
    },
    {
      kind: 'copy',
      from: path.join(REPO_ROOT, 'packages', 'frontend', '.output'),
      to: path.join(root, 'runtime', 'frontend', '.output'),
      produces: 'pnpm build',
    },
    {
      kind: 'copy',
      from: path.join(REPO_ROOT, 'packages', 'server', 'node_modules', '.prisma'),
      to: path.join(root, 'runtime', 'server', 'node_modules', '.prisma'),
      produces: 'pnpm db:generate',
    },
    {
      kind: 'copy',
      from: path.join(REPO_ROOT, 'packages', 'wasm-core-node', 'native', 'rrf.node'),
      to: path.join(root, 'runtime', 'server', 'native', 'rrf.node'),
      produces: 'pnpm --filter @simmetric-chat/wasm-core-node build',
    },
    {
      kind: 'copy',
      from: path.join(REPO_ROOT, 'packages', 'server', 'assets', 'ocr', 'tessdata'),
      to: path.join(root, 'runtime', 'assets', 'ocr', 'tessdata'),
      produces: 'git checkout packages/server/assets/ocr/tessdata',
    },
    {
      kind: 'models',
      to: path.join(root, 'runtime', 'models'),
    },
  ];
}

function assertSource(from, produces) {
  if (fs.existsSync(from)) return;
  throw new Error(`missing runtime input: ${rel(from)}; produce it with: ${produces}`);
}

function stageSharp(root, run = runCommand, target = targetDescriptor('linux-x64')) {
  const sharpDir = path.join(root, 'runtime', 'server', 'node_modules', 'sharp');
  if (!fs.existsSync(sharpDir)) {
    throw new Error(
      'runtime/server/node_modules/sharp is missing from the deployed server tree; pnpm deploy must ship sharp',
    );
  }
  const nodeBin = path.join(root, 'binaries', target.nodeBinaryName);
  if (!fs.existsSync(nodeBin)) {
    throw new Error(`missing bundled Node: ${rel(nodeBin)}; run --payload first`);
  }
  const result = run(
    nodeBin,
    ['-e', 'require("sharp"); process.stdout.write("SHARP_OK")'],
    { cwd: path.join(root, 'runtime', 'server') },
  );
  if (result.error) throw result.error;
  if (result.status !== 0 || !String(result.stdout || '').includes('SHARP_OK')) {
    throw new Error(
      `runtime/server/node_modules/sharp did not load (exit ${result.status}): ${result.stderr || ''}`,
    );
  }
  const out = String(result.stdout).trim();
  if (out) console.log(out);
  return out;
}

function findSchemaEngines(baseDir) {
  const found = new Map();
  const visited = new Set();

  function walk(dir) {
    let real;
    try {
      real = fs.realpathSync(dir);
    } catch {
      return;
    }
    if (visited.has(real)) return;
    visited.add(real);

    let entries;
    try {
      entries = fs.readdirSync(real, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const full = path.join(real, entry.name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (/^schema-engine-/.test(entry.name) && stat.isFile()) {
        try {
          const realFile = fs.realpathSync(full);
          found.set(realFile, realFile);
        } catch {
          // A dangling symlink is not a usable engine.
        }
      } else if (stat.isDirectory()) {
        walk(full);
      }
    }
  }

  if (fs.existsSync(baseDir)) walk(baseDir);
  return [...found.values()];
}

function stagePrismaEngine(root) {
  const nodeModules = path.join(root, 'runtime', 'server', 'node_modules');
  const candidates = findSchemaEngines(nodeModules);
  if (candidates.length !== 1) {
    const shown = candidates.length === 0 ? '(none)' : candidates.map(rel).join(', ');
    throw new Error(
      `expected exactly one schema-engine-* under ${rel(nodeModules)}, found ${candidates.length}: ${shown}`,
    );
  }

  const source = candidates[0];
  const name = path.basename(source);
  const destDir = path.join(root, 'runtime', 'server', 'prisma-engine');
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, name);
  fs.copyFileSync(source, dest);
  fs.chmodSync(dest, fs.statSync(source).mode & 0o777);
  return name;
}

function findFile(dir, basename) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = findFile(full, basename);
      if (nested) return nested;
    } else if (entry.name === basename) {
      return full;
    }
  }
  return undefined;
}

function stageSeed(root, run = runCommand, target = targetDescriptor('linux-x64')) {
  const seedSource = path.join(REPO_ROOT, 'packages', 'server', 'prisma', 'seed.ts');
  if (!fs.existsSync(seedSource)) {
    throw new Error(`missing seed source: ${rel(seedSource)}`);
  }
  const tsc = path.join(REPO_ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tsc)) {
    throw new Error('missing TypeScript compiler: node_modules/typescript/bin/tsc (run pnpm install)');
  }
  const targetNode = path.join(root, 'binaries', target.nodeBinaryName);
  const node = fs.existsSync(targetNode) ? targetNode : process.execPath;

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-seed-'));
  try {
    const result = run(
      node,
      [
        tsc,
        seedSource,
        '--module',
        'commonjs',
        '--target',
        'ES2022',
        '--esModuleInterop',
        '--skipLibCheck',
        '--noEmitOnError',
        'false',
        '--outDir',
        outDir,
      ],
      { cwd: REPO_ROOT },
    );
    // `--noEmitOnError false` still emits with type errors; the emitted file is
    // the success signal, not the compiler exit code.
    const emitted = findFile(outDir, 'seed.js');
    if (!emitted) {
      throw new Error(`tsc produced no seed.js\n${result.stderr || ''}`);
    }
    const dest = path.join(root, 'runtime', 'server', 'dist', 'prisma', 'seed.js');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(emitted, dest);
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

function sha256Tree(root) {
  const files = {};
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const key = path.relative(root, full).split(path.sep).join('/');
        files[key] = sha256File(full);
      }
    }
  }
  walk(root);
  return files;
}

function verifyModelManifest(dest, manifest) {
  const expectedRevisions = {
    [MODEL_ID]: MODEL_REVISION,
    [MODEL_RERANKER_ID]: MODEL_RERANKER_REVISION,
  };
  for (const model of manifest.models || []) {
    if (expectedRevisions[model.id] && model.revision !== expectedRevisions[model.id]) {
      throw new Error(
        `model cache ${rel(dest)} was staged from revision ${model.revision}, expected ${expectedRevisions[model.id]}`,
      );
    }
  }
  for (const [key, expected] of Object.entries(manifest.files || {})) {
    const file = path.join(dest, key);
    if (!checksumMatches(file, expected)) {
      throw new Error(`model cache ${rel(file)} does not match MANIFEST.json (offline re-run must not download)`);
    }
  }
}

/**
 * transformers.js writes a `<revision>/` subdirectory when the download pins a
 * revision, but the collector loads the model by id and resolves the default
 * layout (`Xenova/<id>/onnx/...`). Move the pinned tree up so the offline cache
 * answers the loader; the bytes stay the ones the pin selected.
 */
const REVISION_DIR_RE = /^[0-9a-f]{40}$/;

function flattenRevisionDirs(modelDir) {
  if (!fs.existsSync(modelDir)) return 0;
  let moved = 0;
  for (const entry of fs.readdirSync(modelDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !REVISION_DIR_RE.test(entry.name)) continue;
    const pinned = path.join(modelDir, entry.name);
    for (const child of fs.readdirSync(pinned)) {
      const from = path.join(pinned, child);
      const to = path.join(modelDir, child);
      // The default-branch config.json already exists at the parent (the same
      // bytes); replace it so the rename never collides.
      if (fs.existsSync(to)) fs.rmSync(to, { recursive: true, force: true });
      fs.renameSync(from, to);
      moved += 1;
    }
    fs.rmdirSync(pinned);
  }
  return moved;
}

/**
 * Populate `runtime/models` with the pinned HuggingFace cache. A target with
 * `localRag: false` (macos-x64: onnxruntime-node 1.30.0 and
 * @lancedb/lancedb 0.42.1 publish no darwin/x64 binaries) cannot load local
 * models, and on the x64 host the transformers pipeline fails closed on the
 * missing onnxruntime binding. Such a target stages only an explicit
 * no-local-RAG `MANIFEST.json`, so the shared `runtime/models` resource
 * mapping and verify-bundle's models/MANIFEST.json requirement stay valid.
 */
function resolveModels(dest, target = targetDescriptor('linux-x64')) {
  const manifestPath = path.join(dest, 'MANIFEST.json');
  if (target.localRag === false) {
    fs.rmSync(dest, { recursive: true, force: true });
    fs.mkdirSync(dest, { recursive: true });
    const manifest = {
      localRag: false,
      limitations: ['local-onnx-embeddings-unavailable', 'local-lancedb-unavailable'],
      models: [],
      files: {},
    };
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`models cache not staged for ${target.id}: local RAG is unavailable on this target`);
    return manifest;
  }
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    verifyModelManifest(dest, manifest);
    console.log(`models cache verified offline: ${rel(dest)}`);
    return manifest;
  }

  fs.mkdirSync(dest, { recursive: true });
  const script = [
    "import { env, pipeline } from '@huggingface/transformers';",
    'const cacheDir = process.env.MODEL_CACHE_DIR;',
    'env.allowRemoteModels = true;',
    'env.allowLocalModels = true;',
    'env.cacheDir = cacheDir;',
    `await pipeline('feature-extraction', '${MODEL_ID}', { dtype: 'q8', revision: '${MODEL_REVISION}' });`,
    `await pipeline('text-classification', '${MODEL_RERANKER_ID}', { dtype: 'q8', revision: '${MODEL_RERANKER_REVISION}' });`,
  ].join('\n');

  const result = runCommand(process.execPath, ['--input-type=module', '-e', script], {
    cwd: path.join(REPO_ROOT, 'packages', 'collector'),
    env: { ...process.env, MODEL_CACHE_DIR: dest, HF_ALLOW_REMOTE_MODELS: 'true' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`model cache population failed\n${result.stderr || ''}`);
  }
  for (const id of [MODEL_ID, MODEL_RERANKER_ID]) {
    const moved = flattenRevisionDirs(path.join(dest, id));
    if (moved > 0) console.log(`models cache: flattened ${moved} pinned files for ${id}`);
  }
  const manifest = {
    models: [
      { id: MODEL_ID, revision: MODEL_REVISION },
      { id: MODEL_RERANKER_ID, revision: MODEL_RERANKER_REVISION },
    ],
    files: sha256Tree(dest),
  };
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function materializeSymlinks(root = SRC_TAURI) {
  const staged = path.join(root, 'runtime');
  if (!fs.existsSync(staged)) return 0;

  const links = [];
  const stack = [staged];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const name of fs.readdirSync(dir)) {
      // `.bin` holds CLI shims only; the boot path runs node_modules/... paths
      // directly, and a shim copy would reintroduce statically linked tools
      // (esbuild) to linuxdeploy's ELF scan.
      if (name === '.bin') continue;
      const full = path.join(dir, name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) links.push(full);
      else if (stat.isDirectory()) stack.push(full);
    }
  }

  let replaced = 0;
  for (const link of links) {
    let target;
    try {
      target = fs.realpathSync(link);
    } catch {
      continue; // dangling — removeDanglingSymlinks owns it
    }
    if (!target.startsWith(`${staged}${path.sep}`)) {
      // The private sibling stubs resolve outside the tree. Leave the link:
      // Tauri drops it, and private code must never enter the community
      // artifact.
      console.log(`leaving out-of-tree symlink ${rel(link)}`);
      continue;
    }
    const targetStat = fs.statSync(target);
    fs.unlinkSync(link);
    fs.cpSync(target, link, {
      recursive: targetStat.isDirectory(),
      force: true,
      dereference: true,
    });
    if (targetStat.isFile()) fs.chmodSync(link, targetStat.mode & 0o777);
    replaced += 1;
  }
  if (replaced > 0) {
    console.log(`materialized ${replaced} symlink(s) for the Tauri resource copy`);
  }
  return replaced;
}

/**
 * Dev-only trees inside the deployed packages. None is read by the boot path:
 * `dist/` is the entrypoint, `node_modules` the dependency tree, and the
 * writable state lives in `~/.local/share/simmetric-chat` (D-07).
 */
const PRUNE_RUNTIME_DIRS = [
  'runtime/server/coverage',
  'runtime/server/storage',
  'runtime/server/.turbo',
  'runtime/server/.jest-cache',
  'runtime/server/.jest-cache-int',
  'runtime/server/src',
  // NOT pruned: `prisma/build/cli.js` eagerly requires `@prisma/dev/internal/state`
  // and `@prisma/studio-core/data/*` at module load, so removing either breaks
  // every CLI invocation, including `migrate deploy`.
  'runtime/collector/coverage',
  'runtime/collector/storage',
  'runtime/collector/.turbo',
  'runtime/collector/.jest-cache',
  'runtime/collector/.jest-cache-int',
  'runtime/collector/src',
];

/**
 * Platform-specific native payloads for the wrong OS/arch. The artifact is a
 * Linux x86_64 build (D-11); keep only `napi-v6/linux/x64` in every
 * `onnxruntime-node` copy, including the one nested under `@lancedb/lancedb`.
 */
const PRUNE_ONNX_PLATFORMS = ['darwin', 'win32', path.join('linux', 'arm64')];

/**
 * Declarative target table (D-01). Every staging, pin validation and check
 * entry point resolves its target through this single descriptor, so unknown
 * targets fail closed instead of silently falling back to Linux.
 */
const TARGETS = {
  'linux-x64': {
    id: 'linux-x64',
    os: 'linux',
    arch: 'x64',
    targetTriple: 'x86_64-unknown-linux-gnu',
    nodeBinaryName: NODE_BIN_NAME,
    node: {
      version: NODE_VERSION,
      sha256: NODE_SHA256,
      url: NODE_URL,
    },
    pins: PG_ARTIFACTS,
    runtimeLibs: RUNTIME_LIB_ARTIFACTS,
    pgLayout: {
      root: 'runtime/pg',
      bin: 'usr/lib/postgresql/19/bin',
      share: 'usr/share/postgresql/19',
      lib: 'usr/lib/x86_64-linux-gnu',
    },
    pruneOnnx: PRUNE_ONNX_PLATFORMS,
  },
  'windows-x64': {
    id: 'windows-x64',
    os: 'windows',
    arch: 'x64',
    targetTriple: 'x86_64-pc-windows-msvc',
    nodeBinaryName: 'simmetric-node-x86_64-pc-windows-msvc.exe',
    node: {
      version: WINDOWS_NODE_VERSION,
      sha256: WINDOWS_NODE_SHA256,
      url: WINDOWS_NODE_URL,
    },
    pins: WINDOWS_PINS,
    runtimeLibs: [],
    pgLayout: {
      root: 'runtime/pg',
      bin: 'bin',
      share: 'share',
      lib: 'lib',
    },
    pruneOnnx: ['darwin', 'linux'],
  },
  'macos-arm64': {
    id: 'macos-arm64',
    os: 'macos',
    arch: 'arm64',
    targetTriple: 'aarch64-apple-darwin',
    nodeBinaryName: 'simmetric-node-aarch64-apple-darwin',
    node: {
      version: MACOS_NODE_VERSION,
      sha256: MACOS_NODE_SHA256.arm64,
      url: macosNodeUrl('arm64'),
    },
    pins: MACOS_PINS,
    runtimeLibs: [],
    pgLayout: {
      root: 'runtime/pg',
      bin: 'bin',
      share: 'share/postgresql',
      lib: 'lib',
    },
    localRag: true,
    // Keep darwin/arm64; drop linux, win32 and the other darwin arch.
    pruneOnnx: ['linux', 'win32', 'darwin/x64'],
  },
  'macos-x64': {
    id: 'macos-x64',
    os: 'macos',
    arch: 'x64',
    targetTriple: 'x86_64-apple-darwin',
    nodeBinaryName: 'simmetric-node-x86_64-apple-darwin',
    node: {
      version: MACOS_NODE_VERSION,
      sha256: MACOS_NODE_SHA256.x64,
      url: macosNodeUrl('x64'),
    },
    pins: MACOS_PINS,
    runtimeLibs: [],
    pgLayout: {
      root: 'runtime/pg',
      bin: 'bin',
      share: 'share/postgresql',
      lib: 'lib',
    },
    // onnxruntime-node 1.30.0 and @lancedb/lancedb 0.42.1 publish no darwin/x64
    // binaries; x64 builds with pgvector + external embeddings only.
    localRag: false,
    pruneOnnx: ['linux', 'win32', 'darwin/arm64'],
  },
};

function supportedTargetIds() {
  return Object.keys(TARGETS).join(', ');
}

/**
 * Map a host platform/arch onto a supported target id. Linux and Windows keep
 * their single x64 target; darwin resolves the two native architectures
 * explicitly (no universal binary, D-01) and fails closed on any other arch.
 */
function hostTargetFor(platform, arch) {
  if (platform === 'linux') return 'linux-x64';
  if (platform === 'win32') return 'windows-x64';
  if (platform === 'darwin') {
    if (arch === 'arm64') return 'macos-arm64';
    if (arch === 'x64') return 'macos-x64';
    throw new Error(
      `unsupported darwin architecture "${arch}" (supported: arm64, x64; targets: ${supportedTargetIds()})`,
    );
  }
  throw new Error(
    `unsupported host platform "${platform}" (supported targets: ${supportedTargetIds()})`,
  );
}

function targetDescriptor(targetId) {
  const target = TARGETS[targetId];
  if (!target) {
    throw new Error(`unknown target "${targetId}" (supported: ${supportedTargetIds()})`);
  }
  return target;
}

/**
 * Resolve the selected target from `--target <os>-<arch>` or `--os` + `--arch`.
 * With no target flags the host platform/arch map fail-closed (linux →
 * linux-x64, win32 → windows-x64, darwin → macos-arm64|macos-x64); any other
 * host or darwin architecture fails naming the value.
 */
function resolveTarget(argv = [], host = process) {
  let targetId;
  let os;
  let arch;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = argv[i + 1];
    if (arg === '--target') {
      if (!value || value.startsWith('--')) throw new Error('--target requires an id (<os>-<arch>)');
      targetId = value;
      i += 1;
    } else if (arg === '--os') {
      if (!value || value.startsWith('--')) throw new Error('--os requires an operating system');
      os = value;
      i += 1;
    } else if (arg === '--arch') {
      if (!value || value.startsWith('--')) throw new Error('--arch requires an architecture');
      arch = value;
      i += 1;
    }
  }

  if (targetId !== undefined) {
    if (os !== undefined || arch !== undefined) {
      throw new Error('choose either --target or --os/--arch, not both');
    }
  } else if (os !== undefined || arch !== undefined) {
    if (os === undefined || arch === undefined) {
      throw new Error('--os and --arch must be given together');
    }
    targetId = `${os}-${arch}`;
  } else {
    targetId = hostTargetFor(host.platform, host.arch);
  }

  return targetDescriptor(targetId);
}

/**
 * The nested `@lancedb/lancedb` copy only; the TOP-LEVEL `onnxruntime-web` must
 * stay. `@huggingface/transformers` imports `onnxruntime-web/webgpu`
 * unconditionally at module load (its onnx backend imports both backends in a
 * fixed order), so removing it breaks the collector even though Node executes
 * the native provider.
 */
const PRUNE_ONNX_WEB = [
  'runtime/collector/node_modules/@lancedb/lancedb/node_modules/onnxruntime-web',
];

/**
 * Lancedb's nested OPTIONAL embedding stack (`@huggingface/transformers` 3 +
 * its onnxruntime-node, ~208 MiB). It serves lancedb's `EmbeddingFunction`
 * helpers only; the collector computes embeddings with its own top-level
 * `@huggingface/transformers` v4 and passes vectors to lancedb. Verified: an
 * ESM import of `@lancedb/lancedb` + `connect()` works without these dirs.
 * Pruning them is what keeps the Windows NSIS datablock under NSIS's 32-bit
 * 2 GiB limit (with the 295 MiB WebView2 offline installer in the bundle).
 */
const PRUNE_NESTED_LANCEDB_DEPS = [
  'runtime/collector/node_modules/@lancedb/lancedb/node_modules/@huggingface',
  'runtime/collector/node_modules/@lancedb/lancedb/node_modules/onnxruntime-node',
  'runtime/collector/node_modules/@lancedb/lancedb/node_modules/onnxruntime-common',
];

/**
 * Prisma 7 ships a WASM query compiler per database provider in three shapes:
 * plain `.js`/`.mjs`, the raw `.wasm`, and the base64-embedded
 * `.wasm-base64.{js,mjs}` used by `@prisma/client/runtime`. The desktop
 * datasource is PostgreSQL only, so every non-PostgreSQL variant is dead data.
 */
const PRISMA_FOREIGN_COMPILER_RE =
  /^query_compiler_(?:fast|small)_bg\.(?:mysql|sqlite|cockroachdb|sqlserver)(?:\.wasm-base64)?\.(?:js|mjs|wasm)$/;

/**
 * `@prisma/studio-core/dist/ui` (~29 MiB) is the browser UI of `prisma studio`,
 * which the desktop never runs (its CLI surface is migrate/seed only). The
 * CLI's eager requires target `studio-core/data/*`, which is kept.
 */
const PRUNE_PRISMA_STUDIO_UI = [
  'runtime/server/node_modules/@prisma/studio-core/dist/ui',
];

/**
 * Prune the staged runtime down to what the desktop boot path reads (Pitfall
 * 14, the 600 MiB `.deb` / 1.0 GiB AppImage budget). Every removal is a
 * dev-only tree, a foreign-platform binary, a source map/type declaration or a
 * build-time tool — never a runtime requirement. The artifact gate and the
 * distro matrix prove the boot path still works.
 * @param {string} root `src-tauri`
 */
function pruneRuntime(root = SRC_TAURI, targetId = 'linux-x64') {
  const target = targetDescriptor(targetId);
  let removedBytes = 0;
  const sizeOf = (target) => {
    try {
      const stat = fs.lstatSync(target);
      if (stat.isFile()) return stat.size;
      if (!stat.isDirectory()) return 0;
      let total = 0;
      for (const name of fs.readdirSync(target)) total += sizeOf(path.join(target, name));
      return total;
    } catch {
      return 0;
    }
  };
  const remove = (target) => {
    if (!fs.existsSync(target)) return;
    removedBytes += sizeOf(target);
    fs.rmSync(target, { recursive: true, force: true });
  };

  for (const rel of PRUNE_RUNTIME_DIRS) remove(path.join(root, rel));
  for (const rel of PRUNE_ONNX_WEB) remove(path.join(root, rel));
  for (const rel of PRUNE_NESTED_LANCEDB_DEPS) remove(path.join(root, rel));
  for (const rel of PRUNE_PRISMA_STUDIO_UI) remove(path.join(root, rel));

  if (target.os === 'windows') {
    // Build-only PostgreSQL inputs: headers served the pgvector build, doc and
    // StackBuilder are installer extras the runtime never reads.
    for (const dirRel of ['runtime/pg/include', 'runtime/pg/doc', 'runtime/pg/StackBuilder']) {
      remove(path.join(root, dirRel));
    }
    // Debug symbols shipped with EDB binaries are not read at runtime.
    const pdbStack = [path.join(root, target.pgLayout.root, target.pgLayout.bin)];
    while (pdbStack.length > 0) {
      const dir = pdbStack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) pdbStack.push(full);
        else if (entry.name.toLowerCase().endsWith('.pdb')) remove(full);
      }
    }
  }

  if (target.os === 'macos') {
    // Build-only PostgreSQL inputs and installer extras the runtime never reads.
    // The license files stay for redistribution notices.
    for (const dirRel of [
      'runtime/pg/include',
      'runtime/pg/doc',
      'runtime/pg/stackbuilder.app',
      'runtime/pg/bin/pg_config',
      'runtime/pg/lib/postgresql/pgxs',
    ]) {
      remove(path.join(root, dirRel));
    }
    const libDir = path.join(root, target.pgLayout.root, target.pgLayout.lib);
    const staticStack = fs.existsSync(libDir) ? [libDir] : [];
    while (staticStack.length > 0) {
      const dir = staticStack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) staticStack.push(full);
        else if (entry.isFile() && entry.name.endsWith('.a')) remove(full);
      }
    }
    // Keep pgvector, plpgsql and the snowball text-search dictionary (initdb's
    // snowball_create.sql and every english/... tsvector load dict_snowball);
    // drop every other extension dylib.
    const pgLibDir = path.join(libDir, 'postgresql');
    if (fs.existsSync(pgLibDir)) {
      for (const entry of fs.readdirSync(pgLibDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.dylib')) continue;
        if (
          entry.name === 'vector.dylib' ||
          entry.name === 'dict_snowball.dylib' ||
          entry.name.startsWith('plpgsql')
        ) {
          continue;
        }
        remove(path.join(pgLibDir, entry.name));
      }
    }
  }

  // Every onnxruntime-node copy: drop foreign-platform directories for the
  // selected target (Linux keeps only linux/x64; Windows keeps win32/x64).
  const stack = [path.join(root, 'runtime')];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === 'onnxruntime-node') {
        const napi = path.join(full, 'bin', 'napi-v6');
        for (const platform of target.pruneOnnx) remove(path.join(napi, platform));
        if (target.os === 'macos' && target.arch === 'x64') {
          // No foreign darwin dir may remain once darwin/arm64 is gone.
          const darwinDir = path.join(napi, 'darwin');
          try {
            if (fs.readdirSync(darwinDir).length === 0) fs.rmdirSync(darwinDir);
          } catch {
            // absent or non-empty
          }
        }
      } else {
        stack.push(full);
      }
    }
  }

  // The @prisma/engines schema-engine-* copy stays: `prisma --version` and the
  // CLI's own resolution name it, and the stable `server/prisma-engine/` copy
  // is what `PRISMA_SCHEMA_ENGINE_BINARY` points at. Removing one of the two
  // risks an engine-less CLI for a ~10 MiB saving.

  // Prisma 7 ships a WASM query compiler per database provider (plain, raw
  // wasm and base64-embedded shapes). The desktop datasource is PostgreSQL
  // only (D-01/D-02): keep postgresql and drop every other provider variant in
  // the client runtime AND in the bundled CLI build.
  for (const dirRel of [
    path.join('runtime', 'server', 'node_modules', '@prisma', 'client', 'runtime'),
    path.join('runtime', 'server', 'node_modules', 'prisma', 'build'),
  ]) {
    const dir = path.join(root, dirRel);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (PRISMA_FOREIGN_COMPILER_RE.test(name)) remove(path.join(dir, name));
    }
  }

  // The browser ONNX backend's WASM assets are fetched only when a web
  // session is created; Node imports the module but runs the native provider.
  // Keep the JS bundle (the import must resolve) and drop the payloads.
  const onnxWeb = path.join(root, 'runtime', 'collector', 'node_modules', 'onnxruntime-web', 'dist');
  if (fs.existsSync(onnxWeb)) {
    for (const name of fs.readdirSync(onnxWeb)) {
      if (name.endsWith('.wasm')) remove(path.join(onnxWeb, name));
    }
  }

  // Source maps, type declarations and package docs are not read at runtime.
  // LICENSE/NOTICE/COPYING stay: redistribution requires them.
  const pruneNames = ['.bin'];
  const pruneSuffixes = ['.map', '.d.ts'];
  const walk = [path.join(root, 'runtime', 'server', 'node_modules'), path.join(root, 'runtime', 'collector', 'node_modules')];
  while (walk.length > 0) {
    const dir = walk.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (pruneNames.includes(entry.name)) remove(full);
        else walk.push(full);
      } else if (pruneSuffixes.some((suffix) => entry.name.endsWith(suffix))) {
        remove(full);
      }
    }
  }

  // linuxdeploy treats a statically linked `esbuild` ELF as fatal; no runtime
  // code imports it (the spike build deletes it for the same reason).
  const esbuild = [path.join(root, 'runtime', 'server', 'node_modules'), path.join(root, 'runtime', 'collector', 'node_modules')];
  while (esbuild.length > 0) {
    const dir = esbuild.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) esbuild.push(full);
      else if (entry.name === 'esbuild' || entry.name.startsWith('esbuild-')) remove(full);
    }
  }

  // Dead native payloads that are optional at runtime or belong to another JS
  // runtime:
  //  - `fsevents` (optional chokidar/tsx macOS watcher) ships a universal,
  //    unsigned binary; chokidar falls back to fs.watch without it.
  //  - `bare-*` packages (hard deps of tar-stream for the Bare runtime) ship
  //    `prebuilds/` for every platform (ios, darwin, linux, android); Node
  //    never loads them (tar-stream's `imports` map picks the Node `fs`
  //    branch).
  const optionalNative = [
    path.join(root, 'runtime', 'server', 'node_modules'),
    path.join(root, 'runtime', 'collector', 'node_modules'),
  ];
  while (optionalNative.length > 0) {
    const dir = optionalNative.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name === 'fsevents') {
        remove(full);
        continue;
      }
      if (entry.name.startsWith('bare-')) remove(path.join(full, 'prebuilds'));
      optionalNative.push(full);
    }
  }

  console.log(`runtime pruned: ${(removedBytes / 1024 / 1024).toFixed(1)} MiB removed`);
  return removedBytes;
}

/**
 * TanStack Start records each route's absolute source path in the server
 * manifest's `filePath`. The runtime keeps only `preloads`/`scripts`/`css`
 * (`getStartManifest` in start-server-core), so the field is informational;
 * rewrite it relative so the shipped desktop tree carries no build-machine
 * path (the verify-bundle gate refuses them).
 */
function stripBuildRootPrefixes(text, root = REPO_ROOT) {
  if (!root) return text;
  // TanStack/Vite manifests emit forward-slash paths even on a Windows runner,
  // where REPO_ROOT is backslash-form: strip both separator representations.
  const variants = new Set([
    root + path.sep,
    root + '/',
    root + '\\',
    root.split('\\').join('/') + '/',
    root.split('/').join('\\') + '\\',
  ]);
  let out = text;
  for (const variant of variants) {
    if (variant.length > 1) out = out.split(variant).join('');
  }
  return out;
}

function scrubFrontendBuildPaths(outputDir) {
  const serverDir = path.join(outputDir, 'server');
  if (!fs.existsSync(serverDir)) return 0;
  let changed = 0;
  for (const name of fs.readdirSync(serverDir)) {
    if (!name.startsWith('_tanstack-start-manifest') || !name.endsWith('.mjs')) continue;
    const file = path.join(serverDir, name);
    const before = fs.readFileSync(file, 'utf8');
    const after = stripBuildRootPrefixes(before);
    if (after !== before) {
      fs.writeFileSync(file, after);
      changed += 1;
      console.log(`normalized ${rel(file)} (build paths removed)`);
    }
  }
  return changed;
}

function pnpmCommand(platform = process.platform) {
  return platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
}

function stageRuntime(root = SRC_TAURI, options = {}) {
  const target = options.target || targetDescriptor('linux-x64');
  const platform = options.platform || process.platform;
  const entries = options.entries || planRuntimeStaging(root);
  const run = options.run || runCommand;
  const models = options.models || resolveModels;
  const seed = options.seed !== false;
  const postDeploy = options.postDeploy !== false;

  for (const entry of entries) {
    if (entry.kind === 'deploy') {
      fs.rmSync(entry.to, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(entry.to), { recursive: true });
      // Hoisted, not isolated: Tauri's resource copier does not follow
      // symlinks, so a pnpm-store `node_modules` arrives in the AppDir empty
      // (express, prisma, sharp all missing). `hoisted` produces a flat tree
      // of real directories the bundler can copy.
      let result;
      if (platform === 'win32') {
        // Node 22+/26 refuses to spawn a `.cmd` file without a shell
        // (CVE-2024-27980), and cmd.exe needs the whole deploy command as one
        // verbatim argument (CR-04).
        const command = `pnpm --filter ${entry.package} deploy --prod --node-linker=hoisted "${entry.to}"`;
        result = run(windowsCmdCommand(options.env), ['/d', '/s', '/c', command], {
          cwd: REPO_ROOT,
          windowsVerbatimArguments: true,
        });
      } else {
        result = run(
          pnpmCommand(platform),
          ['--filter', entry.package, 'deploy', '--prod', '--node-linker=hoisted', entry.to],
          { cwd: REPO_ROOT },
        );
      }
      if (result.error) throw result.error;
      if (result.status !== 0) {
        throw new Error(`pnpm deploy failed for ${entry.package}\n${result.stderr || ''}`);
      }
      if (!fs.existsSync(entry.to)) {
        throw new Error(`pnpm deploy produced no ${rel(entry.to)} for ${entry.package}`);
      }
      console.log(`staged ${rel(entry.to)}`);
    } else if (entry.kind === 'copy') {
      assertSource(entry.from, entry.produces);
      fs.mkdirSync(path.dirname(entry.to), { recursive: true });
      fs.cpSync(entry.from, entry.to, { recursive: true, force: true, dereference: false });
      console.log(`staged ${rel(entry.to)}`);
    } else if (entry.kind === 'models') {
      models(entry.to, target);
    } else {
      throw new Error(`unknown staging kind: ${String(entry.kind)}`);
    }
  }

  scrubFrontendBuildPaths(path.join(root, 'runtime', 'frontend', '.output'));

  if (!postDeploy) return {};

  stageSharp(root, run, target);
  const schemaEngine = stagePrismaEngine(root);
  if (seed) stageSeed(root, run, target);
  materializeSymlinks(root);
  const manifest = mergeManifest(root, {
    ...targetFields(target),
    schemaEngine: path.join('runtime', 'server', 'prisma-engine', schemaEngine).split(path.sep).join('/'),
  });
  console.log('runtime staging complete');
  return manifest;
}

/* ─────────────────────────────── spike ───────────────────────────────── */

const ROOT_PROBE_SCRIPT = `set -euo pipefail
useradd -m -u "\${SPIKE_UID}" spike
chown -R spike:spike /pgdata
chmod 0700 /pgdata
runuser -u spike -- bash /probe/run-spike.sh
`;

const SPIKE_SCRIPT = `set -euo pipefail
test "$(id -u)" -ne 0
ROOT=/sim/runtime/pg
BIN="$ROOT/usr/lib/postgresql/19/bin"
export PATH="$BIN:$PATH"
export LD_LIBRARY_PATH="$ROOT/usr/lib/x86_64-linux-gnu:$ROOT/usr/lib/postgresql/19/lib:\${LD_LIBRARY_PATH:-}"
PGDATA=/pgdata
initdb -D "$PGDATA" -U simmetricchat --auth-local=trust --auth-host=scram-sha-256 --encoding=UTF8 --locale=C.UTF-8 --no-instructions -L "$ROOT/usr/share/postgresql/19"
mkdir -p "$PGDATA/sock"
pg_ctl -D "$PGDATA" -l "$PGDATA/pg.log" -o "-c listen_addresses=127.0.0.1 -p 55432 -c unix_socket_directories=$PGDATA/sock" start
ready=0
for i in $(seq 1 60); do
  if pg_isready -h "$PGDATA/sock" -p 55432 -U simmetricchat >/dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
test "$ready" = "1"
psql -h "$PGDATA/sock" -p 55432 -U simmetricchat -d postgres -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS vector;"
psql -h "$PGDATA/sock" -p 55432 -U simmetricchat -d postgres -v ON_ERROR_STOP=1 -c "CREATE TABLE probe (id int, embedding vector(3));"
psql -h "$PGDATA/sock" -p 55432 -U simmetricchat -d postgres -v ON_ERROR_STOP=1 -c "INSERT INTO probe VALUES (1, '[1,2,3]');"
psql -h "$PGDATA/sock" -p 55432 -U simmetricchat -d postgres -v ON_ERROR_STOP=1 -c "CREATE INDEX probe_hnsw ON probe USING hnsw (embedding vector_cosine_ops) WITH (m=16, ef_construction=64);"
index=$(psql -h "$PGDATA/sock" -p 55432 -U simmetricchat -d postgres -tAc "SELECT indexname FROM pg_indexes WHERE indexname = 'probe_hnsw';")
echo "probe index: $index"
test "$index" = "probe_hnsw"
pg_ctl -D "$PGDATA" -l "$PGDATA/pg.log" stop -m fast -w -t 30
"/sim/binaries/${NODE_BIN_NAME}" --version
echo SPIKE_PAYLOAD_OK
`;

function runSpike() {
  const initdb = path.join(PG_ROOT, 'usr', 'lib', 'postgresql', '19', 'bin', 'initdb');
  const nodeBin = path.join(BINARIES_ROOT, NODE_BIN_NAME);
  if (!fs.existsSync(initdb)) {
    throw new Error('payload is missing initdb; run --payload first');
  }
  if (!fs.existsSync(nodeBin)) {
    throw new Error(`payload is missing ${rel(nodeBin)}; run --payload first`);
  }

  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-spike-'));
  const pgdata = fs.mkdtempSync(path.join(os.tmpdir(), 'tauri-pgdata-'));
  fs.writeFileSync(path.join(probeDir, 'run-root.sh'), ROOT_PROBE_SCRIPT, { mode: 0o755 });
  fs.writeFileSync(path.join(probeDir, 'run-spike.sh'), SPIKE_SCRIPT, { mode: 0o755 });

  const hostUid = typeof process.getuid === 'function' ? process.getuid() : 1000;
  console.log('spike: ubuntu:22.04 container (initdb + pgvector + HNSW + bundled Node)');

  try {
    const result = runCommand(
      'docker',
      [
        'run',
        '--rm',
        '--security-opt',
        'label=disable',
        '-e',
        `SPIKE_UID=${hostUid}`,
        '-v',
        `${SRC_TAURI}:/sim:ro`,
        '-v',
        `${probeDir}:/probe:ro`,
        '-v',
        `${pgdata}:/pgdata`,
        'ubuntu:22.04',
        'bash',
        '/probe/run-root.sh',
      ],
      { timeout: 20 * 60 * 1000 },
    );
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`spike container exited ${String(result.status)}`);
    if (!String(result.stdout || '').includes('SPIKE_PAYLOAD_OK')) {
      throw new Error('spike finished without SPIKE_PAYLOAD_OK');
    }
  } finally {
    try {
      fs.rmSync(probeDir, { recursive: true, force: true });
    } catch {
      // A container-created file owned by another uid is left for the operator.
    }
    try {
      fs.rmSync(pgdata, { recursive: true, force: true });
    } catch {
      // Same as above.
    }
  }
}

/* ─────────────────────────────── check ───────────────────────────────── */

function runCheck(root = SRC_TAURI, targetId = 'linux-x64') {
  const target = targetDescriptor(targetId);
  const failures = [...pinFailures(targetId), ...gitignoreFailures()];

  if (targetId === 'linux-x64') {
    // Byte-identical to the pre-target-table Linux output (D-14).
    for (const artifact of PG_ARTIFACTS) {
      console.log(`artifact ${artifact.id} ${artifact.version} sha256:${artifact.sha256}`);
    }
    console.log(`node ${NODE_VERSION} sha256:${NODE_SHA256}`);
    console.log('runtime-destination src-tauri/runtime/pg');
    for (const entry of planRuntimeStaging(root)) {
      console.log(`runtime-destination ${rel(entry.to)}`);
    }
    console.log('runtime-required src-tauri/runtime/server/node_modules/sharp');
    console.log('runtime-required src-tauri/runtime/server/prisma-engine/schema-engine-*');
  } else {
    console.log(`target ${target.id}`);
    console.log(`target-triple ${target.targetTriple}`);
    for (const artifact of target.pins) {
      console.log(`artifact ${artifact.id} ${artifact.version} sha256:${artifact.sha256}`);
    }
    console.log(`node ${target.node.version} sha256:${target.node.sha256}`);
    console.log(`runtime-destination ${rel(path.join(root, target.pgLayout.root))}`);
    console.log(`runtime-destination ${rel(path.join(root, target.pgLayout.root, target.pgLayout.bin))}`);
    console.log(`runtime-destination ${rel(path.join(root, target.pgLayout.root, target.pgLayout.share))}`);
    console.log(`runtime-destination ${rel(path.join(root, target.pgLayout.root, target.pgLayout.lib))}`);
    console.log(`external-bin ${target.nodeBinaryName}`);
  }

  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    return 1;
  }
  console.log('TAURI_PREPARE_DESKTOP_CHECK_OK');
  return 0;
}

/* ─────────────────────────────── main ────────────────────────────────── */

const MODES = ['check', 'payload', 'spike', 'prune'];

function parseArgs(argv = []) {
  const modes = [];
  const targetFlags = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (MODES.includes(arg.slice(2)) && arg.startsWith('--')) {
      modes.push(arg.slice(2));
    } else if (arg === '--target' || arg === '--os' || arg === '--arch') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      targetFlags.push(arg, value);
      i += 1;
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown argument(s): ${arg}`);
    } else {
      throw new Error(`unexpected argument: ${arg}`);
    }
  }
  if (modes.length > 1) {
    throw new Error(`choose exactly one mode: ${modes.map((mode) => `--${mode}`).join(' ')}`);
  }
  const target = resolveTarget(targetFlags);
  const mode = modes.length === 0 ? 'default' : modes[0];
  if (mode === 'spike' && target.os !== 'linux') {
    throw new Error('--spike runs only in the Linux container target');
  }
  return { mode, targetId: target.id };
}

function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  const { mode, targetId } = parsed;

  try {
    if (mode === 'check') return runCheck(SRC_TAURI, targetId);
    if (mode === 'spike') {
      payload();
      runSpike();
      return 0;
    }
    if (mode === 'prune') {
      pruneRuntime(SRC_TAURI, targetId);
      return 0;
    }
    if (mode === 'payload') {
      payloadFor(targetId, SRC_TAURI);
      return 0;
    }
    if (targetId === 'linux-x64') {
      payload();
      stageRuntime(SRC_TAURI);
      pruneRuntime(SRC_TAURI, targetId);
      return 0;
    }
    payloadFor(targetId, SRC_TAURI);
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

module.exports = {
  REPO_ROOT,
  SRC_TAURI,
  PINS: PG_ARTIFACTS,
  NODE_VERSION,
  NODE_SHA256,
  NODE_BIN_NAME,
  NODE_URL,
  WINDOWS_NODE_VERSION,
  WINDOWS_NODE_SHA256,
  WINDOWS_NODE_URL,
  WINDOWS_PINS,
  MACOS_NODE_VERSION,
  MACOS_NODE_SHA256,
  MACOS_PINS,
  macosNodeUrl,
  VC_RUNTIME_DLLS,
  WINDOWS_PGVECTOR_VERSION,
  TARGETS,
  hostTargetFor,
  assertMacHost,
  payloadMacos,
  MODEL_ID,
  MODEL_RERANKER_ID,
  FEDORA_MISSING_SONAMES,
  REQUIRED_BUNDLED_SONAMES,
  RUNTIME_LIB_ARTIFACTS,
  GITIGNORE_CONTRACT,
  parseArgs,
  resolveTarget,
  pinFailures,
  pinFailuresFor,
  gitignoreFailures,
  sha256File,
  checksumMatches,
  resolveSevenZip,
  windowsCmdCommand,
  parseArchiveListPaths,
  listZipEntries,
  validateArchiveEntries,
  extractZipVerified,
  extractTarGzVerified,
  extractArchiveVerified,
  assertWindowsHost,
  stageWindowsNode,
  stageWindowsPostgres,
  resolveVsInstallationPath,
  resolveVcRedistDir,
  redistVersionFromDir,
  stageWindowsVcRuntime,
  pgvectorBuildCommands,
  resolveVcvars64,
  buildPgvectorWindows,
  isMachOFile,
  extractZipUnixVerified,
  extractTarGzUnixVerified,
  thinMachOBinaries,
  stageMacosNode,
  stageMacosPostgres,
  pgvectorBuildCommandsMacos,
  machoArchName,
  macosPgCflagsForArch,
  buildPgvectorMacos,
  targetFields,
  linuxManifest,
  windowsManifest,
  macosManifest,
  extractDataArchive,
  extractIfVerified,
  planRuntimeStaging,
  assertSource,
  scrubFrontendBuildPaths,
  stripBuildRootPrefixes,
  flattenRevisionDirs,
  stageSharp,
  stageRuntimeLibs,
  removeDanglingSymlinks,
  findSchemaEngines,
  stagePrismaEngine,
  stageSeed,
  resolveModels,
  materializeSymlinks,
  pruneRuntime,
  PRUNE_RUNTIME_DIRS,
  PRUNE_ONNX_PLATFORMS,
  PRUNE_ONNX_WEB,
  stageRuntime,
  pnpmCommand,
  runCheck,
  payload,
  payloadFor,
  runSpike,
  main,
};

if (require.main === module) {
  process.exit(main());
}
