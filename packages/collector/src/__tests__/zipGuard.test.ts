// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * ZIP expansion guard — S-251-16 (Phase 252).
 *
 * The archives are built by hand: a local header per entry (so the file is
 * shaped like a real archive) plus a central directory whose DECLARED sizes are
 * the attack. No multi-megabyte fixture is committed — the guard reads only
 * the central directory, so a few dozen bytes are enough to declare any size.
 */

import {
  assertZipExpansionSafe,
  verifyZipExpansion,
  MAX_ZIP_EXPANSION_RATIO,
  MAX_ZIP_UNCOMPRESSED_BYTES,
} from "../services/zipGuard";
import { deflateRawSync } from "zlib";
import { randomBytes } from "crypto";

interface ZipEntrySpec {
  name?: string;
  compressedSize: number;
  uncompressedSize: number;
}

interface ZipBuildOptions {
  /** Foreign bytes prepended before the first local header. */
  prefix?: Buffer;
  /** Foreign bytes appended after the EOCD record. */
  suffix?: Buffer;
}

function buildZip(entries: ZipEntrySpec[], options: ZipBuildOptions = {}): Buffer {
  const prefix = options.prefix ?? Buffer.alloc(0);
  const suffix = options.suffix ?? Buffer.alloc(0);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  // Offsets are absolute in the final buffer, so the prefix shifts them.
  let offset = prefix.length;

  for (const entry of entries) {
    const name = Buffer.from(entry.name ?? "word/document.xml", "utf8");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(entry.compressedSize, 18);
    local.writeUInt32LE(entry.uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(8, 10); // deflate
    central.writeUInt32LE(entry.compressedSize, 20);
    central.writeUInt32LE(entry.uncompressedSize, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);

    offset += 30 + name.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // PK\x05\x06
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  // `offset` now points at the central directory in the final buffer.
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([prefix, ...localParts, centralDir, eocd, suffix]);
}

describe("assertZipExpansionSafe (S-251-16)", () => {
  it("rejects an archive whose declared expansion ratio exceeds the cap", () => {
    const bomb = buildZip([{ compressedSize: 1_000, uncompressedSize: 250_000 }]);

    expect(() => assertZipExpansionSafe(bomb)).toThrow(
      new RegExp(`MAX_ZIP_EXPANSION_RATIO`),
    );
    expect(() => assertZipExpansionSafe(bomb)).toThrow(/250\.0:1/);
    expect(() => assertZipExpansionSafe(bomb)).toThrow(
      new RegExp(`100:1 cap`),
    );
  });

  it("rejects an archive whose declared absolute size exceeds the cap even at a benign ratio", () => {
    // 3:1 ratio — under MAX_ZIP_EXPANSION_RATIO — but 600 MB declared.
    const huge = buildZip([
      { compressedSize: 200_000_000, uncompressedSize: 600_000_000 },
    ]);

    expect(() => assertZipExpansionSafe(huge)).toThrow(
      /MAX_ZIP_UNCOMPRESSED_BYTES/,
    );
    expect(() => assertZipExpansionSafe(huge)).toThrow(/600000000/);
  });

  it("accepts a plausible office archive", () => {
    const docx = buildZip([
      { compressedSize: 10_000, uncompressedSize: 40_000 },
      { compressedSize: 5_000, uncompressedSize: 12_000 },
    ]);

    expect(() => assertZipExpansionSafe(docx)).not.toThrow();
  });

  it("keeps the exported defaults at the documented values", () => {
    expect(MAX_ZIP_EXPANSION_RATIO).toBe(100);
    expect(MAX_ZIP_UNCOMPRESSED_BYTES).toBe(512 * 1024 * 1024);
  });

  it("passes a non-ZIP buffer through untouched (legacy .doc/.xls)", () => {
    // OLE compound-file magic — what a legacy .doc/.xls starts with.
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);

    expect(() => assertZipExpansionSafe(ole)).not.toThrow();
  });

  it("rejects a truncated archive explicitly instead of treating it as non-ZIP", () => {
    const truncated = buildZip([{ compressedSize: 10, uncompressedSize: 10 }]).subarray(0, 20);
    // Starts with PK\x03\x04 but carries no EOCD record.
    expect(truncated.readUInt32LE(0)).toBe(0x04034b50);

    expect(() => assertZipExpansionSafe(truncated)).toThrow(/truncated archive/i);
  });

  it("rejects a declared zero-compressed expansion as an over-cap ratio", () => {
    const zeroCompressed = buildZip([
      { compressedSize: 0, uncompressedSize: 1_000_000 },
    ]);

    expect(() => assertZipExpansionSafe(zeroCompressed)).toThrow(
      /MAX_ZIP_EXPANSION_RATIO/,
    );
  });

  // S-251-16 finding 1: a foreign prefix or tail must not let a bomb slip past.
  it("rejects a bomb that carries a foreign prefix and tail", () => {
    const bomb = buildZip([{ compressedSize: 1_000, uncompressedSize: 250_000 }], {
      prefix: Buffer.alloc(200, 0x11),
      suffix: Buffer.alloc(300, 0x22),
    });

    expect(() => assertZipExpansionSafe(bomb)).toThrow(/MAX_ZIP_EXPANSION_RATIO/);
  });

  it("rejects a ZIP-signature buffer with no validatable EOCD (truncated, prefixed)", () => {
    // A foreign prefix followed by only a local header: the signature is inside
    // the scan window, but there is no EOCD anywhere.
    const truncated = Buffer.concat([
      Buffer.alloc(50, 0x11),
      buildZip([{ compressedSize: 10, uncompressedSize: 10 }]).subarray(0, 30),
    ]);
    expect(truncated.readUInt32LE(50)).toBe(0x04034b50);

    expect(() => assertZipExpansionSafe(truncated)).toThrow(/truncated archive/i);
  });

  it("accepts a benign archive with a short foreign tail", () => {
    const docx = buildZip(
      [{ compressedSize: 10_000, uncompressedSize: 40_000 }],
      { suffix: Buffer.alloc(256, 0x22) },
    );

    expect(() => assertZipExpansionSafe(docx)).not.toThrow();
  });

  it("ignores a ZIP signature that sits outside the leading scan window", () => {
    // 2000 foreign bytes, then a lone local-header signature and no EOCD. The
    // signature is beyond MAX_ZIP_SIGNATURE_SCAN_BYTES, so the buffer reads as
    // non-ZIP and passes — proving the window really is bounded.
    const farSignature = Buffer.concat([
      Buffer.alloc(2000, 0x22),
      (() => {
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        return header;
      })(),
    ]);

    expect(() => assertZipExpansionSafe(farSignature)).not.toThrow();
  });
});

/**
 * A real single-entry archive: the payload is deflated for real, while the
 * central directory DECLARES `declaredUncompressed` — the lie the streaming
 * verification has to catch.
 */
function buildZipWithPayload(
  payload: Buffer,
  declaredUncompressed: number,
): Buffer {
  const name = Buffer.from("word/document.xml", "utf8");
  const data = deflateRawSync(payload);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); // PK\x03\x04
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8); // deflate
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(declaredUncompressed, 22);
  local.writeUInt16LE(name.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); // PK\x01\x02
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(declaredUncompressed, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(0, 42); // local header at offset 0

  const centralDir = Buffer.concat([central, name]);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // PK\x05\x06
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(30 + name.length + data.length, 16);

  return Buffer.concat([local, name, data, centralDir, eocd]);
}

