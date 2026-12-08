// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-06, D-10) — the metadata-strip proof.
 *
 * The fixture `image-with-parameters.png` is a real PNG assembled once by
 * `make-image-with-parameters.cjs` (beside it) with an A1111-style
 * generation-metadata `tEXt` chunk. Re-encoding through sharp must drop the
 * chunk (output buffer excludes `parameters`, metadata comments empty/absent).
 * The same suite pins the accept/reject arms: JPEG re-encodes to PNG, while a
 * non-image, an out-of-allowlist format and an oversized buffer all raise
 * `image.invalid_parameters`.
 */

import "../helpers/setupEnv";

import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import {
  normalizeImage,
  removeNormalizedImage,
} from "../../services/images/imageNormalize";
import { ImageEngineError } from "../../services/images/types";

const FIXTURE = path.join(__dirname, "../fixtures/image-with-parameters.png");

const tempPaths: string[] = [];

afterEach(async () => {
  for (const tempPath of tempPaths.splice(0)) {
    await removeNormalizedImage(tempPath);
  }
});

describe("normalizeImage — metadata hygiene (D-10)", () => {
  it("re-encodes the fixture without its generation-metadata chunk or comments", async () => {
    const input = await fs.readFile(FIXTURE);
    // The fixture really carries the A1111 generation string on the way in.
    expect(input.includes(Buffer.from("parameters"))).toBe(true);

    const normalized = await normalizeImage(input);
    tempPaths.push(normalized.tempPath);

    const output = await fs.readFile(normalized.tempPath);
    expect(output.includes(Buffer.from("parameters"))).toBe(false);

    const meta = await sharp(output).metadata();
    expect(meta.comments === undefined || meta.comments.length === 0).toBe(true);
    expect(normalized.mimeType).toBe("image/png");
    expect(normalized.width).toBe(8);
    expect(normalized.height).toBe(8);
  });

  it("accepts a JPEG (inside the engine union) and re-encodes it to PNG", async () => {
    const jpeg = await sharp({
      create: {
        width: 8,
        height: 8,
        channels: 3,
        background: { r: 200, g: 20, b: 20 },
      },
    })
      .jpeg()
      .toBuffer();

    const normalized = await normalizeImage(jpeg);
    tempPaths.push(normalized.tempPath);

    const meta = await sharp(normalized.tempPath).metadata();
    expect(meta.format).toBe("png");
    expect(normalized.mimeType).toBe("image/png");
  });

  it("rejects a non-image buffer with image.invalid_parameters", async () => {
    await expect(
      normalizeImage(Buffer.from("this is not an image")),
    ).rejects.toMatchObject({ code: "image.invalid_parameters" });
  });

  it("rejects a format outside IMAGE_ALLOWED_FORMATS (TIFF)", async () => {
    const tiff = await sharp({
      create: {
        width: 8,
        height: 8,
        channels: 3,
        background: { r: 0, g: 0, b: 0 },
      },
    })
      .tiff()
      .toBuffer();

    await expect(normalizeImage(tiff)).rejects.toBeInstanceOf(ImageEngineError);
    await expect(normalizeImage(tiff)).rejects.toMatchObject({
      code: "image.invalid_parameters",
    });
  });

  it("rejects a buffer above the byte cap", async () => {
    const input = await fs.readFile(FIXTURE);
    await expect(
      normalizeImage(input, { maxBytes: 10 }),
    ).rejects.toMatchObject({ code: "image.invalid_parameters" });
  });

  it("WR-07: writes the PNG 0600 inside a private 0700 directory, not shared /tmp", async () => {
    const normalized = await normalizeImage(await fs.readFile(FIXTURE));
    tempPaths.push(normalized.tempPath);

    expect((await fs.stat(normalized.tempPath)).mode & 0o777).toBe(0o600);
    const dir = path.dirname(normalized.tempPath);
    expect((await fs.stat(dir)).mode & 0o777).toBe(0o700);
    expect(path.basename(dir)).toMatch(/^simmetric-image-/);
  });
});

describe("removeNormalizedImage", () => {
  it("removes the temp file and never throws on a missing path", async () => {
    const normalized = await normalizeImage(
      await fs.readFile(FIXTURE),
    );
    await removeNormalizedImage(normalized.tempPath);
    await expect(fs.access(normalized.tempPath)).rejects.toBeDefined();
    await expect(
      removeNormalizedImage(path.join(path.dirname(normalized.tempPath), "gone.png")),
    ).resolves.toBeUndefined();
  });
});
