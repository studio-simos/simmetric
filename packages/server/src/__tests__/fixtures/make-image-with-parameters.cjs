// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * ONE-SHOT fixture generator (Phase 263 Task 2, D-10).
 *
 * Writes `image-with-parameters.png` beside this script. It is NOT a Jest test
 * (testMatch only picks `*.test.ts`) and is not meant to run in the suite — it
 * documents how the committed binary was produced.
 *
 * sharp cannot write an arbitrary PNG `tEXt` chunk (`withMetadata()` exposes
 * only exif/icc/orientation), so the fixture is assembled byte-by-byte per the
 * PNG spec: signature, IHDR, IDAT (zlib-deflated raw scanlines), a `tEXt`
 * chunk with keyword `parameters` and an A1111-style generation string, and
 * IEND. Every chunk is length + type + data + CRC32(type+data).
 *
 * Run once: `node packages/server/src/__tests__/fixtures/make-image-with-parameters.cjs`
 * The committed PNG is the output, not this script's run.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

const WIDTH = 8;
const HEIGHT = 8;

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function buildPng() {
  // IHDR: 8-bit RGB, no interlace.
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(WIDTH, 0);
  ihdr.writeUInt32BE(HEIGHT, 4);
  ihdr.writeUInt8(8, 8); // bit depth
  ihdr.writeUInt8(2, 9); // color type: truecolour
  ihdr.writeUInt8(0, 10); // compression
  ihdr.writeUInt8(0, 11); // filter
  ihdr.writeUInt8(0, 12); // interlace

  // Raw scanlines: a filter byte then WIDTH RGB triplets, for every row.
  const row = Buffer.alloc(1 + WIDTH * 3);
  for (let x = 0; x < WIDTH; x++) {
    row[1 + x * 3] = 0x33;
    row[2 + x * 3] = 0x66;
    row[3 + x * 3] = 0x99;
  }
  const raw = Buffer.concat(Array.from({ length: HEIGHT }, () => row));
  const idat = zlib.deflateSync(raw);

  // A1111 puts the generation parameters (prompt included) in this text chunk.
  const parameters =
    "a red fox in a snowy forest\n" +
    "Negative prompt: blurry, low quality\n" +
    "Steps: 20, Sampler: Euler a, CFG scale: 7, Seed: 42, Size: 512x512";
  const text = Buffer.concat([
    Buffer.from("parameters", "latin1"),
    Buffer.from([0]),
    Buffer.from(parameters, "latin1"),
  ]);

  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("tEXt", text),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const outputPath = path.join(__dirname, "image-with-parameters.png");
fs.writeFileSync(outputPath, buildPng());
process.stdout.write(`wrote ${outputPath}\n`);
