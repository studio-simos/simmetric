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

/**
 * Phase 264 (IMG-04, D-03/D-28) — the composer's image-model catalog.
 *
 * A dedicated projection: only non-sensitive provider/model fields may cross
 * to the browser. `apiKey`, `baseUrl` and any adapter text never serialize.
 * `pricePerImage` is the per-image price in the model currency (null when no
 * price is configured — the composer shows the same "no price" state as the
 * server's zero rule).
 */
export const imageModelCatalogEntrySchema = z.object({
  id: z.string().min(1),
  providerId: z.string().min(1),
  providerName: z.string(),
  name: z.string().min(1),
  model: z.string().min(1),
  engine: imageEngineSchema,
  pricePerImage: z.number().min(0).nullable(),
  isLocal: z.boolean(),
});
export type ImageModelCatalogEntry = z.infer<typeof imageModelCatalogEntrySchema>;

/** GET /providers/models/image response. */
export const imageModelCatalogSchema = z.object({
  models: z.array(imageModelCatalogEntrySchema),
});
export type ImageModelCatalog = z.infer<typeof imageModelCatalogSchema>;

/**
 * Phase 264 (IMG-04, D-07/D-17/D-22) — one chat-scoped gallery row.
 *
 * The 263 status row fields PLUS the request anchor, the stored DLP-masked
 * prompt (never the client draft), the row's engine (provenance is read from
 * it, never inferred from the currently selected model) and its creation time.
 * Extends `imageStatusRowSchema` additively — the card polls the same fields.
 */
export const imageGalleryRowSchema = imageStatusRowSchema.extend({
  requestId: z.string().uuid(),
  chatId: z.string().uuid().nullable(),
  engine: imageEngineSchema,
  prompt: z.string(),
  createdAt: z.string(),
});
export type ImageGalleryRow = z.infer<typeof imageGalleryRowSchema>;

/**
 * Phase 264 (IMG-03, D-12) — one workspace's image-byte usage.
 *
 * `usedBytes` is the integer sum of `sizeBytes` over non-deleted rows;
 * `capBytes` is `null` only when the admin explicitly chose unlimited (a
 * stored `""`/`0`). An unconfigured install resolves the 1024 MB default, so
 * the wire never confuses "unset" with "unlimited".
 */
export const imageGalleryQuotaSchema = z.object({
  usedBytes: z.number().int().min(0),
  capBytes: z.number().int().min(0).nullable(),
});
export type ImageGalleryQuota = z.infer<typeof imageGalleryQuotaSchema>;

/**
 * GET /workspaces/:workspaceId/images response (both modes).
 *
 * `quota` is the one source of truth for the gallery's quota line: the client
 * formats these bytes, it never recomputes them.
 */
export const imageGalleryListResponseSchema = z.object({
  items: z.array(imageGalleryRowSchema),
  nextCursor: z.string().nullable(),
  quota: imageGalleryQuotaSchema,
});
export type ImageGalleryListResponse = z.infer<typeof imageGalleryListResponseSchema>;

/**
 * Phase 264 (IMG-03, D-11/D-12/D-13) — the whole body of the dedicated admin
 * route `PUT /api/system/settings/images`.
 *
 * `retentionDays: null` is the OFF sentinel (images kept indefinitely); a
 * number is the whole-day window. `quotaMb: null` is the explicit UNLIMITED
 * sentinel; a positive number is the per-workspace byte cap in megabytes, and
 * `0` is the alternate unlimited spelling the resolver already honours.
 *
 * `strictObject` rejects unknown keys instead of silently stripping them, so an
 * `organizationId` in the body is an explicit 400 (both keys are
 * instance-global, D-11). The upper bounds keep a hostile value from
 * overflowing the integer byte arithmetic downstream: 3650 days is ten years,
 * and the MB value stays inside `Number.MAX_SAFE_INTEGER` when multiplied by
 * 1024×1024 by `resolveImageQuota`.
 */
export const imageSettingsSchema = z.strictObject({
  retentionDays: z.number().int().min(0).max(3650).nullable(),
  quotaMb: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
});
export type ImageSettingsInput = z.infer<typeof imageSettingsSchema>;
