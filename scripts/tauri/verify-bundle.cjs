#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/verify-bundle.cjs — the produced-artifact gate (TAURI-04).
 *
 * It reads the `.deb` and the AppImage under `src-tauri/target/release/bundle`
 * (never the source tree) and proves the bundle is self-sufficient: the Node
 * sidecar, the bundled PostgreSQL 19 + pgvector, `rrf.node`, the tessdata, the
 * model manifest, the generated Prisma client, the Prisma CLI, `sharp` and
 * exactly one `schema-engine-*` live under the resource directory the bundler
 * actually produced. It also refuses build-machine leaks (`/home/` anywhere
 * under the runtime tree) and build-tree RPATH/RUNPATH entries.
 *
 * The resource directory is discovered (`usr/lib/<productName>/pg`) rather than
 * assumed: `productName` is "Simmetric Chat" so the spelling contains a space
 * and may change with the bundler (A4).
 *
 * Zero dependencies. `main()` returns the exit code; helpers are exported for
 * `scripts/tauri-verify-bundle.test.cjs`. The AppImage is extracted with
 * `--appimage-extract`; the artifact itself is never launched unless
 * `--run-check` is passed.
 *
 * Usage:
 *   node scripts/tauri/verify-bundle.cjs
 *   node scripts/tauri/verify-bundle.cjs --bundle-dir <dir> [--run-check]
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const DEFAULT_BUNDLE_DIR = path.join(REPO_ROOT, 'src-tauri', 'target', 'release', 'bundle');

const PG_BINARIES = ['postgres', 'initdb', 'pg_ctl', 'psql'];

/** The files every artifact must carry under its discovered resource root. */
function requiredRuntimePaths(resourceRel) {
  const join = (...parts) => path.join(...parts);
  return [
    join(resourceRel, 'pg', 'usr', 'lib', 'postgresql', '19', 'bin', 'postgres'),
    join(resourceRel, 'pg', 'usr', 'share', 'postgresql', '19', 'extension', 'vector.control'),
    join(resourceRel, 'server', 'native', 'rrf.node'),
    join(resourceRel, 'server', 'assets', 'ocr', 'tessdata', 'ita.traineddata'),
    join(resourceRel, 'server', 'node_modules', 'prisma', 'build', 'index.js'),
    join(resourceRel, 'server', 'node_modules', 'sharp', 'package.json'),
  ];
}

/**
 * The files and directories an extracted Windows payload root must carry
 * (D-03/D-11). `resourceRel` prefixes the list; tests pass ''.
 */
function requiredWindowsPaths(resourceRel = '') {
  const join = (...parts) => path.join(resourceRel, ...parts);
  return [
    join('simmetric-chat.exe'),
    join('simmetric-node.exe'),
    join('MANIFEST.json'),
    join('frontend'),
    // Entrypoints the boot path and migrate::seed_command actually execute;
    // checking them here makes a missing entrypoint fail the gate, not first
    // launch (WR-05).
    join('frontend', '.output', 'server', 'index.mjs'),
    join('collector', 'dist', 'index.js'),
    join('server', 'dist', 'index.js'),
    join('server', 'dist', 'prisma', 'seed.js'),
    join('pg', 'bin', 'postgres.exe'),
    join('pg', 'bin', 'initdb.exe'),
    join('pg', 'bin', 'pg_ctl.exe'),
    join('pg', 'bin', 'psql.exe'),
    join('pg', 'bin', 'pg_isready.exe'),
    join('pg', 'bin', 'vcruntime140.dll'),
    join('pg', 'bin', 'vcruntime140_1.dll'),
    join('pg', 'bin', 'msvcp140.dll'),
    join('pg', 'lib', 'vector.dll'),
    join('pg', 'share', 'extension', 'vector.control'),
    join('pg', 'share', 'extension', 'vector--0.8.7.sql'),
    join('server', 'native', 'rrf.node'),
    join('server', 'assets', 'ocr', 'tessdata', 'ita.traineddata'),
    join('server', 'node_modules', 'prisma', 'build', 'index.js'),
    join('server', 'node_modules', '.prisma', 'client'),
    join('server', 'prisma-engine', 'schema-engine-windows.exe'),
    join('server', 'node_modules', 'sharp', 'package.json'),
    join('server', 'node_modules', '@img', 'sharp-win32-x64', 'package.json'),
    join(
      'collector',
      'node_modules',
      'onnxruntime-node',
      'bin',
      'napi-v6',
      'win32',
      'x64',
      'onnxruntime.dll',
    ),
    join('collector', 'node_modules', '@lancedb', 'lancedb-win32-x64-msvc', 'package.json'),
    join('models', 'MANIFEST.json'),
    join('models', 'Xenova', 'all-MiniLM-L6-v2', 'config.json'),
  ];
}

/**
 * The payload paths a macOS `.app` Contents/Resources root must carry (D-08).
 * `resourceRel` prefixes the list; tests pass ''. arm64 additionally requires
 * the darwin/arm64 ONNX + LanceDB payload; x64 ships without local RAG
 * (onnxruntime-node 1.30.0 and @lancedb/lancedb 0.42.1 publish no darwin/x64).
 */
function requiredMacosPaths(resourceRel = '', arch = 'arm64') {
  const join = (...parts) => path.join(resourceRel, ...parts);
  const paths = [
    join('MANIFEST.json'),
    join('frontend', '.output', 'server', 'index.mjs'),
    join('collector', 'dist', 'index.js'),
    join('server', 'dist', 'index.js'),
    join('server', 'dist', 'prisma', 'seed.js'),
    join('pg', 'bin', 'postgres'),
    join('pg', 'bin', 'initdb'),
    join('pg', 'bin', 'pg_ctl'),
    join('pg', 'bin', 'psql'),
    join('pg', 'bin', 'pg_isready'),
    join('pg', 'lib', 'postgresql', 'vector.dylib'),
    join('pg', 'lib', 'postgresql', 'dict_snowball.dylib'),
    join('pg', 'share', 'postgresql', 'extension', 'vector.control'),
    join('pg', 'share', 'postgresql', 'extension', 'vector--0.8.7.sql'),
    join('pg', 'lib', 'libpq.5.dylib'),
    join('server', 'native', 'rrf.node'),
    join('server', 'assets', 'ocr', 'tessdata', 'ita.traineddata'),
    join('server', 'node_modules', 'prisma', 'build', 'index.js'),
    join('server', 'node_modules', '.prisma', 'client'),
    join('server', 'prisma-engine', arch === 'arm64' ? 'schema-engine-darwin-arm64' : 'schema-engine-darwin'),
    join('server', 'node_modules', 'sharp', 'package.json'),
    join('server', 'node_modules', '@img', `sharp-darwin-${arch}`, 'package.json'),
    join('models', 'MANIFEST.json'),
  ];
  if (arch === 'arm64') {
    paths.push(
      join(
        'collector',
        'node_modules',
        'onnxruntime-node',
        'bin',
        'napi-v6',
        'darwin',
        'arm64',
        'onnxruntime_binding.node',
      ),
      join(
        'collector',
        'node_modules',
        'onnxruntime-node',
        'bin',
        'napi-v6',
        'darwin',
        'arm64',
        'libonnxruntime.1.30.0.dylib',
      ),
      join('collector', 'node_modules', '@lancedb', 'lancedb-darwin-arm64', 'package.json'),
    );
  }
  return paths;
}

const MACOS_MANIFEST_EXPECTATIONS = {
  arm64: {
    arch: 'arm64',
    targetTriple: 'aarch64-apple-darwin',
    nodeSha256: 'aec2514ea1ceb2ba52455e9ec65986f6749a06dd759e5db2a72e6889668c9735',
    schemaEngine: 'schema-engine-darwin-arm64',
    localRag: true,
  },
  x64: {
    arch: 'x64',
    targetTriple: 'x86_64-apple-darwin',
    nodeSha256: '82bb96078a24ca50b9c9a38f2379e6be6d87171fcd400fc14c8934b3bce96e2f',
    schemaEngine: 'schema-engine-darwin',
    localRag: false,
  },
};

/** The pinned macOS payload hashes the manifest must record (D-02). */
const MACOS_PINNED_SHA256 = [
  {
    id: 'EDB PostgreSQL 19.0-3 macOS zip',
    sha256: '502ccd3c4ebf4550eca9b4d81f9ecc822a3bbf261ddc1dbd33407a6dfa9d375b',
  },
  {
    id: 'pgvector 0.8.7 source',
    sha256: 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
  },
];

/**
 * Validate the macOS MANIFEST.json schema, pinned hashes, arch-specific
 * schema engine and local-RAG claim (D-02/D-08). When `root` is supplied the
 * on-disk runtime file hashes are recomputed too.
 */
