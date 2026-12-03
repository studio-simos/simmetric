// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Zero-dependency ZIP expansion guard — S-251-16 (Phase 252).
 *
 * The collector parses UNTRUSTED uploads in-process. The 100 MB multer cap
 * bounds the compressed bytes, not what they expand to: a 100 MB DEFLATE
 * archive can declare gigabytes and make `officeparser` / `mammoth` /
 * `read-excel-file` allocate them before any parser-level check can run
 * (RESEARCH Pitfall 8). This module reads only the archive's own bookkeeping —
 * the End Of Central Directory record and the central-directory entries — and
 * rejects an archive whose DECLARED sizes exceed the caps, before a single byte
 * is inflated.
 *
 * Deliberately no ZIP dependency: the air-gap and license doctrines forbid
 * pulling a decompressor in just to read two fixed-layout records, and
 * RESEARCH "Don't Hand-Roll" names the EOCD + central-directory size sum as the
 * intended mechanism.
 *
 * Scope / limits of the guard:
 *   - `assertZipExpansionSafe` reads only the declared sizes and is the cheap
 *     early exit; `verifyZipExpansion` then inflates every deflate entry in
 *     streaming, counting bytes against the same cap and aborting at the first
 *     overflow. That second pass is what bounds an archive that LIES about its
 *     sizes — the memory the parser libraries would otherwise allocate.
 *   - The Worker in `parserWorkerPool.ts` remains the CPU/time boundary
 *     (wall-clock timeout, bounded JS heap). Its `resourceLimits` do NOT cover
 *     Buffer/external memory, which is exactly why the streaming counter exists.
 *   - ZIP64 archives (sizes/offsets = 0xFFFFFFFF) are refused explicitly rather
 *     than guessed at: no upload path in this product legitimately exceeds the
 *     4 GB ZIP32 limits under a 100 MB upload cap.
 *   - The ZIP signature is looked for only inside the first
 *     {@link MAX_ZIP_SIGNATURE_SCAN_BYTES} bytes, and the EOCD only inside a
 *     bounded tail window. A buffer that carries a ZIP signature but no
 *     structurally valid EOCD is a truncated archive and is rejected; a buffer
 *     with neither returns silently (legacy `.doc`/`.xls` OLE containers).
 */

import { createInflateRaw } from "zlib";

/** Maximum tolerated uncompressed:compressed ratio. */
export const MAX_ZIP_EXPANSION_RATIO = 100;

/** Maximum tolerated total declared uncompressed size (512 MB). */
export const MAX_ZIP_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;

/**
 * @public — exported to state the scan window explicitly and for the guard's
 * tests; knip cannot trace a constant used only inside its own module.
 *
 * Leading-byte window in which the ZIP signature is recognised (1024 bytes —
 * the same bounded windows ISO 32000 uses for a `%PDF-` sniff). Scanning the
 * whole buffer would classify roughly 2–3% of legitimate `.doc`/`.xls` files as
 * false ZIPs (4 bytes out of 2^32 per offset); on 1 KiB the chance is ~10^-7.
 */
export const MAX_ZIP_SIGNATURE_SCAN_BYTES = 1024;

/**
 * @public — exported to state the tolerated tail explicitly and for tests.
 *
 * Extra bytes tolerated after an EOCD's declared comment. A conforming archive
 * has none, but real-world writers sometimes append a short foreign tail; this
 * keeps a benign archive from being rejected as truncated without letting the
 * EOCD search run arbitrarily deep into the buffer.
 */
export const MAX_ZIP_TRAILING_BYTES = 1024;

export interface ZipExpansionLimits {
  /** Overrides {@link MAX_ZIP_EXPANSION_RATIO} (tests, future tuning). */
  maxRatio?: number;
  /** Overrides {@link MAX_ZIP_UNCOMPRESSED_BYTES} (tests, future tuning). */
  maxUncompressedBytes?: number;
  /**
   * True for a TRUE ZIP container extension (docx/pptx/xlsx). A buffer with no
   * valid EOCD is then REJECTED instead of being treated as a legacy OLE
   * `.doc`/`.xls` container — the fail-open arm the review flagged. Leave it
   * off for the legacy twins.
   */
  requireContainer?: boolean;
}