describe("verifyZipExpansion (S-251-16 streaming verification)", () => {
  it("rejects an archive that lies about its sizes (actual expansion over the cap)", async () => {
    // 2 MB of payload declared as 1 KB: the declared checks all pass.
    const payload = Buffer.alloc(2 * 1024 * 1024, 0x41);
    const archive = buildZipWithPayload(payload, 1_000);

    expect(() => assertZipExpansionSafe(archive)).not.toThrow();
    await expect(
      verifyZipExpansion(archive, { maxUncompressedBytes: 1_000_000 }),
    ).rejects.toThrow(/MAX_ZIP_UNCOMPRESSED_BYTES/);
  });

  it("accepts an honest archive and counts its real size", async () => {
    // Low-compressibility payload: a realistic ratio, under the 100:1 declared
    // cap (100k identical bytes would deflate ~870:1 and be rejected as a bomb).
    const payload = randomBytes(100_000);
    const archive = buildZipWithPayload(payload, payload.length);

    await expect(
      verifyZipExpansion(archive, { maxUncompressedBytes: 1_000_000 }),
    ).resolves.toBeUndefined();
  });

  it("rejects a declared bomb before inflating anything", async () => {
    const bomb = buildZip([{ compressedSize: 1_000, uncompressedSize: 250_000 }]);

    await expect(verifyZipExpansion(bomb)).rejects.toThrow(
      /MAX_ZIP_EXPANSION_RATIO/,
    );
  });

  it("passes a non-ZIP legacy container through untouched", async () => {
    await expect(
      verifyZipExpansion(Buffer.from("legacy OLE bytes, not a zip")),
    ).resolves.toBeUndefined();
  });

  it("rejects a ZIP container extension with no valid EOCD (requireContainer)", async () => {
    await expect(
      verifyZipExpansion(Buffer.from("not really a zip"), {
        requireContainer: true,
      }),
    ).rejects.toThrow(/no valid end-of-central-directory record/);
  });

  it("rejects an EOCD whose two entry counts disagree", async () => {
    const archive = Buffer.from(
      buildZipWithPayload(randomBytes(200), 200),
    );
    // Entries-on-disk (EOCD +8) says 2, total entries (+10) says 1.
    archive.writeUInt16LE(2, archive.length - 22 + 8);

    await expect(verifyZipExpansion(archive)).rejects.toThrow(
      /truncated archive/,
    );
  });

  it("rejects a decoy EOCD signature appended after the real record", async () => {
    const archive = buildZipWithPayload(randomBytes(200), 200);
    const withDecoy = Buffer.concat([
      archive,
      Buffer.from([0x50, 0x4b, 0x05, 0x06]),
    ]);

    // The validated record must be the highest-offset signature in the file;
    // a later decoy would let the parser read a different central directory.
    await expect(verifyZipExpansion(withDecoy)).rejects.toThrow(
      /truncated archive/,
    );
  });
});