function validateMacosManifest(manifest, arch = 'arm64', root = undefined) {
  const failures = [];
  const expectation = MACOS_MANIFEST_EXPECTATIONS[arch];
  if (!expectation) {
    return [`unknown macos arch ${JSON.stringify(arch)} (expected arm64 or x64)`];
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['MANIFEST.json must be a JSON object'];
  }
  if (manifest.os !== 'macos') {
    failures.push(`os is ${JSON.stringify(manifest.os)}, expected "macos"`);
  }
  if (manifest.arch !== expectation.arch) {
    failures.push(`arch is ${JSON.stringify(manifest.arch)}, expected ${JSON.stringify(expectation.arch)}`);
  }
  if (manifest.targetTriple !== expectation.targetTriple) {
    failures.push(
      `targetTriple is ${JSON.stringify(manifest.targetTriple)}, expected ${JSON.stringify(expectation.targetTriple)}`,
    );
  }
  if (manifest.localRag !== expectation.localRag) {
    failures.push(
      `localRag is ${JSON.stringify(manifest.localRag)}, expected ${JSON.stringify(expectation.localRag)} for ${arch}`,
    );
  }
  if (arch === 'x64') {
    if (!Array.isArray(manifest.limitations) || manifest.limitations.length === 0) {
      failures.push('limitations must be a non-empty array for macos-x64');
    }
  }
  if (manifest.limitations !== undefined && !Array.isArray(manifest.limitations)) {
    failures.push('limitations must be an array when present');
  }

  const artifacts = manifest.artifacts;
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    failures.push('artifacts must be a non-empty array');
  } else {
    artifacts.forEach((entry, index) => {
      const name =
        entry && typeof entry === 'object' && entry.artifact
          ? String(entry.artifact)
          : `artifacts[${index}]`;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        failures.push(`${name} must be a JSON object`);
        return;
      }
      if (typeof entry.version !== 'string' || entry.version.trim() === '') {
        failures.push(`${name}: version is missing or empty`);
      }
      if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        failures.push(`${name}: sha256 is not 64 lowercase hex characters`);
      }
      if (typeof entry.extractedTo !== 'string' || entry.extractedTo.trim() === '') {
        failures.push(`${name}: extractedTo is missing or empty`);
      }
      if (entry.os !== undefined && entry.os !== 'macos') {
        failures.push(`${name}: os is ${JSON.stringify(entry.os)}, expected "macos"`);
      }
      if (entry.arch !== undefined && entry.arch !== expectation.arch) {
        failures.push(
          `${name}: arch is ${JSON.stringify(entry.arch)}, expected ${JSON.stringify(expectation.arch)}`,
        );
      }
      if (entry.targetTriple !== undefined && entry.targetTriple !== expectation.targetTriple) {
        failures.push(
          `${name}: targetTriple is ${JSON.stringify(entry.targetTriple)}, expected ${JSON.stringify(expectation.targetTriple)}`,
        );
      }
    });
  }

  const recorded = new Set();
  if (Array.isArray(artifacts)) {
    for (const entry of artifacts) {
      if (entry && typeof entry === 'object' && typeof entry.sha256 === 'string') {
        recorded.add(entry.sha256);
      }
    }
  }
  if (manifest.node && typeof manifest.node === 'object' && typeof manifest.node.sha256 === 'string') {
    recorded.add(manifest.node.sha256);
  }
  for (const pin of [
    { id: `Node darwin-${expectation.arch}`, sha256: expectation.nodeSha256 },
    ...MACOS_PINNED_SHA256,
  ]) {
    if (!recorded.has(pin.sha256)) {
      failures.push(`MANIFEST.json does not record the ${pin.id} sha256 ${pin.sha256}`);
    }
  }

  const expectedEngine = expectation.schemaEngine;
  const engine = manifest.schemaEngine;
  if (typeof engine === 'string' && engine.trim() !== '') {
    if (engine.split(/[\\/]/).pop() !== expectedEngine) {
      failures.push(`schemaEngine is ${JSON.stringify(engine)}, expected ${expectedEngine}`);
    }
  } else {
    const listed = Array.isArray(artifacts)
      ? artifacts.some(
          (entry) =>
            entry &&
            typeof entry.extractedTo === 'string' &&
            entry.extractedTo.split(/[\\/]/).pop() === expectedEngine,
        )
      : false;
    if (!listed) {
      failures.push(`schemaEngine is missing; expected ${expectedEngine}`);
    }
  }

  if (root) {
    for (const failure of verifyManifestFileHashes(root, manifest)) failures.push(failure);
  }

  return failures;
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isExecutable(p) {
  try {
    return (fs.statSync(p).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** The single `usr/lib/<productName>` directory that owns a `pg/` payload. */
function discoverResourceDir(treeRoot) {
  const libDir = path.join(treeRoot, 'usr', 'lib');
  if (!isDir(libDir)) return { dir: null, candidates: [] };
  const candidates = fs
    .readdirSync(libDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => isDir(path.join(libDir, name, 'pg')))
    .sort();
  if (candidates.length !== 1) {
    return { dir: null, candidates };
  }
  return { dir: path.join(libDir, candidates[0]), candidates };
}

/** Schema-engine files under `<resource>/server/prisma-engine`. */
function schemaEngines(resourceDir) {
  const dir = path.join(resourceDir, 'server', 'prisma-engine');
  if (!isDir(dir)) return { dir, engines: [], names: [] };
  const engines = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.startsWith('schema-engine-'))
    .map((entry) => entry.name)
    .sort();
  return { dir, engines, names: engines };
}

/** Every `schema-engine-*` file under `dir`, recursively, as relative paths. */
function schemaEngineFiles(dir) {
  const found = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.startsWith('schema-engine-')) {
        found.push(path.relative(dir, full));
      }
    }
  }
  return found.sort();
}

/**
 * Directories whose content this build produces (as opposed to vendor assets:
 * `node_modules` and the PostgreSQL locale catalogs legitimately embed upstream
 * `/home/<maintainer>/...` comments, and the Node runtime embeds `/home/iojs`).
 * A leak in these trees is our build machine's path.
 */
const SCANNED_RUNTIME_DIRS = [
  'server/dist',
  'collector/dist',
  'frontend/.output',
  'server/prisma',
  'server/native',
  'server/assets',
];

/** Usernames whose `/home/<user>/` prefix is a build-machine leak. */
function leakUsers() {
  const users = new Set(['runner']);
  try {
    users.add(os.userInfo().username);
  } catch {
    // No passwd entry: the generic patterns and REPO_ROOT still apply.
  }
  return users;
}

/**
 * Windows build-path markers (D-11, Pitfall 7): user profiles under either
 * separator, the GitHub Actions workspace under any drive and either separator
 * (`D:\a\`, `D:/a/`, `C:\a\`, `C:/a/`) and the build checkout with both
 * separators, matched case-insensitively (WR-04).
 */