const LOCAL_HEADER_SIG = 0x04034b50; // "PK\x03\x04"
const CENTRAL_DIR_SIG = 0x02014b50; // "PK\x01\x02"
const EOCD_SIG = 0x06054b50; // "PK\x05\x06"
const ZIP64_SENTINEL = 0xffffffff;

const EOCD_MIN_SIZE = 22;
const EOCD_MAX_COMMENT = 0xffff;
const CENTRAL_DIR_ENTRY_MIN = 46;
const EOCD_SIG_BYTES = Buffer.from([0x50, 0x4b, 0x05, 0x06]); // "PK\x05\x06"

/**
 * Whether a ZIP signature occurs inside the leading {@link
 * MAX_ZIP_SIGNATURE_SCAN_BYTES}-byte window. Checks every offset in the window,
 * not just offset zero: a foreign prefix must not hide a ZIP that follows it.
 *
 * The window is deliberately small — see {@link MAX_ZIP_SIGNATURE_SCAN_BYTES}
 * for the false-positive arithmetic on large legacy `.doc`/`.xls` buffers.
 */
function looksLikeZip(buffer: Buffer): boolean {
  const window = Math.min(buffer.length, MAX_ZIP_SIGNATURE_SCAN_BYTES);
  for (let offset = 0; offset + 4 <= window; offset++) {
    const sig = buffer.readUInt32LE(offset);
    if (
      sig === LOCAL_HEADER_SIG ||
      sig === EOCD_SIG ||
      sig === CENTRAL_DIR_SIG
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Index of the most recent End Of Central Directory record, or -1 when absent.
 *
 * The tail is tolerated but the structure is not: a candidate is accepted only
 * when its declared comment ends within the buffer, its central directory lies
 * in the buffer and finishes before the record, and (when it declares entries)
 * the central directory really starts with a central-directory signature. That
 * last check is what stops a random `0x06054b50` inside compressed data from
 * being mistaken for a real EOCD. The search runs back through the EOCD comment
 * window plus {@link MAX_ZIP_TRAILING_BYTES}, so the tolerated tail is bounded.
 */
function findEndOfCentralDirectory(buffer: Buffer): number {
  const lastStart = buffer.length - EOCD_MIN_SIZE;
  if (lastStart < 0) return -1;
  // The record WE validate must be the record a ZIP reader uses: the
  // highest-offset EOCD signature in the buffer. Validating an earlier,
  // well-formed record while a decoy sits after it would check one central
  // directory and let the parser decompress another (review finding — parser
  // differential).
  const lastSig = buffer.lastIndexOf(EOCD_SIG_BYTES);
  if (lastSig === -1) return -1;
  const firstStart = Math.max(
    0,
    lastStart - EOCD_MAX_COMMENT - MAX_ZIP_TRAILING_BYTES,
  );
  for (let pos = lastStart; pos >= firstStart; pos--) {
    if (buffer.readUInt32LE(pos) !== EOCD_SIG) continue;
    if (pos !== lastSig) continue;

    const commentLength = buffer.readUInt16LE(pos + 20);
    // The declared comment must fit; any bytes past it are the tolerated tail,
    // bounded by {@link MAX_ZIP_TRAILING_BYTES} so a decoy cannot hide behind
    // an arbitrarily long tolerated tail.
    const declaredEnd = pos + EOCD_MIN_SIZE + commentLength;
    if (declaredEnd > buffer.length) continue;
    if (buffer.length - declaredEnd > MAX_ZIP_TRAILING_BYTES) continue;

    // Both entry counts must agree: a reader that trusts the other field would
    // walk a different number of entries than the one we verify (review
    // finding — parser differential).
    const entriesOnDisk = buffer.readUInt16LE(pos + 8);
    const totalEntries = buffer.readUInt16LE(pos + 10);
    if (entriesOnDisk !== totalEntries) continue;

    const centralDirSize = buffer.readUInt32LE(pos + 12);
    const centralDirOffset = buffer.readUInt32LE(pos + 16);

    // The central directory must be contained in the buffer and terminate
    // before the EOCD record itself.
    if (centralDirOffset + centralDirSize > buffer.length) continue;
    if (centralDirOffset + centralDirSize > pos) continue;

    // A plausible-looking EOCD still has to point at a real central directory:
    // an accidental signature inside compressed data will not.
    if (totalEntries > 0) {
      if (centralDirOffset + 4 > buffer.length) continue;
      if (buffer.readUInt32LE(centralDirOffset) !== CENTRAL_DIR_SIG) continue;
    }

    return pos;
  }
  return -1;
}

/**
 * Reject a ZIP container whose declared expansion exceeds the caps.
 *
 * Throws (distinct message naming the cap and the measured value) when the
 * archive would expand beyond the ratio or absolute byte cap, when the central
 * directory is truncated/malformed, or when the archive needs ZIP64. Returns
 * without error for a non-ZIP buffer.
 *
 * The message names limits, never file content — safe to log and to surface in
 * the ingest error path.
 */
export function assertZipExpansionSafe(
  buffer: Buffer,
  limits: ZipExpansionLimits = {},
): void {
  const maxRatio = limits.maxRatio ?? MAX_ZIP_EXPANSION_RATIO;
  const maxUncompressedBytes =
    limits.maxUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;

  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd === -1) {
    // A signature without a validatable EOCD is a truncated archive; a buffer
    // with no signature at all is a legacy OLE `.doc`/`.xls` and passes.
    if (!looksLikeZip(buffer)) return;
    throw new Error(
      "ZIP archive rejected: end-of-central-directory record not found (truncated archive)",
    );
  }

  const diskNumber = buffer.readUInt16LE(eocd + 4);
  const centralDirDisk = buffer.readUInt16LE(eocd + 6);
  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralDirSize = buffer.readUInt32LE(eocd + 12);
  const centralDirOffset = buffer.readUInt32LE(eocd + 16);

  if (diskNumber !== 0 || centralDirDisk !== 0) {
    throw new Error("ZIP archive rejected: multi-disk archives are not supported");
  }
  if (
    totalEntries === 0xffff ||
    centralDirSize === ZIP64_SENTINEL ||
    centralDirOffset === ZIP64_SENTINEL
  ) {
    throw new Error(
      "ZIP archive rejected: ZIP64 archives are not supported by the expansion guard",
    );
  }
  if (centralDirOffset + centralDirSize > buffer.length) {
    throw new Error(
      "ZIP archive rejected: central directory extends past the end of the buffer (truncated archive)",
    );
  }

  let compressedBytes = 0;
  let uncompressedBytes = 0;
  let pos = centralDirOffset;

  for (let entry = 0; entry < totalEntries; entry++) {
    if (pos + CENTRAL_DIR_ENTRY_MIN > buffer.length) {
      throw new Error(
        "ZIP archive rejected: truncated central-directory entry",
      );
    }
    if (buffer.readUInt32LE(pos) !== CENTRAL_DIR_SIG) {
      throw new Error(
        "ZIP archive rejected: malformed central-directory entry signature",
      );
    }
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const uncompressedSize = buffer.readUInt32LE(pos + 24);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);

    if (
      compressedSize === ZIP64_SENTINEL ||
      uncompressedSize === ZIP64_SENTINEL
    ) {
      throw new Error(
        "ZIP archive rejected: ZIP64 entry sizes are not supported by the expansion guard",
      );
    }

    compressedBytes += compressedSize;
    uncompressedBytes += uncompressedSize;
    pos += CENTRAL_DIR_ENTRY_MIN + nameLength + extraLength + commentLength;
  }

  if (uncompressedBytes > maxUncompressedBytes) {
    throw new Error(
      `ZIP archive rejected: declared uncompressed size ${uncompressedBytes} bytes exceeds the ${maxUncompressedBytes}-byte cap (MAX_ZIP_UNCOMPRESSED_BYTES)`,
    );
  }
  if (uncompressedBytes === 0) return;

  if (compressedBytes === 0) {
    throw new Error(
      `ZIP archive rejected: ${uncompressedBytes} uncompressed bytes declared with 0 compressed bytes (expansion ratio over the ${maxRatio}:1 cap, MAX_ZIP_EXPANSION_RATIO)`,
    );
  }

  const ratio = uncompressedBytes / compressedBytes;
  if (ratio > maxRatio) {
    throw new Error(
      `ZIP archive rejected: declared expansion ratio ${ratio.toFixed(1)}:1 (${uncompressedBytes} uncompressed / ${compressedBytes} compressed bytes) exceeds the ${maxRatio}:1 cap (MAX_ZIP_EXPANSION_RATIO)`,
    );
  }
}

/**
 * Inflate `data` in streaming and return the ACTUAL byte count, aborting as
 * soon as the output passes `budget`. Peak memory is one zlib chunk, never the
 * inflated document: the output is counted and discarded (review finding —
 * `resourceLimits` does not bound Buffer memory, so the bound must be enforced
 * on the bytes themselves).
 */
function countInflatedBytes(data: Buffer, budget: number): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const inflater = createInflateRaw();
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      inflater.destroy();
      reject(err);
    };

    inflater.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > budget) {
        fail(
          new Error(
            `ZIP archive rejected: actual uncompressed size exceeds the ${budget}-byte remaining cap (MAX_ZIP_UNCOMPRESSED_BYTES)`,
          ),
        );
      }
    });
    inflater.on("error", () => {
      // Do not surface zlib's internals: the entry simply cannot be verified,
      // and a corrupt deflate stream is rejected rather than trusted.
      fail(
        new Error(
          "ZIP archive rejected: entry could not be inflated (corrupt deflate stream)",
        ),
      );
    });
    inflater.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(total);
    });
    inflater.end(data);
  });
}

