// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";

import {
  IMAGE_ENGINES,
  IMAGE_ERROR_CODES,
  IMAGE_JOB_STATUSES,
  IMAGE_MAX_CFG_SCALE,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_DIMENSION,
  IMAGE_MAX_NEGATIVE_PROMPT_CHARS,
  IMAGE_MAX_PIXELS,
  IMAGE_MAX_PROMPT_CHARS,
  IMAGE_MAX_STEPS,
  IMAGE_MIN_DIMENSION,
} from "../constants/image";

/**
 * Phase 263 (IMG-01/IMG-02/IMG-06) — shared image-generation contracts.
 *
 * The request, pg-boss job payload, status and cancel shapes plus the closed
 * engine/status/error-code vocabularies. Handlers validate with safeParse and
 * answer 400 on failure (repo convention); never re-declare these in a
 * consuming package.
 */

export const imageEngineSchema = z.enum(IMAGE_ENGINES);
export type ImageEngineInput = z.infer<typeof imageEngineSchema>;

export const imageJobStatusSchema = z.enum(IMAGE_JOB_STATUSES);
export type ImageJobStatusValue = z.infer<typeof imageJobStatusSchema>;

export const imageErrorCodeSchema = z.enum(IMAGE_ERROR_CODES);
export type ImageErrorCodeValue = z.infer<typeof imageErrorCodeSchema>;

const dimensionSchema = z
  .number()
  .int()
  .min(IMAGE_MIN_DIMENSION)
  .max(IMAGE_MAX_DIMENSION);

/**
 * D-02/D-07 — POST image-request body.
 *
 * `chatId` is a REQUIRED non-empty uuid on purpose: `runInlet` keys the DLP
 * audit on it and a synthetic or empty value pollutes `addDlpMatches("")`, so
 * the request contract states the requirement rather than the caller
 * inferring it. The POST route additionally validates that the chat belongs
 * to the caller's workspace. `width`/`height` are optional as a pair (the
 * engine default applies when omitted), and every supplied value is bounded
 * so a pixel flood never reaches the provider.
 */
export const imageRequestSchema = z
  .object({
    chatId: z.string().uuid(),
    modelId: z.string().min(1),
    prompt: z.string().trim().min(1).max(IMAGE_MAX_PROMPT_CHARS),
    negativePrompt: z
      .string()
      .trim()
      .max(IMAGE_MAX_NEGATIVE_PROMPT_CHARS)
      .optional(),
    count: z.number().int().min(1).max(IMAGE_MAX_COUNT).default(1),
    width: dimensionSchema.optional(),
    height: dimensionSchema.optional(),
    steps: z.number().int().min(1).max(IMAGE_MAX_STEPS).optional(),
    cfgScale: z.number().min(0).max(IMAGE_MAX_CFG_SCALE).optional(),
    // Engine-specific: A1111 documents seed; remote OpenAI-compatible
    // endpoints may reject it (research A2), so the adapter omits it there.
    seed: z.number().int().min(0).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.width === undefined) !== (value.height === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: [value.width === undefined ? "width" : "height"],
        message: "width and height must be supplied together",
      });
    }
    if (
      value.width !== undefined &&
      value.height !== undefined &&
      value.width * value.height > IMAGE_MAX_PIXELS
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["width"],
        message: `requested dimensions exceed the ${IMAGE_MAX_PIXELS}-pixel cap`,
      });
    }
  });
export type ImageRequest = z.infer<typeof imageRequestSchema>;

/**
 * D-01/D-02 — pg-boss `image_generation` job payload. Only the request id
 * travels on the wire: the queue persists its payload, and the masked prompt
 * must be re-read from the GeneratedImage rows, never carried here.
 */
export const imageJobPayloadSchema = z.object({
  requestId: z.string().uuid(),
});
export type ImageJobPayload = z.infer<typeof imageJobPayloadSchema>;

/** One per-image status row returned by the polling route (D-01). */
export const imageStatusRowSchema = z.object({
  imageId: z.string().uuid(),
  status: imageJobStatusSchema,
  progress: z.number().int().min(0).max(100),
  errorCode: imageErrorCodeSchema.nullable(),
  mimeType: z.string().nullable(),
  sizeBytes: z.number().int().min(0).nullable(),
  width: z.number().int().min(0).nullable(),
  height: z.number().int().min(0).nullable(),
  costCents: z.number().int().min(0),
  currency: z.string().nullable(),
});
export type ImageStatusRow = z.infer<typeof imageStatusRowSchema>;

/** GET image-request status response: the request id and its image rows. */
export const imageStatusResponseSchema = z.object({
  requestId: z.string().uuid(),
  images: z.array(imageStatusRowSchema),
});
export type ImageStatusResponse = z.infer<typeof imageStatusResponseSchema>;

/** POST image-request cancel response. Idempotent: unknown/terminal ids are fine. */
export const imageCancelResponseSchema = z.object({
  requestId: z.string().uuid(),
});
export type ImageCancelResponse = z.infer<typeof imageCancelResponseSchema>;