function windowsBuildPathHit(file, content, repoRoot, users = []) {
  const name = path.basename(file);
  const lower = content.toLowerCase();

  if (repoRoot) {
    const variants = new Set([repoRoot.replace(/\\/g, '/'), repoRoot.replace(/\//g, '\\')]);
    for (const variant of variants) {
      if (variant && lower.includes(variant.toLowerCase())) {
        return `${name} contains the build checkout ${variant}`;
      }
    }
  }
  for (const user of users) {
    for (const marker of [`C:\\Users\\${user}\\`, `C:/Users/${user}/`]) {
      if (lower.includes(marker.toLowerCase())) {
        return `${name} contains ${marker}`;
      }
    }
  }
  const profileMatch = content.match(/[A-Za-z]:[\\/]Users[\\/][^\\/\s"'<>]+[\\/]/i);
  if (profileMatch) {
    return `${name} contains ${profileMatch[0]}`;
  }
  const workspaceMatch = content.match(/[A-Za-z]:[\\/]a[\\/]/i);
  if (workspaceMatch) {
    return `${name} contains ${workspaceMatch[0]}`;
  }
  return null;
}

/**
 * Read `path` and report whether it embeds the current checkout or a
 * `/home/<build-user>/` path. Vendor example paths such as
 * `/home/ops/.local/...` in a code comment are not a leak. With
 * `options.platform === 'windows'` the Windows markers above apply instead.
 */
function buildPathHit(file, content, repoRoot, users, options = {}) {
  if (options.platform === 'windows') {
    return windowsBuildPathHit(file, content, repoRoot, users);
  }
  if (repoRoot && content.includes(repoRoot)) {
    return `${path.basename(file)} contains the build checkout ${repoRoot}`;
  }
  for (const user of users) {
    const marker = `/home/${user}/`;
    if (content.includes(marker)) {
      return `${path.basename(file)} contains ${marker}`;
    }
  }
  return null;
}

/** Scan the produced runtime trees plus the MANIFEST files for build paths. */
function buildPathLeaks(resourceDir, repoRoot, users = leakUsers()) {
  const targets = SCANNED_RUNTIME_DIRS.map((rel) => path.join(resourceDir, rel)).filter(isDir);
  for (const manifest of [
    path.join(resourceDir, 'MANIFEST.json'),
    path.join(resourceDir, 'models', 'MANIFEST.json'),
    path.join(resourceDir, 'server', 'MANIFEST.json'),
  ]) {
    if (isFile(manifest)) targets.push(manifest);
  }

  const hits = [];
  const stack = targets.slice();
  while (stack.length > 0) {
    const target = stack.pop();
    if (isFile(target)) {
      let content;
      try {
        content = fs.readFileSync(target, 'utf8');
      } catch {
        continue;
      }
      const hit = buildPathHit(target, content, repoRoot, users);
      if (hit) hits.push({ file: target, hit });
      continue;
    }
    let entries;
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(target, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) stack.push(full);
    }
  }
  return hits;
}

/** Scan the Windows runtime trees plus MANIFEST files for Windows build paths. */
function checkWindowsLeaks(resourceDir, repoRoot = REPO_ROOT, users = leakUsers()) {
  const targets = SCANNED_RUNTIME_DIRS.map((rel) => path.join(resourceDir, rel)).filter(isDir);
  for (const manifest of [
    path.join(resourceDir, 'MANIFEST.json'),
    path.join(resourceDir, 'models', 'MANIFEST.json'),
    path.join(resourceDir, 'server', 'MANIFEST.json'),
  ]) {
    if (isFile(manifest)) targets.push(manifest);
  }

  const hits = [];
  const stack = targets.slice();
  while (stack.length > 0) {
    const target = stack.pop();
    if (isFile(target)) {
      let content;
      try {
        content = fs.readFileSync(target, 'utf8');
      } catch {
        continue;
      }
      const hit = buildPathHit(target, content, repoRoot, users, { platform: 'windows' });
      if (hit) hits.push({ file: target, hit });
      continue;
    }
    let entries;
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(target, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) stack.push(full);
    }
  }
  return hits;
}

/** Recursively read every regular file and report those containing `needle`. */
function findBytes(treeRoot, needle) {
  const target = Buffer.from(needle);
  const hits = [];
  const stack = [treeRoot];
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
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      let fd;
      try {
        fd = fs.openSync(full, 'r');
        const chunk = Buffer.allocUnsafe(1 << 20);
        let carry = Buffer.alloc(0);
        for (;;) {
          const read = fs.readSync(fd, chunk, 0, chunk.length, null);
          if (read === 0) break;
          const window = Buffer.concat([carry, chunk.subarray(0, read)]);
          if (window.includes(target)) {
            hits.push(full);
            break;
          }
          carry = window.subarray(Math.max(0, window.length - (target.length - 1)));
        }
      } catch {
        // Unreadable files cannot leak a path into the artifact; skip.
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
    }
  }
  return hits;
}

/** Extract `[value1:value2]` from a `readelf -d` RPATH/RUNPATH line. */
function rpathEntries(line) {
  const marker = line.includes('RUNPATH') ? 'RUNPATH' : 'RPATH';
  if (!line.includes(marker)) return [];
  const match = line.match(/\[(.*)\]\s*$/);
  if (!match) return [];
  return match[1]
    .split(':')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/**
 * Fail-closed RPATH rule: no entry at all, or only `$ORIGIN`-relative entries.
 * Any absolute path (the build tree) is drift (T-265-16).
 */
function rpathFailures(readelfOutput, label) {
  const failures = [];
  for (const line of String(readelfOutput).split(/\r?\n/)) {
    if (!line.includes('RPATH') && !line.includes('RUNPATH')) continue;
    for (const entry of rpathEntries(line)) {
      if (!entry.startsWith('$ORIGIN')) {
        failures.push(`[rpath] ${label}: ${entry} is an absolute build path`);
      }
    }
  }
  return failures;
}

/** Command used to unpack an AppImage without launching the application. */
function appImageExtractCommand(appImagePath) {
  return { command: appImagePath, args: ['--appimage-extract'] };
}

/**
 * Inspect an extracted tree (a `.deb` root or an AppImage `squashfs-root`).
 * @param {string} treeRoot absolute extracted-tree root
 * @param {{label: string, elf?: boolean}} options
 * @returns {{failures: string[], resourceDir: string|null}}
 */
function inspectTree(treeRoot, options = {}) {
  const label = options.label || treeRoot;
  const checkElf = options.elf !== false;
  const fail = [];
  const add = (message) => fail.push(message);
  console.log(`SCAN ${label}`);

  for (const rel of [path.join('usr', 'bin', 'simmetric-chat'), path.join('usr', 'bin', 'simmetric-node')]) {
    if (!isFile(path.join(treeRoot, rel))) add(`[missing] ${label}: ${rel}`);
  }

  const discovered = discoverResourceDir(treeRoot);
  if (!discovered.dir) {
    add(
      `[resource-dir] ${label}: expected exactly one usr/lib/*/pg, found ${discovered.candidates.length}` +
        (discovered.candidates.length ? ` (${discovered.candidates.join(', ')})` : ''),
    );
    return { failures: fail, resourceDir: null };
  }
  const resourceRel = path.relative(treeRoot, discovered.dir);

  for (const required of requiredRuntimePaths(resourceRel)) {
    if (!isFile(path.join(treeRoot, required))) add(`[missing] ${label}: ${required}`);
  }

  // The generated client is a directory of runtime files (Prisma 7 ships the
  // WASM query compiler there); require it to exist and be non-empty.
  const prismaClient = path.join(discovered.dir, 'server', 'node_modules', '.prisma', 'client');
  const prismaClientPresent =
    isFile(prismaClient) || (isDir(prismaClient) && fs.readdirSync(prismaClient).length > 0);
  if (!prismaClientPresent) {
    add(
      `[missing] ${label}: ${path.relative(treeRoot, prismaClient)} is missing or empty`,
    );
  }

  const manifest = path.join(discovered.dir, 'models', 'MANIFEST.json');
  if (!isFile(manifest) || fs.statSync(manifest).size === 0) {
    add(`[manifest] ${label}: ${path.relative(treeRoot, manifest)} is missing or empty`);
  }

  const { dir: engineDir, engines } = schemaEngines(discovered.dir);
  if (engines.length !== 1) {
    add(
      `[schema-engine] ${label}: expected exactly one schema-engine-* under ` +
        `${path.relative(treeRoot, engineDir)}, found ${engines.length}` +
        (engines.length ? ` (${engines.join(', ')})` : ''),
    );
  }

  for (const name of PG_BINARIES) {
    const binary = path.join(discovered.dir, 'pg', 'usr', 'lib', 'postgresql', '19', 'bin', name);
    if (!isFile(binary)) continue;
    if (!isExecutable(binary)) add(`[exec] ${label}: ${path.relative(treeRoot, binary)} is not executable`);
  }

  const leaks = buildPathLeaks(discovered.dir, options.repoRoot || REPO_ROOT, leakUsers());
  for (const leak of leaks) {
    add(`[build-path] ${label}: ${path.relative(treeRoot, leak.file)} — ${leak.hit}`);
  }

  if (checkElf) {
    const postgres = path.join(discovered.dir, 'pg', 'usr', 'lib', 'postgresql', '19', 'bin', 'postgres');
    if (isFile(postgres)) {
      const readelf = spawnSync('readelf', ['-d', postgres], {
        encoding: 'utf8',
        maxBuffer: 16 << 20,
        timeout: 60_000,
      });
      if (readelf.error) {
        add(`[readelf] ${label}: cannot inspect ${path.relative(treeRoot, postgres)}: ${readelf.error.message}`);
      } else if (readelf.status !== 0) {
        add(`[readelf] ${label}: readelf exited ${readelf.status} on ${path.relative(treeRoot, postgres)}`);
      } else {
        for (const message of rpathFailures(readelf.stdout, `${label} postgres`)) add(message);
      }
    }
  }

  return { failures: fail, resourceDir: discovered.dir };
}

/** BFS for the first directory carrying both the app exe and MANIFEST.json. */
function findWindowsRootDir(treeRoot) {
  const queue = [treeRoot];
  while (queue.length > 0) {
    const dir = queue.shift();
    if (isFile(path.join(dir, 'simmetric-chat.exe')) && isFile(path.join(dir, 'MANIFEST.json'))) {
      return dir;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) queue.push(path.join(dir, entry.name));
    }
  }
  return null;
}

/**
 * Locate the Windows payload root under an extracted installer tree. Fails
 * closed when no directory carries both `simmetric-chat.exe` and `MANIFEST.json`.
 */
function discoverWindowsRoot(treeRoot) {
  const dir = findWindowsRootDir(treeRoot);
  if (!dir) {
    throw new Error(
      `no Windows payload root containing simmetric-chat.exe and MANIFEST.json under ${treeRoot}`,
    );
  }
  return dir;
}

function windowsPathExists(p) {
  return isFile(p) || isDir(p);
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/**
 * Recompute the on-disk sha256 of every manifest artifact whose `extractedTo`
 * points at a staged runtime file (`runtime/...`). Directory entries (the
 * pinned archives extracted into `runtime/pg`) are schema-checked only; the
 * sha256File-recorded outputs are verified against the bytes actually shipped
 * (WR-05, D-11).
 */
function verifyManifestFileHashes(root, manifest) {
  const failures = [];
  if (!manifest || !Array.isArray(manifest.artifacts)) return failures;
  for (const entry of manifest.artifacts) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) continue;
    if (typeof entry.extractedTo !== 'string') continue;
    const normalized = entry.extractedTo.replace(/\\/g, '/');
    if (!normalized.startsWith('runtime/')) continue;
    const rel = normalized.slice('runtime/'.length);
    const target = path.join(root, ...rel.split('/'));
    if (isDir(target)) continue;
    if (!isFile(target)) {
      failures.push(`${entry.artifact || 'artifact'}: extractedTo ${entry.extractedTo} is missing`);
      continue;
    }
    const actual = sha256File(target);
    if (actual !== entry.sha256) {
      failures.push(
        `${entry.artifact || 'artifact'}: on-disk sha256 ${actual} does not match MANIFEST.json ${entry.sha256}`,
      );
    }
  }
  return failures;
}

const WINDOWS_MANIFEST_EXPECTATIONS = {
  os: 'windows',
  arch: 'x64',
  targetTriple: 'x86_64-pc-windows-msvc',
};

const WEBVIEW2_OFFLINE_ENTRY = 'MicrosoftEdgeWebView2RuntimeInstaller.exe';

/** The pinned Windows payload hashes the manifest must record (D-02/D-11). */
const WINDOWS_PINNED_SHA256 = [
  {
    id: 'Node win-x64',
    sha256: 'e2edda75bfb089654705cf65a13b58933bfd5f57148e8ebda916f58a2474f1f7',
  },
  {
    id: 'EDB PostgreSQL 19.0 zip',
    sha256: 'f46b3a4e94a932a3627e0ebc88935a13ed61cee9f6c476b6860635a76eb37e80',
  },
  {
    id: 'pgvector 0.8.7 source',
    sha256: 'cac0b10c360f05b2d521200105ba3697e773d4cd3731f5a915a7e37ebe0bea85',
  },
];

/**
 * Validate the Windows MANIFEST.json schema, pinned hashes and schema engine
 * identity (D-03/D-11). Returns failure messages without a label prefix.
 */
function validateWindowsManifest(manifest) {
  const failures = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return ['MANIFEST.json must be a JSON object'];
  }

  for (const [key, expected] of Object.entries(WINDOWS_MANIFEST_EXPECTATIONS)) {
    if (manifest[key] !== expected) {
      failures.push(`${key} is ${JSON.stringify(manifest[key])}, expected ${JSON.stringify(expected)}`);
    }
  }

  const artifacts = manifest.artifacts;
  if (!Array.isArray(artifacts) || artifacts.length === 0) {
    failures.push('artifacts must be a non-empty array');
  } else {
    artifacts.forEach((entry, index) => {
      const name =
        entry && typeof entry === 'object' && entry.artifact
          ? String(entry.artifact)
          : `artifacts[${index}]`;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        failures.push(`${name} must be a JSON object`);
        return;
      }
      if (typeof entry.version !== 'string' || entry.version.trim() === '') {
        failures.push(`${name}: version is missing or empty`);
      }
      if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) {
        failures.push(`${name}: sha256 is not 64 lowercase hex characters`);
      }
      if (typeof entry.extractedTo !== 'string' || entry.extractedTo.trim() === '') {
        failures.push(`${name}: extractedTo is missing or empty`);
      }
      for (const [key, expected] of Object.entries(WINDOWS_MANIFEST_EXPECTATIONS)) {
        if (entry[key] !== undefined && entry[key] !== expected) {
          failures.push(
            `${name}: ${key} is ${JSON.stringify(entry[key])}, expected ${JSON.stringify(expected)}`,
          );
        }
      }
    });
  }

  const recorded = new Set();
  if (Array.isArray(artifacts)) {
    for (const entry of artifacts) {
      if (entry && typeof entry === 'object' && typeof entry.sha256 === 'string') {
        recorded.add(entry.sha256);
      }
    }
  }
  if (manifest.node && typeof manifest.node === 'object' && typeof manifest.node.sha256 === 'string') {
    recorded.add(manifest.node.sha256);
  }
  for (const pin of WINDOWS_PINNED_SHA256) {
    if (!recorded.has(pin.sha256)) {
      failures.push(`MANIFEST.json does not record the ${pin.id} sha256 ${pin.sha256}`);
    }
  }

  const engine = manifest.schemaEngine;
  if (typeof engine !== 'string' || engine.trim() === '') {
    failures.push('schemaEngine is missing; expected schema-engine-windows.exe');
  } else if (engine.split(/[\\/]/).pop() !== 'schema-engine-windows.exe') {
    failures.push(`schemaEngine is ${JSON.stringify(engine)}, expected schema-engine-windows.exe`);
  }

  return failures;
}