/**
 * Verify an archive's ACTUAL expansion, entry by entry, against the same
 * absolute cap — the check the declared sizes cannot give. Runs the cheap
 * declared check first (a bomb that admits its size never reaches inflation),
 * then streams every deflate entry with a running byte counter.
 *
 * Stored entries carry their bytes verbatim in the buffer, so they are already
 * bounded by the upload cap; any other compression method is refused rather
 * than trusted, because it cannot be verified here.
 */
export async function verifyZipExpansion(
  buffer: Buffer,
  limits: ZipExpansionLimits = {},
): Promise<void> {
  const maxUncompressedBytes =
    limits.maxUncompressedBytes ?? MAX_ZIP_UNCOMPRESSED_BYTES;

  assertZipExpansionSafe(buffer, limits);

  const eocd = findEndOfCentralDirectory(buffer);
  if (eocd === -1) {
    if (limits.requireContainer) {
      throw new Error(
        "ZIP archive rejected: a ZIP container extension carries no valid end-of-central-directory record",
      );
    }
    return; // non-ZIP legacy container — nothing to verify
  }

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralDirOffset = buffer.readUInt32LE(eocd + 16);

  let verifiedBytes = 0;
  let pos = centralDirOffset;

  for (let entry = 0; entry < totalEntries; entry++) {
    if (pos + CENTRAL_DIR_ENTRY_MIN > buffer.length) {
      throw new Error(
        "ZIP archive rejected: truncated central-directory entry",
      );
    }
    if (buffer.readUInt32LE(pos) !== CENTRAL_DIR_SIG) {
      throw new Error(
        "ZIP archive rejected: malformed central-directory entry signature",
      );
    }

    const method = buffer.readUInt16LE(pos + 10);
    const compressedSize = buffer.readUInt32LE(pos + 20);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extraLength = buffer.readUInt16LE(pos + 30);
    const commentLength = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);

    if (method === 0) {
      // Stored: the bytes are in the buffer; the upload cap already bounds it.
      verifiedBytes += compressedSize;
    } else if (method === 8) {
      if (localOffset + 30 > buffer.length) {
        throw new Error(
          "ZIP archive rejected: local header offset lies outside the buffer",
        );
      }
      if (buffer.readUInt32LE(localOffset) !== LOCAL_HEADER_SIG) {
        throw new Error(
          "ZIP archive rejected: malformed local-header signature",
        );
      }
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      if (dataStart > buffer.length) {
        throw new Error(
          "ZIP archive rejected: compressed data offset lies outside the buffer",
        );
      }
      const dataEnd = Math.min(buffer.length, dataStart + compressedSize);
      const actual = await countInflatedBytes(
        buffer.subarray(dataStart, dataEnd),
        maxUncompressedBytes - verifiedBytes,
      );
      verifiedBytes += actual;
    } else {
      throw new Error(
        `ZIP archive rejected: compression method ${method} cannot be verified`,
      );
    }

    if (verifiedBytes > maxUncompressedBytes) {
      throw new Error(
        `ZIP archive rejected: actual uncompressed size ${verifiedBytes} bytes exceeds the ${maxUncompressedBytes}-byte cap (MAX_ZIP_UNCOMPRESSED_BYTES)`,
      );
    }

    pos += CENTRAL_DIR_ENTRY_MIN + nameLength + extraLength + commentLength;
  }
}
