/**
 * Deterministic WordPress plugin zip builder for Simmetric Chat.
 *
 * Purpose: produce the review artifact WordPress.org expects — the plugin
 * files only, no `node_modules/`, no local tooling, no archives — with a
 * reproducible byte layout so two builds are identical (WP-05).
 *
 * Gate served: `scripts/wordpress-plugin-zip.test.cjs` (determinism, entry
 * list, Stable tag/Version coherence). Nothing here runs in CI (D-14); this is
 * a local build tool and it is excluded from the zip it produces.
 *
 * Zero dependencies: only `node:fs`, `node:path`, `node:zlib` and `node:url`.
 *
 * Usage: node tools/build-zip.mjs [--out <path>]
 *   Default output: wordpress-plugin/dist/simmetric-chat.zip
 * Exit codes: 0 = zip written · 1 = build error (message on stderr).
 *
 * @package SimmetricChat
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

/** Plugin root: the parent of this `tools/` directory. */
export const PLUGIN_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** Directory segments that never belong in the distributed artifact. */
const EXCLUDED_SEGMENTS = new Set(['node_modules', '.git', 'tools', 'dist']);

/** Fixed DOS timestamp: 1980-01-01 00:00:00, the ZIP epoch. */
const DOS_TIME = 0x0000;
const DOS_DATE = 0x0021;

/**
 * True for a path that must not enter the zip.
 * Excludes the named segments at any depth, `.DS_Store`, logs and archives.
 *
 * @param {string} rel POSIX relative path.
 * @returns {boolean}
 */
export function isExcluded(rel) {
  const segments = rel.split('/');
  if (segments.some((segment) => EXCLUDED_SEGMENTS.has(segment))) return true;
  const base = segments[segments.length - 1];
  if (base === '.DS_Store') return true;
  if (/\.log$/i.test(base)) return true;
  if (/\.zip$/i.test(base)) return true;
  return false;
}

/**
 * Walk the plugin root and return the sorted, POSIX-relative file list.
 * Sorting is by UTF-8 byte order (`Buffer.compare`), never by filesystem
 * order or mtime, so the entry order is stable across machines.
 *
 * @param {string} root Plugin root.
 * @returns {string[]}
 */
export function collectEntries(root = PLUGIN_ROOT) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const abs = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(abs);
      } else if (entry.isFile()) {
        files.push(relative(root, abs).split(sep).join('/'));
      }
    }
  };

  walk(root);

  return files
    .filter((rel) => !isExcluded(rel))
    .sort((a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

/**
 * CRC-32 of a buffer (the ZIP polynomial).
 *
 * @param {Buffer} buffer File contents.
 * @returns {number}
 */
export function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Build the zip in memory.
 *
 * Layout per entry: local file header + name + deflated data, then the central
 * directory and the end-of-central-directory record. Fixed timestamps, UTF-8
 * flag, deflate level 9, external attributes 0644 and no extra field keep the
 * bytes reproducible.
 *
 * @param {string} root Plugin root.
 * @returns {Buffer}
 */
export function buildZip(root = PLUGIN_ROOT) {
  const entries = collectEntries(root);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const rel of entries) {
    const name = Buffer.from(rel, 'utf8');
    const data = readFileSync(join(root, rel));
    const compressed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header signature
    local.writeUInt16LE(20, 4); // version needed to extract (2.0)
    local.writeUInt16LE(0x0800, 6); // flags: UTF-8 names, no data descriptor
    local.writeUInt16LE(8, 8); // compression: deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28); // extra field length

    localParts.push(local, name, compressed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central directory signature
    central.writeUInt16LE(0x031e, 4); // version made by: Unix, 3.0
    central.writeUInt16LE(20, 6); // version needed to extract
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME, 12);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra field length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attributes
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central directory signature
  eocd.writeUInt16LE(0, 4); // this disk
  eocd.writeUInt16LE(0, 6); // disk with central directory
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // archive comment length

  return Buffer.concat([...localParts, centralDirectory, eocd]);
}

/**
 * Parse `--out <path>` / `--out=<path>` from argv.
 *
 * @param {string[]} argv Process arguments after the script name.
 * @returns {string}
 */
export function parseOutPath(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--out') {
      const next = argv[index + 1];
      if (!next) throw new Error('--out requires a path');
      return next;
    }
    if (arg.startsWith('--out=')) {
      return arg.slice('--out='.length);
    }
  }
  return join(PLUGIN_ROOT, 'dist', 'simmetric-chat.zip');
}

function main(argv) {
  const out = resolve(parseOutPath(argv));
  const buffer = buildZip(PLUGIN_ROOT);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buffer);
  console.log(`Wrote ${out} (${buffer.length} bytes)`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
    process.exitCode = 0;
  } catch (error) {
    console.error(`build-zip failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