/** Require the embedded offline WebView2 installer entry in an NSIS listing. */
function webView2EntryFailures(entries, label = 'installer') {
  if (!Array.isArray(entries)) {
    return [
      `[webview2] ${label}: no NSIS entry listing available to prove the offline WebView2 installer`,
    ];
  }
  const needle = WEBVIEW2_OFFLINE_ENTRY.toLowerCase();
  const found = entries.some((entry) => String(entry).toLowerCase().includes(needle));
  if (found) return [];
  return [
    `[webview2] ${label}: NSIS installer has no ${WEBVIEW2_OFFLINE_ENTRY} entry (offline WebView2 installer missing)`,
  ];
}

/** Fail when a Windows payload contains Linux-only `.deb` or PG layout paths. */
function linuxOnlyArtifactFailures(treeRoot, label = treeRoot) {
  const failures = [];
  const stack = [treeRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const relFwd = path.relative(treeRoot, full).split(path.sep).join('/');
      if (relFwd.includes('usr/lib/postgresql')) {
        failures.push(`[linux-artifact] ${label}: ${relFwd} is a Linux-only usr/lib/postgresql path`);
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.deb')) {
        failures.push(`[linux-artifact] ${label}: ${relFwd} is a Linux-only .deb artifact`);
      }
    }
  }
  return failures.sort();
}

/**
 * Inspect an extracted Windows payload tree (D-11): every required path exists,
 * MANIFEST.json passes schema/pin validation, exactly one Windows schema engine
 * is present, no Windows build-path leaks remain, no Linux-only artifacts ride
 * along and (when supplied) the NSIS listing embeds the offline WebView2
 * installer. Failures are collected, never thrown, so fixtures can assert named
 * failures.
 * @param {string} treeRoot extracted payload root (or a parent containing it)
 * @param {{label?: string, repoRoot?: string, nsisEntries?: string[]}} options
 * @returns {{failures: string[], resourceDir: string|null}}
 */
function inspectWindowsPayload(treeRoot, options = {}) {
  const label = options.label || treeRoot;
  const fail = [];
  const add = (message) => fail.push(message);
  console.log(`SCAN ${label}`);

  // Prefer the tree root itself; fall back to a nested payload root when the
  // fixture/installer extracts into a subdirectory.
  let root = treeRoot;
  if (!isFile(path.join(root, 'simmetric-chat.exe'))) {
    const nested = findWindowsRootDir(treeRoot);
    if (nested) root = nested;
  }

  for (const required of requiredWindowsPaths('')) {
    if (!windowsPathExists(path.join(root, required))) {
      add(`[missing] ${label}: ${required}`);
    }
  }

  const manifestPath = path.join(root, 'MANIFEST.json');
  if (!isFile(manifestPath)) {
    add(`[manifest] ${label}: MANIFEST.json is missing`);
  } else {
    let manifest;
    let parsed = true;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      parsed = false;
      add(`[manifest] ${label}: MANIFEST.json is not valid JSON: ${error.message}`);
    }
    if (parsed) {
      for (const failure of validateWindowsManifest(manifest)) {
        add(`[manifest] ${label}: ${failure}`);
      }
      for (const failure of verifyManifestFileHashes(root, manifest)) {
        add(`[manifest] ${label}: ${failure}`);
      }
    }
  }

  const engineDir = path.join(root, 'server', 'prisma-engine');
  const engines = schemaEngineFiles(engineDir);
  if (engines.length !== 1 || path.basename(engines[0]) !== 'schema-engine-windows.exe') {
    const engineRel = path.relative(root, engineDir).split(path.sep).join('/') || '.';
    add(
      `[schema-engine] ${label}: expected exactly one schema-engine-windows.exe under ${engineRel}, ` +
        `found ${engines.length}` +
        (engines.length ? ` (${engines.map((entry) => path.basename(entry)).join(', ')})` : ''),
    );
  }

  const leaks = checkWindowsLeaks(root, options.repoRoot || REPO_ROOT, leakUsers());
  for (const leak of leaks) {
    add(
      `[build-path] ${label}: ${path.relative(root, leak.file).split(path.sep).join('/')} — ${leak.hit}`,
    );
  }

  for (const failure of linuxOnlyArtifactFailures(root, label)) add(failure);

  if (options.nsisEntries !== undefined) {
    for (const failure of webView2EntryFailures(options.nsisEntries, label)) add(failure);
  }

  return { failures: fail, resourceDir: root };
}

function macosPathExists(p) {
  return isFile(p) || isDir(p);
}

/**
 * Find the single `*.app` bundle under `<bundleDir>/macos`. Returns
 * `{ app, failures }` and never throws.
 */
function discoverMacosApp(bundleDir) {
  const dir = path.join(bundleDir, 'macos');
  let apps = [];
  try {
    apps = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.endsWith('.app'))
      .map((entry) => path.join(dir, entry.name))
      .sort();
  } catch {
    apps = [];
  }
  if (apps.length !== 1) {
    return {
      app: null,
      failures: [
        `[artifact] expected exactly one *.app under ${dir}, found ${apps.length}` +
          (apps.length ? ` (${apps.map((p) => path.basename(p)).join(', ')})` : ''),
      ],
    };
  }
  return { app: apps[0], failures: [] };
}

/**
 * Inspect a macOS `.app` Contents/Resources tree (D-08): required paths,
 * MANIFEST.json schema/pins/on-disk hashes and exactly one matching
 * schema-engine. Failures are collected, never thrown.
 * @param {string} resourceRoot `<app>/Contents/Resources`
 * @param {{label?: string, arch?: 'arm64'|'x64', repoRoot?: string}} options
 * @returns {{failures: string[], resourceDir: string|null}}
 */
function inspectMacosPayload(resourceRoot, options = {}) {
  const label = options.label || resourceRoot;
  const arch = options.arch || 'arm64';
  const fail = [];
  const add = (message) => fail.push(message);
  const root = resourceRoot;
  console.log(`SCAN ${label}`);

  if (!isDir(root)) {
    add(`[missing] ${label}: payload root ${root} is missing`);
    return { failures: fail, resourceDir: null };
  }

  for (const required of requiredMacosPaths('', arch)) {
    if (!macosPathExists(path.join(root, required))) {
      add(`[missing] ${label}: ${required}`);
    }
  }

  const manifestPath = path.join(root, 'MANIFEST.json');
  if (!isFile(manifestPath)) {
    add(`[manifest] ${label}: MANIFEST.json is missing`);
  } else {
    let manifest;
    let parsed = true;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch (error) {
      parsed = false;
      add(`[manifest] ${label}: MANIFEST.json is not valid JSON: ${error.message}`);
    }
    if (parsed) {
      for (const failure of validateMacosManifest(manifest, arch, root)) {
        add(`[manifest] ${label}: ${failure}`);
      }
    }
  }

  const expectedEngine = arch === 'arm64' ? 'schema-engine-darwin-arm64' : 'schema-engine-darwin';
  const engineDir = path.join(root, 'server', 'prisma-engine');
  const engines = schemaEngineFiles(engineDir);
  if (engines.length !== 1 || path.basename(engines[0]) !== expectedEngine) {
    const engineRel = path.relative(root, engineDir).split(path.sep).join('/') || '.';
    add(
      `[schema-engine] ${label}: expected exactly one ${expectedEngine} under ${engineRel}, ` +
        `found ${engines.length}` +
        (engines.length ? ` (${engines.map((entry) => path.basename(entry)).join(', ')})` : ''),
    );
  }

  return { failures: fail, resourceDir: root };
}

// ── macOS Mach-O, leak, foreign-artifact, signing and dmg checks (D-08) ────

const MACHO_CPUTYPE_NAMES = new Map([
  [0x01000007, 'x64'],
  [0x0100000c, 'arm64'],
]);

const MACHO_MAX_MIN_OS = { major: 14, minor: 0, patch: 0 };

/** macOS Mach-O magic values (file-byte order independent). */
function isMachOMagic(buffer) {
  if (!buffer || buffer.length < 4) return false;
  const be = buffer.readUInt32BE(0);
  return (
    be === 0xcafebabe || // FAT_MAGIC
    be === 0xbebafeca || // FAT_CIGAM
    be === 0xcafebabf || // FAT_MAGIC_64
    be === 0xbfbafeca || // FAT_CIGAM_64
    be === 0xfeedface || // MH_MAGIC (big-endian bytes)
    be === 0xcefaedfe || // MH_CIGAM
    be === 0xfeedfacf || // MH_MAGIC_64 (big-endian bytes)
    be === 0xcffaedfe // MH_CIGAM_64
  );
}

function machoArchName(cputype) {
  const key = cputype >>> 0;
  return MACHO_CPUTYPE_NAMES.get(key) || `unknown-0x${key.toString(16)}`;
}

function decodeMachOVersion(packed) {
  return {
    major: (packed >>> 16) & 0xffff,
    minor: (packed >>> 8) & 0xff,
    patch: packed & 0xff,
  };
}

function minOsGreaterThan(minOs, limit = MACHO_MAX_MIN_OS) {
  if (!minOs) return false;
  if (minOs.major !== limit.major) return minOs.major > limit.major;
  if (minOs.minor !== limit.minor) return minOs.minor > limit.minor;
  return minOs.patch > limit.patch;
}

/**
 * Parse one thin Mach-O image between `start` and `end`. Returns null on any
 * short/truncated header or load command so a malformed binary fails closed.
 */
