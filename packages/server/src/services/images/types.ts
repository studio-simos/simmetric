// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02, D-04) — the shared adapter contract for the image
 * engines.
 *
 * Types only: every adapter (`a1111Adapter`, and the remote arms added later)
 * implements `ImageAdapter.generate(params, ctx)` and returns an array of
 * `{ bytes, mime }`. Provider/model/row plumbing stays in imageService and
 * imageJob; an adapter only speaks HTTP and maps failures into the closed
 * typed family (D-11).
 */

import type { ImageEngine, ImageErrorCode } from "@simmetric-chat/shared";

export type { ImageEngine };

/** The engine-neutral generation parameters (a subset of the request body). */
export interface ImageGenerationParams {
  /** DLP-masked prompt — never the raw caller text (D-07). */
  prompt: string;
  /** DLP-masked negative prompt, when the engine supports one. */
  negativePrompt?: string;
  width?: number;
  height?: number;
  steps?: number;
  cfgScale?: number;
  seed?: number;
  /** Number of images requested (1–4, shared IMAGE_MAX_COUNT). */
  count: number;
}

/** Best-effort progress reporter, clamped to 0..100. */
export type ImageProgressCallback = (progress: number) => void;

/** Per-call adapter context: the resolved provider connection plus the job signal. */
export interface ImageAdapterContext {
  baseUrl: string;
  /**
   * The provider model name (bare id). The remote engines speak it in the
   * request body / URL path; A1111 ignores it (the loaded checkpoint decides).
   */
  model?: string;
  /** Decrypted provider key, when the provider has one. */
  apiKey?: string | null;
  /** pg-boss job signal (cancel/expiry aborts the in-flight HTTP call). */
  signal?: AbortSignal;
  /**
   * Injectable env for the egress guard (Research Pitfall 12): production
   * omits it so the guard reads `process.env`, while tests pass `{}` to pin
   * the permitted arm under CI's air-gap job (`NETWORK_EGRESS_BLOCKED=1`).
   */
  egressEnv?: NodeJS.ProcessEnv;
  onProgress?: ImageProgressCallback;
}

/** One produced image, still un-normalized (the service re-encodes before storing). */
export interface ImageAdapterOutput {
  bytes: Buffer;
  mime: string;
}

/** The contract every image engine adapter implements. */
export interface ImageAdapter {
  generate(
    params: ImageGenerationParams,
    ctx: ImageAdapterContext,
  ): Promise<ImageAdapterOutput[]>;
}

/**
 * Typed engine failure (D-11). The `code` is the closed shared family mapped
 * onto the canonical HTTP error envelope by the route; the adapter's own text
 * is never forwarded to the client.
 */
export class ImageEngineError extends Error {
  readonly code: ImageErrorCode;
  readonly retryable: boolean;

  constructor(
    code: ImageErrorCode,
    message: string,
    options?: { retryable?: boolean; cause?: unknown },
  ) {
    super(message);
    this.name = "ImageEngineError";
    this.code = code;
    this.retryable = options?.retryable ?? false;
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/** Clamp an engine-reported progress value to the row's 0..100 contract. */
export function clampProgress(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}
