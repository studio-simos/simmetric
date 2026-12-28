#!/usr/bin/env node
// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * scripts/tauri/sign-macos-resources.cjs
 *
 * Inside-out Developer ID signing of the Mach-O files staged under
 * `src-tauri/runtime` for a signed macOS release (DESK-03, D-06, D-07;
 * research §Pattern 3 / Code Example 4).
 *
 * Tauri signs `Contents/MacOS`, `Frameworks` and the `externalBin` sidecar but
 * does NOT sign files under `Contents/Resources`. Notarization rejects any
 * unsigned nested Mach-O, so the release job runs this script BEFORE
 * `pnpm tauri build`:
 *
 *   1. libraries (`.dylib` / `.node` bundles; MH_DYLIB / MH_BUNDLE) first,
 *      signed with hardened runtime + timestamp, no entitlements;
 *   2. executables (postgres, initdb, pg_ctl, psql, pg_isready, schema-engine-*,
 *      rrf.node, ...) after, signed with the hardened-runtime entitlements.
 *
 * Any spawn error or non-zero `codesign` status fails closed, naming the file,
 * so a partially signed Resources tree can never reach `tauri build`.
 *
 * Zero dependencies. Pure helpers are exported for the `--self-test` and for
 * `scripts/tauri-macos-build.test.cjs`.
 *
 * Usage:
 *   node scripts/tauri/sign-macos-resources.cjs --identity "Developer ID Application: ..."
 *     [--entitlements src-tauri/Entitlements.plist] [--runtime src-tauri/runtime]
 *   node scripts/tauri/sign-macos-resources.cjs --identity "..." --dry-run
 *   node scripts/tauri/sign-macos-resources.cjs --self-test
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const DEFAULT_ENTITLEMENTS = 'src-tauri/Entitlements.plist';
const DEFAULT_RUNTIME = 'src-tauri/runtime';

// Mach-O filetype values (mach-o/loader.h).
const MH_EXECUTE = 0x2;
const MH_DYLIB = 0x6;
const MH_BUNDLE = 0x8;

/* ───────────────────────────── arg parsing ──────────────────────────── */

function parseArgs(argv) {
  const opts = {
    identity: null,
    entitlements: DEFAULT_ENTITLEMENTS,
    runtime: DEFAULT_RUNTIME,
    dryRun: false,
    selfTest: false,
  };
  const valueOf = (index, flag) => {
    const value = argv[index];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${flag} requires a value`);
    }
    return value;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--identity') {
      opts.identity = valueOf((index += 1), arg);
    } else if (arg === '--entitlements') {
      opts.entitlements = valueOf((index += 1), arg);
    } else if (arg === '--runtime') {
      opts.runtime = valueOf((index += 1), arg);
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--self-test') {
      opts.selfTest = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (opts.selfTest) return opts;
  if (!opts.identity || opts.identity.trim() === '') {
    throw new Error('--identity is required (Developer ID Application identity)');
  }
  return opts;
}

/* ───────────────────────────── Mach-O detection ─────────────────────── */

/**
 * Read the Mach-O header of `file`. Returns { fat, filetype } or null when the
 * first four bytes are not a Mach-O / fat Mach-O magic. Never follows links:
 * callers skip symlinks before invoking this.
 */
function readMachOHeader(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(16);
    const bytes = fs.readSync(fd, head, 0, 16, 0);
    if (bytes < 4) return null;
    const magic = head.subarray(0, 4);
    const hex = magic.toString('hex');
    if (hex === 'cffaedfe' || hex === 'cefaedfe') {
      if (bytes < 16) return null;
      return { fat: false, filetype: head.readUInt32LE(12) };
    }
    if (hex === 'feedfacf' || hex === 'feedface') {
      if (bytes < 16) return null;
      return { fat: false, filetype: head.readUInt32BE(12) };
    }
    if (
      hex === 'cafebabe' ||
      hex === 'bebafeca' ||
      hex === 'cafebabf' ||
      hex === 'bfbafeca'
    ) {
      return { fat: true, filetype: null };
    }
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // best-effort close
      }
    }
  }
}

function classifyMachO(file, header) {
  const ext = path.extname(file).toLowerCase();
  if (header && !header.fat && (header.filetype === MH_DYLIB || header.filetype === MH_BUNDLE)) {
    return 'library';
  }
  if (ext === '.dylib' || ext === '.node') return 'library';
  return 'executable';
}

/**
 * Walk `root` (regular files only, symlinks skipped) and collect every Mach-O
 * file as `{ file, kind }` where `kind` is `'library'` or `'executable'`.
 */
function collectMachO(root) {
  const resolved = path.resolve(root);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`runtime directory not found: ${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`runtime path is not a directory: ${resolved}`);
  }
  const found = [];
  const queue = [resolved];
  while (queue.length > 0) {
    const dir = queue.shift();
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
      } else if (entry.isFile()) {
        const header = readMachOHeader(full);
        if (!header) continue;
        found.push({ file: full, kind: classifyMachO(full, header) });
      }
    }
  }
  return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/** Libraries first (sorted by path), then executables (sorted by path). */