function parseThinMachO(buffer, start, end) {
  if (end - start < 28) return null;
  const be = buffer.readUInt32BE(start);
  const le = buffer.readUInt32LE(start);
  let is64;
  let little;
  if (le === 0xfeedfacf) {
    is64 = true;
    little = true;
  } else if (be === 0xfeedfacf) {
    is64 = true;
    little = false;
  } else if (le === 0xfeedface) {
    is64 = false;
    little = true;
  } else if (be === 0xfeedface) {
    is64 = false;
    little = false;
  } else {
    return null;
  }
  const headerSize = is64 ? 32 : 28;
  if (end - start < headerSize) return null;
  const u32 = (off) => (little ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off));
  const i32 = (off) => (little ? buffer.readInt32LE(off) : buffer.readInt32BE(off));

  const cputype = i32(start + 4);
  const ncmds = u32(start + 16);
  const sizeofcmds = u32(start + 20);
  const cmdsStart = start + headerSize;
  if (cmdsStart + sizeofcmds > end) return null;
  const cmdsEnd = cmdsStart + sizeofcmds;

  let pos = cmdsStart;
  let buildMinOs = null;
  let versionMinOs = null;
  let hasCodeSignature = false;
  for (let i = 0; i < ncmds; i += 1) {
    if (pos + 8 > cmdsEnd) return null;
    const cmd = u32(pos);
    const cmdsize = u32(pos + 4);
    if (cmdsize < 8 || pos + cmdsize > cmdsEnd) return null;
    if (cmd === 0x32 && cmdsize >= 24) {
      // LC_BUILD_VERSION: platform 1 == macOS.
      const platform = u32(pos + 8);
      if (platform === 1) buildMinOs = decodeMachOVersion(u32(pos + 12));
    } else if (cmd === 0x24 && cmdsize >= 16) {
      // LC_VERSION_MIN_MACOSX
      versionMinOs = decodeMachOVersion(u32(pos + 8));
    } else if (cmd === 0x1d && cmdsize >= 16) {
      // LC_CODE_SIGNATURE
      hasCodeSignature = true;
    }
    pos += cmdsize;
  }

  return {
    arch: machoArchName(cputype),
    cputype,
    minOs: buildMinOs || versionMinOs || null,
    hasCodeSignature,
  };
}

/**
 * Pure Mach-O header parser (D-08). Returns null when the buffer is not a
 * Mach-O image or cannot be parsed. Supports FAT_MAGIC/FAT_CIGAM (and the
 * 64-bit fat variants), MH_MAGIC/MH_MAGIC_64, LC_BUILD_VERSION (macOS),
 * LC_VERSION_MIN_MACOSX and LC_CODE_SIGNATURE.
 * @param {Buffer|Uint8Array} input
 * @returns {{architectures: string[], slices: Array<{arch:string, cputype:number, minOs: {major:number, minor:number, patch:number}|null, hasCodeSignature:boolean}>}|null}
 */
function inspectMachO(input) {
  if (!input) return null;
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buffer.length < 4) return null;
  const be = buffer.readUInt32BE(0);

  const isFat =
    be === 0xcafebabe || be === 0xbebafeca || be === 0xcafebabf || be === 0xbfbafeca;
  if (isFat) {
    if (buffer.length < 8) return null;
    const little = be === 0xbebafeca || be === 0xbfbafeca;
    const fat64 = be === 0xcafebabf || be === 0xbfbafeca;
    const u32 = (off) => (little ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off));
    const nfat = u32(4);
    const entrySize = fat64 ? 32 : 20;
    if (nfat === 0 || 8 + nfat * entrySize > buffer.length) return null;
    const slices = [];
    for (let i = 0; i < nfat; i += 1) {
      const off = 8 + i * entrySize;
      let offset;
      let size;
      if (fat64) {
        offset = Number(little ? buffer.readBigUInt64LE(off + 8) : buffer.readBigUInt64BE(off + 8));
        size = Number(little ? buffer.readBigUInt64LE(off + 16) : buffer.readBigUInt64BE(off + 16));
      } else {
        offset = u32(off + 8);
        size = u32(off + 12);
      }
      if (!Number.isFinite(offset) || !Number.isFinite(size) || size < 28) return null;
      if (offset < 0 || offset + size > buffer.length) return null;
      const slice = parseThinMachO(buffer, offset, offset + size);
      if (!slice) return null;
      slices.push(slice);
    }
    return { architectures: slices.map((slice) => slice.arch), slices };
  }

  const thin = parseThinMachO(buffer, 0, buffer.length);
  if (!thin) return null;
  return { architectures: [thin.arch], slices: [thin] };
}

/**
 * Walk every regular file under `root` (string or array of directories, never
 * following symlinks). Files whose first four bytes are Mach-O magic must
 * parse and satisfy: exactly `[expectedArch]`, minOS <= 14.0.0 and, on arm64,
 * a code signature (D-08, T-285-11).
 */
function scanMacosMachOBinaries(root, expectedArch, options = {}) {
  const failures = [];
  if (expectedArch !== 'arm64' && expectedArch !== 'x64') {
    return [`[macho] unknown expected arch ${JSON.stringify(expectedArch)} (expected arm64 or x64)`];
  }
  const roots = Array.isArray(root) ? root : [root];
  const multi = roots.length > 1;
  for (const base of roots) {
    if (!isDir(base)) {
      if (!options.ignoreMissing) failures.push(`[macho] ${base}: directory is missing`);
      continue;
    }
    const stack = [base];
    while (stack.length > 0) {
      const dir = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
          continue;
        }
        if (!entry.isFile()) continue;
        let magic;
        let fd;
        try {
          fd = fs.openSync(full, 'r');
          const head = Buffer.alloc(4);
          const read = fs.readSync(fd, head, 0, 4, 0);
          magic = head.subarray(0, read);
        } catch {
          continue;
        } finally {
          if (fd !== undefined) fs.closeSync(fd);
        }
        if (!isMachOMagic(magic)) continue;
        const relRaw = path.relative(base, full).split(path.sep).join('/');
        const rel = multi ? `${path.basename(base)}/${relRaw}` : relRaw;
        let parsed;
        try {
          parsed = inspectMachO(fs.readFileSync(full));
        } catch (error) {
          failures.push(
            `[macho] ${rel}: cannot read Mach-O: ${error instanceof Error ? error.message : String(error)}`,
          );
          continue;
        }
        if (!parsed) {
          failures.push(`[macho] ${rel}: Mach-O header could not be parsed`);
          continue;
        }
        if (parsed.architectures.length !== 1 || parsed.architectures[0] !== expectedArch) {
          failures.push(
            `[macho] ${rel}: architectures [${parsed.architectures.join(', ')}] do not match expected [${expectedArch}]`,
          );
        }
        for (const slice of parsed.slices) {
          if (!slice.minOs) {
            failures.push(
              `[macho] ${rel}: missing minimum macOS version (LC_BUILD_VERSION/LC_VERSION_MIN_MACOSX)`,
            );
          } else if (minOsGreaterThan(slice.minOs)) {
            failures.push(
              `[macho] ${rel}: minOS ${slice.minOs.major}.${slice.minOs.minor}.${slice.minOs.patch} exceeds ${MACHO_MAX_MIN_OS.major}.${MACHO_MAX_MIN_OS.minor}.${MACHO_MAX_MIN_OS.patch}`,
            );
          }
          if (expectedArch === 'arm64' && !slice.hasCodeSignature) {
            failures.push(
              `[macho] ${rel}: missing LC_CODE_SIGNATURE (arm64 requires a code signature)`,
            );
          }
        }
      }
    }
  }
  return failures;
}

/**
 * macOS build-path leak scan (D-08, T-285-12): the manifest targets plus
 * SCANNED_RUNTIME_DIRS, never the vendor `pg/` tree (EDB embeds
 * /Users/runner/work/postgresql-packaging-foundation legitimately). Matches
 * case-insensitively /Users/<user>/, /Users/runner/work/ and the checkout.
 * Returns hits with resource-relative paths.
 */
