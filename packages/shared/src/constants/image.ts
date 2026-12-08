// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-01/IMG-02/IMG-06) — image-generation vocabulary and caps.
 *
 * One definition point for everything the server adapters, the image job and
 * the Phase 264 composer consume: the closed engine list (D-04), the closed
 * typed error-code family (D-11), the row state vocabulary (D-01), the
 * declared moderation policy (D-09) and the request/response caps. Handlers
 * validate with safeParse (repo convention); never re-declare these in a
 * consuming package.
 */

/**
 * D-04 — the image engines a provider row can speak. `Provider.imageEngine`
 * is a free String in the DB (additive column) but the dispatch is closed at
 * these three values; anything else is a contract violation, not a handler.
 */
export const IMAGE_ENGINES = ["openai", "gemini", "a1111"] as const;
export type ImageEngine = (typeof IMAGE_ENGINES)[number];

/**
 * D-01 — the authoritative row state machine on GeneratedImage. `status` is a
 * free String in the DB; the job and the Phase 264 reader agree on this
 * closed set. `cancelRequestedAt` records intent; the terminal status writes
 * `cancelled`.
 */
export const IMAGE_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
] as const;
export type ImageJobStatus = (typeof IMAGE_JOB_STATUSES)[number];

/**
 * D-11 — one closed typed error family for the whole image domain, mapped
 * onto the canonical `{ error: { code, message, details?, requestId } }`
 * envelope. The last two codes are route-level not-found results; every
 * image code the server can emit, route ones included, belongs to this one
 * family (W10). Adapter text is never forwarded — only these codes.
 *
 * Phase 264 (IMG-03, D-14/D-25) APPENDS `image.quota_exceeded` at the END:
 * the family is append-only so every earlier index is stable. The code is
 * emitted at submit (workspace already at the cap) and at persist (this image
 * did not fit); the client renders two DISTINCT copies for the two seams.
 */
export const IMAGE_ERROR_CODES = [
  "image.engine_unreachable",
  "image.egress_blocked",
  "image.moderation_blocked",
  "image.invalid_parameters",
  "image.provider_unavailable",
  "image.storage_failed",
  "image.cancelled",
  "image.request_not_found",
  "image.not_found",
  "image.quota_exceeded",
] as const;
export type ImageErrorCode = (typeof IMAGE_ERROR_CODES)[number];

/**
 * D-09 — declared moderation policy. `provider_refusal_only` means no local
 * classifier ships in v1: a remote provider refusal maps to the typed
 * `image.moderation_blocked` code, and that mapping is the seam a future
 * classifier plugs into. An air-gapped install without a cloud classifier is
 * a declared condition, not a silent gap.
 *
 * @latentByDesign — consumed by Phase 264 docs and the composer gate
 */
export const IMAGE_MODERATION_POLICY = "provider_refusal_only" as const;
export type ImageModerationPolicy = typeof IMAGE_MODERATION_POLICY;

/** D-02 — one request carries 1–4 images (one row each). */
export const IMAGE_MAX_COUNT = 4;

/** Prompt caps (characters) — generous enough for a rich prompt, bounded. */
export const IMAGE_MAX_PROMPT_CHARS = 4000;
export const IMAGE_MAX_NEGATIVE_PROMPT_CHARS = 2000;

/**
 * Largest accepted engine response body in bytes (per request). A remote
 * engine returning more is refused with `image.storage_failed`/invalid
 * parameters rather than buffered. 25 MiB covers 4 large PNGs.
 */
export const IMAGE_MAX_RESPONSE_BYTES = 25 * 1024 * 1024;

/**
 * Largest number of models accepted from ONE discovery response. Model
 * discovery is unbounded upstream (an engine returns whatever it likes), and
 * `refreshModels` writes one row per entry — so a hostile or broken engine
 * could otherwise make one refresh perform an unbounded number of writes. A
 * longer list is truncated (first N) before the upsert loop. Generous: a real
 * A1111 install with hundreds of checkpoints still fits.
 */
export const IMAGE_MAX_DISCOVERED_MODELS = 500;

/**
 * Decompression-bomb / pixel-flood cap fed to `sharp`'s `limitInputPixels`
 * and to the request dimension refinement (4096 × 4096).
 */
export const IMAGE_MAX_PIXELS = 4096 * 4096;

/** Request dimension bounds (each axis) — inside IMAGE_MAX_PIXELS. */
export const IMAGE_MIN_DIMENSION = 64;
export const IMAGE_MAX_DIMENSION = 4096;

/** Sampling bounds for engines that expose them (A1111 / OpenAI-compatible). */
export const IMAGE_MAX_STEPS = 150;
export const IMAGE_MAX_CFG_SCALE = 30;

/**
 * D-05/IMG-06 — the MIME allowlist for a stored image: the union the three
 * engines can return (A1111 PNG; OpenAI PNG/JPEG/WebP by output_format;
 * Gemini inlineData with its declared mime). The normalizer re-derives the
 * real format from `sharp` and refuses anything outside this set.
 */
export const IMAGE_ALLOWED_FORMATS = ["image/png", "image/jpeg", "image/webp"] as const;
export type ImageAllowedFormat = (typeof IMAGE_ALLOWED_FORMATS)[number];