function signPlan(entries) {
  const compare = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  const libraries = entries
    .filter((entry) => entry.kind === 'library')
    .map((entry) => ({ file: entry.file, kind: entry.kind }))
    .sort(compare);
  const executables = entries
    .filter((entry) => entry.kind !== 'library')
    .map((entry) => ({ file: entry.file, kind: entry.kind }))
    .sort(compare);
  return [...libraries, ...executables];
}

/* ───────────────────────────── signing ───────────────────────────────── */

function codesignArgs(entry, { identity, entitlements }) {
  const args = ['--force', '--options', 'runtime', '--timestamp'];
  if (entry.kind === 'executable') {
    args.push('--entitlements', entitlements);
  }
  args.push('--sign', identity, entry.file);
  return args;
}

/**
 * Sign every entry in `plan` with `codesign`. Libraries (dylibs / .node) are
 * signed without entitlements; executables get the hardened-runtime
 * entitlements. Fails closed on any spawn error or non-zero status, naming the
 * offending file. Returns 0 on success after printing the signed count.
 */
function runSigning(plan, { identity, entitlements = DEFAULT_ENTITLEMENTS, run = spawnSync } = {}) {
  if (!identity || String(identity).trim() === '') {
    throw new Error('signing identity is required');
  }
  let signed = 0;
  for (const entry of plan) {
    const args = codesignArgs(entry, { identity, entitlements });
    const result = run('codesign', args, { encoding: 'utf8', timeout: 300_000 });
    if (result && result.error) {
      throw new Error(`codesign failed for ${entry.file}: ${result.error.message}`);
    }
    if (!result || result.status !== 0) {
      const detail = String((result && (result.stderr || result.stdout)) || '').trim();
      throw new Error(
        `codesign exited ${String(result && result.status)} for ${entry.file}` +
          (detail ? `: ${detail}` : ''),
      );
    }
    signed += 1;
  }
  console.log(`sign-macos-resources: signed ${signed} Mach-O file(s)`);
  return 0;
}

/* ───────────────────────────── self-test ─────────────────────────────── */