function checkMacosLeaks(resourceDir, repoRoot = REPO_ROOT, users = leakUsers()) {
  const targets = SCANNED_RUNTIME_DIRS.map((rel) => path.join(resourceDir, rel)).filter(isDir);
  for (const manifest of [
    path.join(resourceDir, 'MANIFEST.json'),
    path.join(resourceDir, 'models', 'MANIFEST.json'),
    path.join(resourceDir, 'server', 'MANIFEST.json'),
  ]) {
    if (isFile(manifest)) targets.push(manifest);
  }
  const pgDir = path.join(resourceDir, 'pg');
  const hits = [];
  const stack = targets.slice();
  while (stack.length > 0) {
    const target = stack.pop();
    if (target === pgDir || target.startsWith(pgDir + path.sep)) continue;
    if (isFile(target)) {
      let content;
      try {
        content = fs.readFileSync(target, 'utf8');
      } catch {
        continue;
      }
      const rel = path.relative(resourceDir, target).split(path.sep).join('/');
      const lower = content.toLowerCase();
      let hit = null;
      if (repoRoot && lower.includes(repoRoot.toLowerCase())) {
        hit = `contains the build checkout ${repoRoot}`;
      }
      if (!hit && lower.includes('/users/runner/work/')) {
        hit = 'contains /Users/runner/work/';
      }
      if (!hit) {
        for (const user of users) {
          const marker = `/users/${String(user).toLowerCase()}/`;
          if (lower.includes(marker)) {
            hit = `contains /Users/${user}/`;
            break;
          }
        }
      }
      if (!hit) {
        // macOS home paths are `/Users/<name>/` with a capital U. Match the
        // case exactly: lowercase `/users/me/` is a Gmail API route (server
        // dist), not a build-machine path.
        const match = content.match(/\/Users\/[A-Za-z0-9._-]+\//);
        if (match) hit = `contains ${match[0]}`;
      }
      if (hit) hits.push({ file: rel, hit });
      continue;
    }
    let entries;
    try {
      entries = fs.readdirSync(target, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(target, entry.name);
      if (entry.isDirectory()) {
        if (full === pgDir) continue;
        stack.push(full);
      } else if (entry.isFile()) {
        stack.push(full);
      }
    }
  }
  return hits;
}

/**
 * Reject Linux/Windows-only artifacts and bundled web runtimes in a macOS
 * payload (D-08): .deb/.exe/.dll/.so, usr/lib/postgresql, vcruntime,
 * onnxruntime.dll, onnxruntime-node linux/win32 dirs and WebKit/Electron/Chromium.
 */
function checkMacosForeignArtifacts(resourceDir) {
  const hits = [];
  if (!isDir(resourceDir)) return hits;
  const stack = [resourceDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(resourceDir, full).split(path.sep).join('/');
      const relLower = rel.toLowerCase();
      const nameLower = entry.name.toLowerCase();
      const isDirEntry = entry.isDirectory();
      let hit = null;
      if (
        entry.name === 'WebKit.framework' ||
        entry.name === 'Electron Framework' ||
        entry.name === 'Chromium'
      ) {
        hit = `bundled web runtime ${entry.name}`;
      } else if (relLower.includes('usr/lib/postgresql')) {
        hit = 'Linux-only usr/lib/postgresql path';
      } else if (
        isDirEntry &&
        /(?:^|\/)onnxruntime-node\/bin\/napi-v6\/(?:linux|win32)(?:\/|$)/.test(relLower)
      ) {
        hit = 'foreign onnxruntime-node platform directory';
      } else if (/onnxruntime-node\/bin\/napi-v6\/(?:linux|win32)(?:\/|$)/.test(relLower)) {
        hit = 'foreign onnxruntime-node platform path';
      } else if (relLower.includes('vcruntime') || nameLower === 'onnxruntime.dll') {
        hit = 'Windows-only runtime artifact';
      } else if (entry.isFile()) {
        if (nameLower.endsWith('.deb')) hit = 'Linux-only .deb artifact';
        else if (nameLower.endsWith('.exe')) hit = 'Windows-only .exe artifact';
        else if (nameLower.endsWith('.dll')) hit = 'Windows-only .dll artifact';
        else if (nameLower.endsWith('.so')) hit = 'Linux-only .so artifact';
      }
      if (hit) {
        hits.push({ file: rel, hit });
        continue;
      }
      if (isDirEntry) stack.push(full);
    }
  }
  return hits.sort((a, b) => a.file.localeCompare(b.file));
}

function describeCommandFailure(result) {
  if (!result) return 'no result';
  if (result.error) return result.error.message || String(result.error);
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
  const firstLine = output ? output.split(/\r?\n/)[0] : '';
  return `exit ${String(result.status)}${firstLine ? `: ${firstLine}` : ''}`;
}

/**
 * macOS signing/notarization gate (D-06/D-07, T-285-13). `codesign -dv` must
 * report `Authority=Developer ID Application` for a signed artifact; signed
 * requires codesign --verify --deep --strict, spctl --assess and
 * xcrun stapler validate to exit 0. Otherwise the artifact is unsigned and
 * requires UNSIGNED.txt beside the app/dmg and rejects any Developer ID
 * authority. `options.run` is injectable for fixture tests.
 */
function checkMacosSigning(appPath, options = {}) {
  const run = options.run || spawnSync;
  const failures = [];
  const name = path.basename(appPath);
  const report = run('codesign', ['-dv', '--verbose=4', appPath], {
    encoding: 'utf8',
    timeout: 120_000,
    maxBuffer: 16 << 20,
  });
  const reportOutput = `${report && report.stdout ? report.stdout : ''}${report && report.stderr ? report.stderr : ''}`;
  if (report && report.error && reportOutput.trim() === '') {
    return {
      signed: false,
      failures: [
        `[signing] codesign -dv could not run for ${name}: ${report.error.message || report.error}`,
      ],
    };
  }

  const signed = /Authority=Developer ID Application/.test(reportOutput);
  if (signed) {
    const checks = [
      {
        command: 'codesign',
        args: ['--verify', '--deep', '--strict', '--verbose=2', appPath],
        label: 'codesign --verify',
      },
      {
        command: 'spctl',
        args: ['--assess', '--type', 'execute', '--verbose=4', appPath],
        label: 'spctl --assess',
      },
      {
        command: 'xcrun',
        args: ['stapler', 'validate', appPath],
        label: 'xcrun stapler validate',
      },
    ];
    for (const check of checks) {
      const result = run(check.command, check.args, {
        encoding: 'utf8',
        timeout: 120_000,
        maxBuffer: 16 << 20,
      });
      if (!result || result.error || result.status !== 0) {
        failures.push(
          `[signing] ${check.label} failed for ${name}: ${describeCommandFailure(result)}`,
        );
      }
    }
    return { signed: true, failures };
  }

  if (/Authority=Developer ID/.test(reportOutput)) {
    failures.push(
      `[signing] ${name} reports a Developer ID authority but not a Developer ID Application signature`,
    );
  }

  const candidates = [];
  if (options.unsignedLabelPath) {
    candidates.push(options.unsignedLabelPath);
  } else {
    candidates.push(path.join(path.dirname(appPath), 'UNSIGNED.txt'));
    candidates.push(path.resolve(appPath, '..', '..', 'dmg', 'UNSIGNED.txt'));
    if (options.dmgPath) candidates.push(path.join(path.dirname(options.dmgPath), 'UNSIGNED.txt'));
  }
  if (!candidates.some((candidate) => isFile(candidate))) {
    failures.push(
      `[signing] unsigned ${name} requires an UNSIGNED.txt label (checked ${candidates.join(', ')})`,
    );
  }
  return { signed: false, failures };
}

/** Fail-closed macOS dmg size budget: 1.5 GiB (D-07, matching Windows). */
const MACOS_DMG_MAX_BYTES = 1610612736;

/**
 * Stat the macOS dmg and fail closed when it exceeds `maxBytes`. Logs the
 * measured size and returns failure messages (empty when in budget).
 */
function checkMacosDmgSize(dmgPath, maxBytes = MACOS_DMG_MAX_BYTES) {
  const name = path.basename(dmgPath);
  let size;
  try {
    size = fs.statSync(dmgPath).size;
  } catch (error) {
    return [
      `[size] ${name}: cannot stat dmg: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
  const limit = Number.isFinite(maxBytes) ? maxBytes : MACOS_DMG_MAX_BYTES;
  console.log(`SIZE ${name} ${size} bytes (budget ${limit} bytes)`);
  if (size > limit) {
    return [`[size] ${name} is ${size} bytes, over the ${limit} byte budget`];
  }
  return [];
}

/**
 * Find the single `*.dmg` under `<bundleDir>/dmg`. Returns `{ dmg, failures }`
 * and never throws (zero or multiple dmgs fail naming the count).
 */
function discoverMacosDmg(bundleDir) {
  const dir = path.join(bundleDir, 'dmg');
  const dmgs = filesWithSuffix(dir, '.dmg');
  if (dmgs.length !== 1) {
    return {
      dmg: null,
      failures: [
        `[artifact] expected exactly one *.dmg under ${dir}, found ${dmgs.length}` +
          (dmgs.length ? ` (${dmgs.map((p) => path.basename(p)).join(', ')})` : ''),
      ],
    };
  }
  return { dmg: dmgs[0], failures: [] };
}

/**
 * Mount a produced `.dmg` via `hdiutil attach -nobrowse -readonly` into a
 * temp mountpoint, assert `Simmetric Chat.app/Contents/MacOS/simmetric-chat`
 * exists with exactly the target architecture, and always detach in finally.
 * `options.run` is injectable for fixture tests; attach failure fails closed.
 */
function inspectMacosDmg(dmgPath, arch, options = {}) {
  const run = options.run || spawnSync;
  const failures = [];
  const name = path.basename(dmgPath);
  if (arch !== 'arm64' && arch !== 'x64') {
    return { failures: [`[dmg] ${name}: unknown arch ${JSON.stringify(arch)} (expected arm64 or x64)`] };
  }
  const mountpoint = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-dmg-'));
  try {
    const attach = run(
      'hdiutil',
      ['attach', '-nobrowse', '-readonly', '-mountpoint', mountpoint, dmgPath],
      { encoding: 'utf8', timeout: 180_000, maxBuffer: 16 << 20 },
    );
    if (!attach || attach.error || attach.status !== 0) {
      failures.push(`[dmg] hdiutil attach failed for ${name}: ${describeCommandFailure(attach)}`);
      return { failures };
    }
    const exe = path.join(mountpoint, 'Simmetric Chat.app', 'Contents', 'MacOS', 'simmetric-chat');
    if (!isFile(exe)) {
      failures.push(`[dmg] ${name}: missing Simmetric Chat.app/Contents/MacOS/simmetric-chat`);
      return { failures };
    }
    let parsed;
    try {
      parsed = inspectMachO(fs.readFileSync(exe));
    } catch (error) {
      failures.push(
        `[dmg] ${name}: cannot read mounted simmetric-chat: ${error instanceof Error ? error.message : String(error)}`,
      );
      return { failures };
    }
    if (!parsed) {
      failures.push(`[dmg] ${name}: mounted simmetric-chat is not a parseable Mach-O`);
    } else if (parsed.architectures.length !== 1 || parsed.architectures[0] !== arch) {
      failures.push(
        `[dmg] ${name}: mounted simmetric-chat architectures [${parsed.architectures.join(', ')}] do not match expected [${arch}]`,
      );
    }
    return { failures };
  } finally {
    try {
      run('hdiutil', ['detach', mountpoint, '-force'], { encoding: 'utf8', timeout: 120_000 });
    } catch {
      // Detach is best-effort; the mountpoint directory is removed below.
    }
    try {
      fs.rmSync(mountpoint, { recursive: true, force: true });
    } catch {
      // Temporary mountpoint cleanup is best-effort.
    }
  }
}

/**
 * Inspect a produced macOS `.app` bundle (D-08): required payload paths,
 * manifest pins, exactly one arch-matching schema engine, Mach-O architecture/
 * minOS/signature over Contents/MacOS + Contents/Resources, leak and
 * foreign-artifact rejection, and (when a runner is injected or on darwin)
 * signing verification. Returns `{ failures, resourceDir, signed, arch }`.
 */
function inspectMacosBundle(appPath, options = {}) {
  const label = options.label || path.basename(appPath);
  const macosDir = path.join(appPath, 'Contents', 'MacOS');
  const resourceRoot = path.join(appPath, 'Contents', 'Resources');
  const failures = [];
  const add = (message) => failures.push(message);

  if (!isDir(appPath)) {
    add(`[bundle] ${label}: ${appPath} is not a directory`);
    return { failures, resourceDir: resourceRoot, signed: false, arch: options.arch || null };
  }
  if (!isDir(macosDir)) add(`[missing] ${label}: Contents/MacOS is missing`);
  if (!isDir(resourceRoot)) add(`[missing] ${label}: Contents/Resources is missing`);

  let arch = options.arch;
  if (!arch) {
    const manifestPath = path.join(resourceRoot, 'MANIFEST.json');
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (manifest && (manifest.arch === 'arm64' || manifest.arch === 'x64')) {
        arch = manifest.arch;
      }
    } catch {
      // Missing/malformed manifest is reported by inspectMacosPayload below.
    }
    if (!arch) {
      add(`[manifest] ${label}: cannot determine arch from MANIFEST.json`);
      return { failures, resourceDir: resourceRoot, signed: false, arch: null };
    }
  }
  if (arch !== 'arm64' && arch !== 'x64') {
    add(`[arch] ${label}: unknown arch ${JSON.stringify(arch)} (expected arm64 or x64)`);
    return { failures, resourceDir: resourceRoot, signed: false, arch };
  }

  for (const name of ['simmetric-chat', 'simmetric-node']) {
    if (!isFile(path.join(macosDir, name))) {
      add(`[missing] ${label}: ${path.join('Contents', 'MacOS', name)}`);
    }
  }

  const repoRoot = options.repoRoot || REPO_ROOT;
  const users = options.users || leakUsers();
  const payload = inspectMacosPayload(resourceRoot, { label, arch, repoRoot });
  failures.push(...payload.failures);

  if (isDir(macosDir)) {
    failures.push(...scanMacosMachOBinaries([macosDir, resourceRoot], arch));
  }

  for (const leak of checkMacosLeaks(resourceRoot, repoRoot, users)) {
    add(`[build-path] ${label}: ${leak.file} — ${leak.hit}`);
  }
  for (const foreign of checkMacosForeignArtifacts(resourceRoot)) {
    add(`[foreign] ${label}: ${foreign.file} — ${foreign.hit}`);
  }

  let signed = false;
  const run = options.run || (process.platform === 'darwin' ? spawnSync : undefined);
  if (run) {
    const signing = checkMacosSigning(appPath, { ...options, run });
    signed = signing.signed;
    failures.push(...signing.failures);
  }

  return { failures, resourceDir: resourceRoot, signed, arch };
}

function filesWithSuffix(dir, suffix) {
  if (!isDir(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => path.join(dir, entry.name))
    .sort();
}

function extractDeb(debPath) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-deb-'));
  const ar = spawnSync('ar', ['x', debPath], { cwd: work, encoding: 'utf8', timeout: 120_000 });
  if (ar.error) throw new Error(`ar is required to inspect the .deb: ${ar.error.message}`);
  if (ar.status !== 0) throw new Error(`ar failed on ${debPath}: ${ar.stderr || ar.stdout}`);
  const archive = fs
    .readdirSync(work)
    .filter((name) => name.startsWith('data.tar'))
    .sort()
    .pop();
  if (!archive) throw new Error(`no data.tar.* inside ${debPath}`);
  const tree = path.join(work, 'root');
  fs.mkdirSync(tree, { recursive: true });
  const tar = spawnSync('tar', ['-xf', path.join(work, archive), '-C', tree], {
    encoding: 'utf8',
    timeout: 300_000,
  });
  if (tar.error) throw new Error(`tar is required to inspect the .deb: ${tar.error.message}`);
  if (tar.status !== 0) throw new Error(`tar failed on ${archive}: ${tar.stderr || tar.stdout}`);
  return { work, tree };
}

function extractAppImage(appImagePath) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-appimage-'));
  const { command, args } = appImageExtractCommand(appImagePath);
  // `stdio: 'ignore'` is deliberate: the extractor emits one line per unpacked
  // entry (tens of thousands) and, if it forks a helper that keeps stdout open,
  // a piped spawnSync can wait for an EOF that never comes. The output is not
  // needed, and SIGKILL on timeout leaves nothing behind.
  const result = spawnSync(command, args, {
    cwd: work,
    timeout: 300_000,
    killSignal: 'SIGKILL',
    stdio: 'ignore',
  });
  if (result.error) {
    throw new Error(`could not extract the AppImage (${command} ${args.join(' ')}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`AppImage --appimage-extract exited ${String(result.status)}`);
  }
  const tree = path.join(work, 'squashfs-root');
  if (!isDir(tree)) throw new Error(`AppImage extraction produced no squashfs-root under ${work}`);
  return { work, tree };
}

/** Recursively report whether `treeRoot` contains a `simmetric-chat.exe`. */
function containsSimmetricChatExe(treeRoot) {
  const stack = [treeRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === 'simmetric-chat.exe') return true;
    }
  }
  return false;
}

