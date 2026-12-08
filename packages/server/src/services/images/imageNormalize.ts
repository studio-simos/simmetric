// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-06, D-10) — decode, validate and re-encode every produced
 * image through sharp WITHOUT metadata before it is stored.
 *
 * A1111 writes the generation parameters (including the prompt) into a PNG
 * `tEXt` chunk; remote engines may embed their own metadata. The privacy
 * control is the re-encode: sharp's default output carries no metadata, and
 * the fixture test proves the `parameters` chunk does not survive.
 *
 * The same pass enforces the input caps: a decompression bomb
 * (`limitInputPixels`), an oversized body, a non-image buffer and a format
 * outside the engine union are all typed `image.invalid_parameters`.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import {
  IMAGE_ALLOWED_FORMATS,
  IMAGE_MAX_PIXELS,
  IMAGE_MAX_RESPONSE_BYTES,
} from "@simmetric-chat/shared";
import { ImageEngineError } from "./types";

/** sharp's metadata.format value → canonical MIME. */
const FORMAT_TO_MIME: Record<string, string> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

const ALLOWED_MIME = new Set<string>(IMAGE_ALLOWED_FORMATS);

export interface NormalizedImage {
  /** Temp file holding the metadata-free PNG; the caller puts and unlinks it. */
  tempPath: string;
  mimeType: string;
  width: number;
  height: number;
  sizeBytes: number;
}

export interface NormalizeImageOptions {
  maxBytes?: number;
  maxPixels?: number;
}

/**
 * Validate and re-encode one image to a metadata-free PNG temp file.
 *
 * Throws `image.invalid_parameters` when the buffer is empty/oversized, is
 * not an image, uses a format outside `IMAGE_ALLOWED_FORMATS`, or cannot be
 * decoded within the pixel cap.
 */
export async function normalizeImage(
  buffer: Buffer,
  opts: NormalizeImageOptions = {},
): Promise<NormalizedImage> {
  const maxBytes = opts.maxBytes ?? IMAGE_MAX_RESPONSE_BYTES;
  const maxPixels = opts.maxPixels ?? IMAGE_MAX_PIXELS;

  if (buffer.length === 0) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The engine returned an empty image",
    );
  }
  if (buffer.length > maxBytes) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The engine response exceeds the image byte cap",
    );
  }

  let format: string | undefined;
  try {
    const meta = await sharp(buffer, { limitInputPixels: maxPixels }).metadata();
    format = meta.format;
  } catch (err) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The engine response is not a decodable image",
      { cause: err },
    );
  }

  const mime = format ? FORMAT_TO_MIME[format] : undefined;
  if (!mime || !ALLOWED_MIME.has(mime)) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The engine returned an unsupported image format",
    );
  }

  // WR-07: never write a prompt-derived image to a default-mode file in the
  // shared temp directory. `mkdtemp` creates a per-process 0700 directory, and
  // the file is pre-created 0600 with `wx` so sharp's `w` open PRESERVES the
  // mode (it does not tighten an existing file). No other local account can
  // read it during the put window, and a crash leaves nothing world-readable.
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "simmetric-image-"));
  const tempPath = path.join(tempDir, `${crypto.randomUUID()}.png`);

  try {
    const handle = await fs.open(tempPath, "wx", 0o600);
    await handle.close();
    const info = await sharp(buffer, { limitInputPixels: maxPixels })
      .png()
      .toFile(tempPath);
    return {
      tempPath,
      mimeType: "image/png",
      width: info.width,
      height: info.height,
      sizeBytes: info.size,
    };
  } catch (err) {
    // Best-effort cleanup: a partial temp file and its private directory must
    // not leak.
    try {
      await fs.unlink(tempPath);
    } catch {
      // Already gone / never written — ignore.
    }
    try {
      await fs.rmdir(tempDir);
    } catch {
      // Already gone — ignore.
    }
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The engine response could not be normalized",
      { cause: err },
    );
  }
}

/** Remove a normalized temp file and its private directory (best-effort —
 * never masks the primary path). */
export async function removeNormalizedImage(tempPath: string): Promise<void> {
  try {
    await fs.unlink(tempPath);
  } catch {
    // Best-effort cleanup only.
  }
  const dir = path.dirname(tempPath);
  if (path.basename(dir).startsWith("simmetric-image-")) {
    try {
      await fs.rmdir(dir);
    } catch {
      // Already gone / not ours — best-effort only.
    }
  }
}