function selfTest() {
  let failures = 0;
  const assert = (condition, message) => {
    if (!condition) throw new Error(message);
  };
  const assertThrows = (fn, pattern, message) => {
    let threw = false;
    try {
      fn();
    } catch (error) {
      threw = true;
      if (pattern && !pattern.test(error.message)) {
        throw new Error(`${message}: unexpected error "${error.message}"`);
      }
    }
    if (!threw) throw new Error(message);
  };
  const check = (label, fn) => {
    try {
      fn();
      console.log(`PASS ${label}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${label}: ${error.message}`);
    }
  };

  const header = (filetype) => {
    const buf = Buffer.alloc(32);
    buf.writeUInt32LE(0xfeedfacf, 0);
    buf.writeUInt32LE(0x0100000c, 4);
    buf.writeUInt32LE(0, 8);
    buf.writeUInt32LE(filetype, 12);
    return buf;
  };
  const writeMachO = (file, filetype) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, header(filetype));
  };

  check('parse-args', () => {
    const parsed = parseArgs([
      '--identity',
      'Developer ID Application: Example (TEAMID)',
      '--entitlements',
      'custom.plist',
      '--runtime',
      'custom-runtime',
      '--dry-run',
    ]);
    assert(parsed.identity.startsWith('Developer ID Application:'), 'identity not parsed');
    assert(parsed.entitlements === 'custom.plist', 'entitlements not parsed');
    assert(parsed.runtime === 'custom-runtime', 'runtime not parsed');
    assert(parsed.dryRun === true, 'dry-run not parsed');
    assert(parseArgs(['--self-test']).selfTest === true, 'self-test not parsed');
    assertThrows(() => parseArgs([]), /--identity is required/, 'missing identity accepted');
    assertThrows(() => parseArgs(['--self-test', '--bogus']), /unknown argument/, 'unknown arg accepted');
    assertThrows(
      () => parseArgs(['--identity']),
      /requires a value/,
      'missing identity value accepted',
    );
  });

  check('collect-and-plan', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sign-macos-resources-'));
    try {
      writeMachO(path.join(dir, 'pg', 'bin', 'postgres'), MH_EXECUTE);
      writeMachO(path.join(dir, 'pg', 'bin', 'initdb'), MH_EXECUTE);
      writeMachO(path.join(dir, 'pg', 'lib', 'libpq.5.dylib'), MH_DYLIB);
      writeMachO(path.join(dir, 'pg', 'lib', 'postgresql', 'vector.dylib'), MH_DYLIB);
      writeMachO(path.join(dir, 'server', 'native', 'rrf.node'), MH_BUNDLE);
      writeMachO(path.join(dir, 'server', 'node_modules', 'sharp', 'sharp.node'), MH_BUNDLE);
      fs.writeFileSync(path.join(dir, 'pg', 'bin', 'README'), 'not a Mach-O');
      fs.symlinkSync(
        path.join(dir, 'pg', 'bin', 'postgres'),
        path.join(dir, 'pg', 'bin', 'postgres-link'),
      );

      const entries = collectMachO(dir);
      assert(entries.length === 6, `expected 6 Mach-O entries, got ${entries.length}`);
      assert(
        !entries.some((entry) => entry.file.endsWith('postgres-link')),
        'symlinks must be skipped',
      );
      assert(
        !entries.some((entry) => entry.file.endsWith('README')),
        'non-Mach-O files must be ignored',
      );

      const plan = signPlan(entries);
      assert(plan.length === 6, 'plan length wrong');
      assert(
        plan.slice(0, 4).every((entry) => entry.kind === 'library'),
        'libraries must come first',
      );
      assert(
        plan.slice(4).every((entry) => entry.kind === 'executable'),
        'executables must come last',
      );
      const libraryPaths = plan.slice(0, 4).map((entry) => entry.file);
      assert(
        JSON.stringify(libraryPaths) === JSON.stringify([...libraryPaths].sort()),
        'libraries must be sorted by path',
      );
      const executablePaths = plan.slice(4).map((entry) => entry.file);
      assert(
        JSON.stringify(executablePaths) === JSON.stringify([...executablePaths].sort()),
        'executables must be sorted by path',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  check('run-signing', () => {
    const calls = [];
    const runner = (command, args) => {
      calls.push({ command, args });
      return { status: 0, stdout: '', stderr: '' };
    };
    const plan = [
      { file: '/tmp/x/vector.dylib', kind: 'library' },
      { file: '/tmp/x/foo.node', kind: 'library' },
      { file: '/tmp/x/postgres', kind: 'executable' },
    ];
    const code = runSigning(plan, {
      identity: 'Developer ID Application: Example (TEAMID)',
      entitlements: 'src-tauri/Entitlements.plist',
      run: runner,
    });
    assert(code === 0, 'runSigning must return 0 on success');
    assert(calls.length === 3, `expected 3 codesign calls, got ${calls.length}`);
    for (const call of calls) {
      assert(call.command === 'codesign', 'codesign must be the command');
      assert(call.args.includes('--force'), 'missing --force');
      assert(call.args.includes('--options') && call.args.includes('runtime'), 'missing runtime');
      assert(call.args.includes('--timestamp'), 'missing --timestamp');
      assert(
        call.args.includes('--sign') &&
          call.args.includes('Developer ID Application: Example (TEAMID)'),
        'missing identity',
      );
    }
    assert(
      !calls[0].args.includes('--entitlements') && !calls[1].args.includes('--entitlements'),
      'libraries must be signed without entitlements',
    );
    assert(
      calls[2].args.includes('--entitlements') &&
        calls[2].args.includes('src-tauri/Entitlements.plist'),
      'executables must be signed with entitlements',
    );
    assertThrows(
      () =>
        runSigning(plan, {
          identity: 'Developer ID Application: Example (TEAMID)',
          entitlements: 'e.plist',
          run: () => ({ status: 1, stdout: '', stderr: 'not signed' }),
        }),
      /codesign exited 1 for \/tmp\/x\/vector\.dylib/,
      'a non-zero codesign status must fail closed naming the file',
    );
    assertThrows(
      () =>
        runSigning(plan, {
          identity: 'Developer ID Application: Example (TEAMID)',
          entitlements: 'e.plist',
          run: () => ({ error: new Error('codesign not found') }),
        }),
      /codesign failed for \/tmp\/x\/vector\.dylib/,
      'a codesign spawn error must fail closed naming the file',
    );
  });

  if (failures > 0) return 1;
  console.log('\nsign-macos-resources self-test: OK');
  return 0;
}

/* ───────────────────────────── entrypoint ────────────────────────────── */

function main(argv = process.argv.slice(2)) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  if (opts.selfTest) return selfTest();
  try {
    const entries = collectMachO(opts.runtime);
    const plan = signPlan(entries);
    if (opts.dryRun) {
      for (const entry of plan) {
        console.log(`${entry.kind} ${entry.file}`);
      }
      console.log(`sign-macos-resources: dry-run plan lists ${plan.length} Mach-O file(s)`);
      return 0;
    }
    return runSigning(plan, {
      identity: opts.identity,
      entitlements: opts.entitlements,
    });
  } catch (error) {
    console.error(error && error.message ? error.message : String(error));
    return 1;
  }
}

module.exports = {
  parseArgs,
  collectMachO,
  signPlan,
  runSigning,
  main,
};

if (require.main === module) {
  process.exit(main());
}
