// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (D-19) — browser-safe mirror of the image request caps the
 * composer needs for its own UI checks.
 *
 * The authoritative contract is `packages/shared/src/constants/image.ts`, and
 * the server re-validates every request with `imageRequestSchema`. The
 * frontend client graph must NOT value-import the shared barrel (Phase 240
 * browser-barrel guard: the barrel re-exports the Node env loader), so these
 * numbers are mirrored here deliberately. Keep them in lockstep with the
 * shared constants; the server remains the authority if they ever drift.
 */

/** D-02 — one request carries 1–4 images. */
export const IMAGE_MAX_COUNT = 4;

/** Prompt caps (characters). */
export const IMAGE_MAX_PROMPT_CHARS = 4000;
export const IMAGE_MAX_NEGATIVE_PROMPT_CHARS = 2000;

/** Request dimension bounds and the pixel cap (4096 × 4096). */
export const IMAGE_MIN_DIMENSION = 64;
export const IMAGE_MAX_DIMENSION = 4096;
export const IMAGE_MAX_PIXELS = 4096 * 4096;

/** Sampling bounds for engines that expose them (A1111). */
export const IMAGE_MAX_STEPS = 150;
export const IMAGE_MAX_CFG_SCALE = 30;