/**
 * Resolve the 7-Zip executable the same way `prepare-desktop.cjs` does:
 * `7Z` env override, the default Windows installation path, then `7z` on PATH.
 * Without this a Windows host with 7-Zip installed off PATH passes payload
 * staging and fails the artifact gate (WR-03).
 */
function resolveSevenZip(env = process.env, platform = process.platform, exists = fs.existsSync) {
  if (env && env['7Z']) return env['7Z'];
  const windowsDefault = 'C:\\Program Files\\7-Zip\\7z.exe';
  if (platform === 'win32' && exists(windowsDefault)) return windowsDefault;
  return '7z';
}

/**
 * List the entries of a Windows NSIS installer with `7z l -slt` (T-284-02).
 * The runner is injectable so fixture tests exercise the parser without 7-Zip.
 */
function listNsisEntries(installerPath, run = spawnSync, options = {}) {
  const sevenZip = options.sevenZip || resolveSevenZip();
  const result = run(sevenZip, ['l', '-slt', installerPath], {
    encoding: 'utf8',
    timeout: 300_000,
    maxBuffer: 64 << 20,
  });
  if (result.error) {
    throw new Error(`7z is required to list the NSIS installer: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `7z failed to list ${installerPath}: ${result.stderr || result.stdout || `exit ${String(result.status)}`}`,
    );
  }
  const entries = [];
  for (const line of String(result.stdout || '').split(/\r?\n/)) {
    const match = line.match(/^\s*Path\s*=\s*(.+?)\s*$/);
    if (match && match[1]) entries.push(match[1]);
  }
  return entries;
}

/**
 * Extract a Windows NSIS installer into `workDir` and return the directory.
 * Tries 7-Zip first and falls back to a silent NSIS install (`/S /D=`) when
 * 7-Zip fails or produces no `simmetric-chat.exe` (Pitfall 13); fails when
 * neither path yields a directory containing `simmetric-chat.exe`.
 */
function extractNsisInstaller(installerPath, workDir, run = spawnSync, options = {}) {
  fs.mkdirSync(workDir, { recursive: true });
  const reasons = [];
  const sevenZipCommand = options.sevenZip || resolveSevenZip();

  const sevenZip = run(sevenZipCommand, ['x', '-y', `-o${workDir}`, installerPath], {
    encoding: 'utf8',
    timeout: 300_000,
  });
  if (sevenZip.error) {
    reasons.push(`7z: ${sevenZip.error.message}`);
  } else if (sevenZip.status !== 0) {
    reasons.push(
      `7z exited ${String(sevenZip.status)}: ${sevenZip.stderr || sevenZip.stdout || 'no output'}`,
    );
  }
  if (containsSimmetricChatExe(workDir)) return workDir;

  const silent = run(installerPath, ['/S', `/D=${workDir}`], {
    encoding: 'utf8',
    timeout: 300_000,
    windowsVerbatimArguments: true,
  });
  if (silent.error) {
    reasons.push(`silent install: ${silent.error.message}`);
  } else if (silent.status !== 0) {
    reasons.push(
      `silent install exited ${String(silent.status)}: ${silent.stderr || silent.stdout || 'no output'}`,
    );
  }
  if (containsSimmetricChatExe(workDir)) return workDir;

  throw new Error(
    `could not extract the NSIS installer ${installerPath} into a directory containing simmetric-chat.exe` +
      (reasons.length > 0 ? ` (${reasons.join('; ')})` : ''),
  );
}

/** Fail-closed Windows installer size budget: 1.5 GiB (D-11). */
const WINDOWS_INSTALLER_MAX_BYTES = 1610612736;

/**
 * Stat the Windows installer and fail closed when it exceeds `maxBytes`.
 * Logs the measured size and returns failure messages (empty when in budget).
 */
function checkWindowsInstallerSize(installerPath, maxBytes = WINDOWS_INSTALLER_MAX_BYTES) {
  const name = path.basename(installerPath);
  let size;
  try {
    size = fs.statSync(installerPath).size;
  } catch (error) {
    return [
      `[size] ${name}: cannot stat installer: ${error instanceof Error ? error.message : String(error)}`,
    ];
  }
  const limit = Number.isFinite(maxBytes) ? maxBytes : WINDOWS_INSTALLER_MAX_BYTES;
  console.log(`SIZE ${name} ${size} bytes (budget ${limit} bytes)`);
  if (size > limit) {
    return [`[size] ${name} is ${size} bytes, over the ${limit} byte budget`];
  }
  return [];
}

function runCheck(appImagePath) {
  const result = spawnSync(appImagePath, [], {
    encoding: 'utf8',
    env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' },
    timeout: 8_000,
  });
  // A GUI app that is still running when the timeout fires did launch.
  if (result.error && result.error.code !== 'ETIMEDOUT') {
    return [`[appimage-run] ${appImagePath} did not launch: ${result.error.message}`];
  }
  if (!result.error && result.status !== 0) {
    return [`[appimage-run] ${appImagePath} exited ${result.status} on launch`];
  }
  return [];
}

function resolvePlatform(platform = 'auto', bundleDir = undefined, hostPlatform = process.platform) {
  const value = platform === undefined || platform === null || platform === '' ? 'auto' : platform;
  if (value === 'auto') {
    if (hostPlatform === 'win32') return 'windows';
    if (hostPlatform === 'darwin') return 'macos';
    return 'linux';
  }
  if (value === 'linux' || value === 'windows' || value === 'macos') return value;
  throw new Error(`unknown platform "${value}" (expected linux, windows, macos or auto)`);
}

/**
 * Resolve the macOS payload architecture. An explicit `--arch` wins; absent on
 * a darwin host it follows `process.arch`; on any other host it fails closed
 * requiring `--arch`.
 */
function resolveMacosArch(arch, hostPlatform = process.platform, hostArch = process.arch) {
  if (arch === 'arm64' || arch === 'x64') return arch;
  if (arch !== undefined && arch !== null && arch !== '') {
    throw new Error(`unknown arch "${arch}" (expected arm64 or x64)`);
  }
  if (hostPlatform === 'darwin') {
    if (hostArch === 'arm64' || hostArch === 'x64') return hostArch;
  }
  throw new Error('--arch arm64|x64 is required when platform is macos on a non-darwin host');
}

function parseArgs(argv) {
  const opts = { bundleDir: DEFAULT_BUNDLE_DIR, runCheck: false, platform: 'auto', arch: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--bundle-dir') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--bundle-dir requires a directory');
      opts.bundleDir = path.resolve(value);
      i += 1;
    } else if (arg === '--platform') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) {
        throw new Error('--platform requires linux, windows, macos or auto');
      }
      resolvePlatform(value);
      opts.platform = value;
      i += 1;
    } else if (arg === '--arch') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error('--arch requires arm64 or x64');
      if (value !== 'arm64' && value !== 'x64') {
        throw new Error(`unknown arch "${value}" (expected arm64 or x64)`);
      }
      opts.arch = value;
      i += 1;
    } else if (arg === '--run-check') {
      opts.runCheck = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

function treeSizeBytes(root) {
  let total = 0;
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      let stat;
      try {
        stat = fs.lstatSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) stack.push(full);
      else if (stat.isFile()) total += stat.size;
    }
  }
  return total;
}

function main(argv = process.argv.slice(2), options = {}) {
  let opts;
  let platform;
  try {
    opts = parseArgs(argv);
    platform = resolvePlatform(opts.platform, opts.bundleDir);
  } catch (error) {
    console.error(`FAIL [args] ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }

  const failures = [];
  const workDirs = [];

  if (platform === 'macos') {
    let arch;
    try {
      arch = resolveMacosArch(opts.arch);
    } catch (error) {
      console.error(`FAIL [args] ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }

    const run = typeof options.run === 'function' ? options.run : null;
    const nativeAvailable = process.platform === 'darwin' || run !== null;
    if (!nativeAvailable) {
      failures.push(
        `[native] macOS verification requires darwin for codesign, spctl, stapler and hdiutil; current host is ${process.platform} (inject options.run for fixtures)`,
      );
    }

    const discovered = discoverMacosApp(opts.bundleDir);
    failures.push(...discovered.failures);
    const discoveredDmg = discoverMacosDmg(opts.bundleDir);
    failures.push(...discoveredDmg.failures);
    const dmg = discoveredDmg.dmg;

    if (dmg) {
      let dmgSize = null;
      try {
        dmgSize = fs.statSync(dmg).size;
      } catch {
        dmgSize = null;
      }
      if (dmgSize !== null) console.log(`ARTIFACT ${path.basename(dmg)} ${dmgSize} bytes`);
      failures.push(...checkMacosDmgSize(dmg, MACOS_DMG_MAX_BYTES));
    }

    if (discovered.app) {
      const app = discovered.app;
      let size = 0;
      try {
        size = treeSizeBytes(app);
      } catch {
        size = 0;
      }
      console.log(`ARTIFACT ${path.basename(app)} ${size} bytes`);
      const result = inspectMacosBundle(app, {
        label: path.basename(app),
        arch,
        repoRoot: REPO_ROOT,
        dmgPath: dmg || undefined,
        unsignedLabelPath: dmg ? path.join(path.dirname(dmg), 'UNSIGNED.txt') : undefined,
        run: run || undefined,
      });
      if (result.resourceDir) console.log(`SCAN ${result.resourceDir}`);
      failures.push(...result.failures);
    }

    if (dmg && nativeAvailable) {
      const dmgResult = inspectMacosDmg(dmg, arch, { run: run || spawnSync });
      failures.push(...dmgResult.failures);
    }

    if (failures.length > 0) {
      for (const failure of failures) console.error(`FAIL ${failure}`);
      return 1;
    }
    console.log('BUNDLE_OK');
    return 0;
  }

  if (platform === 'windows') {
    const nsisDir = path.join(opts.bundleDir, 'nsis');
    const installers = filesWithSuffix(nsisDir, '-setup.exe');
    if (installers.length !== 1) {
      failures.push(
        `[artifact] expected exactly one *-setup.exe under ${nsisDir}, found ${installers.length}` +
          (installers.length ? ` (${installers.map((p) => path.basename(p)).join(', ')})` : ''),
      );
    } else {
      const installer = installers[0];
      const installerName = path.basename(installer);
      let installerSize = null;
      try {
        installerSize = fs.statSync(installer).size;
      } catch {
        installerSize = null;
      }
      if (installerSize !== null) {
        console.log(`ARTIFACT ${installerName} ${installerSize} bytes`);
      }
      failures.push(...checkWindowsInstallerSize(installer, WINDOWS_INSTALLER_MAX_BYTES));

      let nsisEntries;
      try {
        nsisEntries = listNsisEntries(installer);
      } catch (error) {
        failures.push(`[nsis] ${error instanceof Error ? error.message : String(error)}`);
      }

      try {
        console.log(`EXTRACT ${installerName}`);
        const work = fs.mkdtempSync(path.join(os.tmpdir(), 'simmetric-nsis-'));
        workDirs.push(work);
        const tree = extractNsisInstaller(installer, work);
        const root = discoverWindowsRoot(tree);
        const result = inspectWindowsPayload(root, {
          label: installerName,
          nsisEntries,
        });
        if (result.resourceDir) {
          console.log(
            `RESOURCE_DIR ${installerName} ${path.relative(tree, result.resourceDir)}`,
          );
        }
        failures.push(...result.failures);
      } catch (error) {
        failures.push(`[nsis] ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    for (const work of workDirs) {
      try {
        fs.rmSync(work, { recursive: true, force: true });
      } catch {
        // Temporary tree cleanup is best-effort.
      }
    }

    if (failures.length > 0) {
      for (const failure of failures) console.error(`FAIL ${failure}`);
      return 1;
    }
    console.log('BUNDLE_OK');
    return 0;
  }

  const debDir = path.join(opts.bundleDir, 'deb');
  const appImageDir = path.join(opts.bundleDir, 'appimage');
  const debs = filesWithSuffix(debDir, '.deb');
  const appImages = filesWithSuffix(appImageDir, '.AppImage');

  if (debs.length !== 1) {
    failures.push(
      `[artifact] expected exactly one .deb under ${debDir}, found ${debs.length}` +
        (debs.length ? ` (${debs.map((p) => path.basename(p)).join(', ')})` : ''),
    );
  } else {
    console.log(`ARTIFACT ${path.basename(debs[0])} ${fs.statSync(debs[0]).size} bytes`);
    try {
      console.log(`EXTRACT ${path.basename(debs[0])}`);
      const { work, tree } = extractDeb(debs[0]);
      workDirs.push(work);
      const result = inspectTree(tree, { label: path.basename(debs[0]) });
      if (result.resourceDir) {
        console.log(`RESOURCE_DIR ${path.basename(debs[0])} ${path.relative(tree, result.resourceDir)}`);
      }
      failures.push(...result.failures);
    } catch (error) {
      failures.push(`[deb] ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (appImages.length !== 1) {
    failures.push(
      `[artifact] expected exactly one .AppImage under ${appImageDir}, found ${appImages.length}` +
        (appImages.length ? ` (${appImages.map((p) => path.basename(p)).join(', ')})` : ''),
    );
  } else {
    console.log(`ARTIFACT ${path.basename(appImages[0])} ${fs.statSync(appImages[0]).size} bytes`);
    try {
      console.log(`EXTRACT ${path.basename(appImages[0])}`);
      const { work, tree } = extractAppImage(appImages[0]);
      workDirs.push(work);
      const result = inspectTree(tree, { label: path.basename(appImages[0]) });
      if (result.resourceDir) {
        console.log(`RESOURCE_DIR ${path.basename(appImages[0])} ${path.relative(tree, result.resourceDir)}`);
      }
      failures.push(...result.failures);
      if (opts.runCheck) failures.push(...runCheck(appImages[0]));
    } catch (error) {
      failures.push(`[appimage] ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  for (const work of workDirs) {
    try {
      fs.rmSync(work, { recursive: true, force: true });
    } catch {
      // Temporary tree cleanup is best-effort.
    }
  }

  if (failures.length > 0) {
    for (const failure of failures) console.error(`FAIL ${failure}`);
    return 1;
  }
  console.log('BUNDLE_OK');
  return 0;
}

module.exports = {
  REPO_ROOT,
  DEFAULT_BUNDLE_DIR,
  PG_BINARIES,
  requiredRuntimePaths,
  requiredWindowsPaths,
  requiredMacosPaths,
  validateMacosManifest,
  discoverMacosApp,
  discoverMacosDmg,
  inspectMacosPayload,
  inspectMachO,
  scanMacosMachOBinaries,
  checkMacosLeaks,
  checkMacosForeignArtifacts,
  checkMacosSigning,
  inspectMacosDmg,
  checkMacosDmgSize,
  inspectMacosBundle,
  MACOS_DMG_MAX_BYTES,
  resolveMacosArch,
  discoverWindowsRoot,
  discoverResourceDir,
  schemaEngines,
  schemaEngineFiles,
  findBytes,
  buildPathLeaks,
  buildPathHit,
  checkWindowsLeaks,
  leakUsers,
  SCANNED_RUNTIME_DIRS,
  rpathEntries,
  rpathFailures,
  appImageExtractCommand,
  inspectTree,
  inspectWindowsPayload,
  validateWindowsManifest,
  webView2EntryFailures,
  extractDeb,
  extractAppImage,
  resolveSevenZip,
  listNsisEntries,
  extractNsisInstaller,
  checkWindowsInstallerSize,
  WINDOWS_INSTALLER_MAX_BYTES,
  resolvePlatform,
  parseArgs,
  main,
};

if (require.main === module) {
  process.exit(main());
}
