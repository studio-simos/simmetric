// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-05, D-01/D-02/D-06/D-07) — image-request orchestration.
 *
 * The request path: validate the chat/prompt precondition, mask the prompt
 * through the SAME `runInlet` choke point the chat uses (D-07), resolve the
 * image provider/model through the tenant-scoped client, reserve ONE hold for
 * the whole request, write the per-image `GeneratedImage` rows and enqueue a
 * requestId-only job.
 *
 * The cost formula is stated HERE once (D-06):
 *
 *   unitCents    = round(pricePerImage × 100)    // per image, computed once
 *   holdCents    = count × unitCents
 *   settleCents  = produced × unitCents
 *   releaseCents = holdCents − settleCents
 *
 * The worker reads `unitCents` from the row params rather than recomputing
 * `round(produced × price × 100)`: rounding a total would let two images
 * price differently from one doubled image.
 */

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  IMAGE_ENGINES,
  IMAGE_MAX_CFG_SCALE,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_DIMENSION,
  IMAGE_MAX_PIXELS,
  IMAGE_MAX_PROMPT_CHARS,
  IMAGE_MAX_NEGATIVE_PROMPT_CHARS,
  IMAGE_MAX_STEPS,
  IMAGE_MIN_DIMENSION,
  imageJobPayloadSchema,
  type ImageEngine,
} from "@simmetric-chat/shared";
import prisma from "../../utils/prisma";
import { logger } from "../../utils/logger";
import { runInlet } from "../../filters/filterChain";
import type { FilterContext } from "../../filters/types";
import { reserveCostQuota, settleCostHold } from "../costQuotaService";
import { send } from "../jobQueue";
import { encodeCursor, keysetWhere } from "../../utils/httpError";
import { IMAGE_GENERATION_QUEUE, IMAGE_HOLD_TTL_MS } from "./imageJob";
import { assertImageQuotaAtSubmit } from "./imageQuotaService";
import { ImageEngineError } from "./types";

export interface CreateImageRequestInput {
  workspaceId: string;
  userId: string;
  /** Required by runInlet; the route validates the chat belongs to the workspace. */
  chatId: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  count: number;
  width?: number;
  height?: number;
  steps?: number;
  cfgScale?: number;
  seed?: number;
  userRoles?: string[];
}

interface CreatedImageRow {
  id: string;
  status: string;
  progress: number;
  [key: string]: unknown;
}

/**
 * The authenticated actor for a service read. Every read/cancel is scoped on
 * BOTH the actor id and its workspace: the ALS org merge is a tenancy filter,
 * not an authorization boundary, so passing a foreign workspaceId alone must
 * never expose another user's row.
 */
export interface ImageActor {
  userId: string;
  workspaceId: string;
}

export interface CreateImageRequestResult {
  requestId: string;
  images: CreatedImageRow[];
}

/**
 * D-06 — the ONE rounding rule: price per image → integer cents. "No
 * configured price" resolves to 0, never NULL/N/A (D-03).
 */
export function computeUnitCents(
  pricePerImage: Prisma.Decimal | null | undefined,
): number {
  if (pricePerImage == null) return 0;
  const cents = new Prisma.Decimal(pricePerImage).times(100).round().toNumber();
  return Number.isFinite(cents) && cents >= 0 ? cents : 0;
}

function isImageEngine(value: string | null): value is ImageEngine {
  return value !== null && (IMAGE_ENGINES as readonly string[]).includes(value);
}

function invalidImageParameters(message: string): never {
  throw new ImageEngineError("image.invalid_parameters", message);
}

/**
 * F2 — enforce the shared caps in the SERVICE, not only in the route schema.
 * A caller that invokes the service directly must not be able to forward an
 * out-of-range count/size/steps/cfgScale to the engine. Out-of-range values
 * are REJECTED with the shared typed error: the schema documents no silent
 * clamp, so the service does not invent one.
 */
function assertImageRequestWithinCaps(input: CreateImageRequestInput): void {
  if (
    !Number.isInteger(input.count) ||
    input.count < 1 ||
    input.count > IMAGE_MAX_COUNT
  ) {
    invalidImageParameters(
      `count must be an integer between 1 and ${IMAGE_MAX_COUNT}`,
    );
  }
  if (input.prompt.length > IMAGE_MAX_PROMPT_CHARS) {
    invalidImageParameters(
      `prompt exceeds ${IMAGE_MAX_PROMPT_CHARS} characters`,
    );
  }
  if (
    input.negativePrompt !== undefined &&
    input.negativePrompt.length > IMAGE_MAX_NEGATIVE_PROMPT_CHARS
  ) {
    invalidImageParameters(
      `negativePrompt exceeds ${IMAGE_MAX_NEGATIVE_PROMPT_CHARS} characters`,
    );
  }
  const hasWidth = input.width !== undefined;
  const hasHeight = input.height !== undefined;
  if (hasWidth !== hasHeight) {
    invalidImageParameters("width and height must be supplied together");
  }
  for (const [name, value] of [
    ["width", input.width],
    ["height", input.height],
  ] as const) {
    if (
      value !== undefined &&
      (!Number.isInteger(value) ||
        value < IMAGE_MIN_DIMENSION ||
        value > IMAGE_MAX_DIMENSION)
    ) {
      invalidImageParameters(
        `${name} must be an integer between ${IMAGE_MIN_DIMENSION} and ${IMAGE_MAX_DIMENSION}`,
      );
    }
  }
  if (
    input.width !== undefined &&
    input.height !== undefined &&
    input.width * input.height > IMAGE_MAX_PIXELS
  ) {
    invalidImageParameters(
      `requested dimensions exceed the ${IMAGE_MAX_PIXELS}-pixel cap`,
    );
  }
  if (
    input.steps !== undefined &&
    (!Number.isInteger(input.steps) ||
      input.steps < 1 ||
      input.steps > IMAGE_MAX_STEPS)
  ) {
    invalidImageParameters(
      `steps must be an integer between 1 and ${IMAGE_MAX_STEPS}`,
    );
  }
  if (
    input.cfgScale !== undefined &&
    (!Number.isFinite(input.cfgScale) ||
      input.cfgScale < 0 ||
      input.cfgScale > IMAGE_MAX_CFG_SCALE)
  ) {
    invalidImageParameters(
      `cfgScale must be between 0 and ${IMAGE_MAX_CFG_SCALE}`,
    );
  }
  if (
    input.seed !== undefined &&
    (!Number.isInteger(input.seed) || input.seed < 0)
  ) {
    invalidImageParameters("seed must be a non-negative integer");
  }
}

/**
 * Create one image request: DLP-mask, resolve the image model, reserve the
 * hold, write the rows and enqueue the worker.
 */
export async function createImageRequest(
  input: CreateImageRequestInput,
): Promise<CreateImageRequestResult> {
  if (!input.chatId || input.chatId.trim() === "") {
    // runInlet keys the DLP audit on a real chat id; a synthetic/empty value
    // would pollute addDlpMatches("").
    throw new ImageEngineError(
      "image.invalid_parameters",
      "A chat is required for image generation",
    );
  }
  if (!input.prompt || input.prompt.trim() === "") {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "A prompt is required for image generation",
    );
  }
  assertImageRequestWithinCaps(input);
  const count = input.count;

  // Organization comes from the workspace; the tenant extension AND-merges the
  // caller's org on this read in the request path.
  const workspace = await prisma.workspace.findFirst({
    where: { id: input.workspaceId, deletedAt: null },
    select: { organizationId: true },
  });
  if (!workspace) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The image workspace could not be resolved",
    );
  }
  const organizationId = workspace.organizationId;

  // D-14 (submit seam): a workspace already at its byte cap refuses BEFORE the
  // model resolution, the DLP work and the cost hold — an at-cap refusal
  // costs nothing. The request is scoped to `input.workspaceId`; quota usage
  // is per workspace (D-11/D-12).
  await assertImageQuotaAtSubmit(input.workspaceId);

  const model = await prisma.providerModel.findFirst({
    // WR-05: enablement is a boundary, not just a UI toggle — the same
    // provider/model gate the chat resolver enforces. The DB arm filters the
    // model; the explicit checks below cover a direct service caller whose
    // client (or a mock) returns the row anyway.
    where: { id: input.modelId, isImage: true, isEnabled: true },
    include: { provider: true },
  });
  if (!model || !model.provider) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The requested image model is not available",
    );
  }
  if (model.isEnabled !== true) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The requested image model is disabled",
    );
  }
  const provider = model.provider;
  if (provider.isEnabled !== true) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The requested image provider is disabled",
    );
  }
  if (provider.kind !== "image" || !isImageEngine(provider.imageEngine)) {
    throw new ImageEngineError(
      "image.invalid_parameters",
      "The requested model is not an image model",
    );
  }
  const engine = provider.imageEngine;

  // D-07: the SAME DLP choke point as chat, run IDENTICALLY for the main
  // prompt and the outbound negative prompt. Both fields leave the process
  // (A1111 txt2img sends both), so both must pass the org's active patterns
  // and the audit hook. The DB-free `maskPayload` scan alone would miss an
  // organization's custom patterns on this sibling path (F1).
  const inletBase: Omit<FilterContext, "message"> = {
    chatId: input.chatId,
    workspaceId: input.workspaceId,
    userId: input.userId,
    role: "user",
    metadata: { surface: "image" },
    streaming: false,
    source: "chat",
    userRoles: input.userRoles ?? [],
  };
  const maskedPrompt = (
    await runInlet({ ...inletBase, message: input.prompt })
  ).message;
  // Only the masked negative prompt is persisted and forwarded.
  const maskedNegativePrompt = input.negativePrompt
    ? (await runInlet({ ...inletBase, message: input.negativePrompt })).message
    : undefined;

  // THE cost formula (see the module header). One hold for the request.
  // WR-01: the image hold outlives the job expiry AND the stale sweep that
  // settles it — otherwise the sweep's settle would be a no-op and delivered
  // images would bill zero.
  const unitCents = computeUnitCents(model.pricePerImage);
  const holdCents = count * unitCents;
  const hold = await reserveCostQuota(input.userId, holdCents, {
    ttlMs: IMAGE_HOLD_TTL_MS,
  });

  const requestId = randomUUID();
  const currency = model.currency ?? "USD";
  const paramsBase: Record<string, unknown> = {
    ...(input.width !== undefined ? { width: input.width } : {}),
    ...(input.height !== undefined ? { height: input.height } : {}),
    ...(input.steps !== undefined ? { steps: input.steps } : {}),
    ...(input.cfgScale !== undefined ? { cfgScale: input.cfgScale } : {}),
    ...(input.seed !== undefined ? { seed: input.seed } : {}),
    unitCents,
    currency,
  };

  let created: CreatedImageRow[];
  try {
    created = await prisma.$transaction(async (tx) => {
      const rows: CreatedImageRow[] = [];
      for (let index = 0; index < count; index++) {
        const row = await tx.generatedImage.create({
          data: {
            organizationId,
            workspaceId: input.workspaceId,
            chatId: input.chatId,
            userId: input.userId,
            requestId,
            costHoldId: hold.holdId || null,
            providerId: provider.id,
            model: model.name,
            engine,
            status: "queued",
            progress: 0,
            prompt: maskedPrompt,
            negativePrompt: maskedNegativePrompt ?? null,
            currency,
            params: {
              ...paramsBase,
              index,
            } as Prisma.InputJsonValue,
          },
        });
        rows.push(row as CreatedImageRow);
      }
      return rows;
    });
  } catch (err) {
    // The hold must not leak when the rows never materialize.
    await settleCostHold(hold.holdId, 0, { holdKind: "cost" });
    throw err;
  }

  // D-02: only the request id travels on the persisted queue payload.
  try {
    const payload = imageJobPayloadSchema.parse({ requestId });
    await send(IMAGE_GENERATION_QUEUE, payload);
  } catch (err) {
    // pg-boss offline: the request stays queued rather than failing the HTTP
    // call; the stale-row sweep settles the hold if it never runs.
    logger.warn("[image-service] enqueue failed — request left queued", {
      requestId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return { requestId, images: created };
}

/**
 * Read one request's rows (status polling). Scoped on the actor's user id and
 * workspace; a foreign workspace or user gets an empty array — the same shape
 * as a missing request (non-enumerating).
 */
export async function getImageRequest(requestId: string, actor: ImageActor) {
  return prisma.generatedImage.findMany({
    where: {
      requestId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      deletedAt: null,
    },
    orderBy: { createdAt: "asc" },
  });
}

/**
 * Phase 264 (IMG-04, D-07/D-22) — the chat-scoped image list the result card
 * hydrates from after a reload.
 *
 * Actor-scoped on `userId` + `workspaceId` exactly like the 263 status route:
 * a shared chat's member sees the workspace gallery (plan 02) but never
 * another user's card. `chatId` narrows to one conversation; `deletedAt: null`
 * excludes a soft-deleted row from the card.
 */
export async function listImagesForChat(
  workspaceId: string,
  chatId: string,
  userId: string,
) {
  return prisma.generatedImage.findMany({
    where: { workspaceId, chatId, userId, deletedAt: null },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });
}

/**
 * Phase 264 (IMG-03, D-09/D-21/D-23) — the workspace gallery page.
 *
 * Whole-workspace scope (not actor-scoped like the card): every member sees
 * every row of the workspace. Only `status: "succeeded"` rows are listed — a
 * queued/running/failed row has no servable bytes and must never render as a
 * dead tile. `deletedAt: null` excludes a soft-deleted row immediately (D-23),
 * while its bytes are purged out of band.
 *
 * Keyset pagination on (createdAt DESC, id DESC): the id tiebreaker makes the
 * order total, so a page boundary between two rows sharing a millisecond
 * neither repeats nor skips one. `limit + 1` rows are fetched so `nextCursor`
 * is derived from the extra row rather than a `length === limit` guess.
 */
export async function listWorkspaceImages(
  workspaceId: string,
  options: { limit: number; cursor?: { timestamp: string; id: string } },
) {
  const baseWhere: Record<string, unknown> = {
    workspaceId,
    status: "succeeded",
    deletedAt: null,
  };
  const cursorWhere = options.cursor
    ? keysetWhere("createdAt", options.cursor)
    : null;

  const rows = await prisma.generatedImage.findMany({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- cursor-mode AND-composition over the typed base where
    where: (cursorWhere ? { AND: [cursorWhere, baseWhere] } : baseWhere) as any,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }] as const,
    take: options.limit + 1,
  });

  const hasMore = rows.length > options.limit;
  const items = hasMore ? rows.slice(0, options.limit) : rows;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor(last.createdAt, last.id) : null;
  return { items, nextCursor };
}

/**
 * Resolve one image row for the authenticated streaming route. The row must
 * belong to the actor and its workspace; anything else resolves to null, the
 * same shape as a missing row.
 */
export async function getImageForServing(imageId: string, actor: ImageActor) {
  return prisma.generatedImage.findFirst({
    where: {
      id: imageId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      deletedAt: null,
    },
  });
}

/**
 * Phase 264 (IMG-03, D-21) — resolve one image for the WORKSPACE-scoped content
 * stream. Unlike `getImageForServing` (actor-scoped for the card), any member
 * of the workspace may stream any succeeded row of that workspace. A foreign
 * workspace, a deleted row, a non-succeeded row or a missing id all resolve to
 * null — the same shape, so the route's 404 never enumerates.
 */
export async function getImageForGalleryServing(
  imageId: string,
  workspaceId: string,
) {
  return prisma.generatedImage.findFirst({
    where: {
      id: imageId,
      workspaceId,
      deletedAt: null,
      status: "succeeded",
    },
  });
}

/**
 * Phase 264 (IMG-03, D-10/D-23) — soft-delete one workspace image.
 *
 * `updateMany` with `deletedAt: null` in the predicate is the idempotency
 * gate: the first call flips the tombstone, the second matches zero rows. A
 * foreign or missing id also matches zero rows, so the caller answers the same
 * non-enumerating 404 and the aggregate never goes negative. The bytes are
 * purged out of band by `purge_generated-image`.
 */
/**
 * Soft-delete one succeeded workspace image (D-10/D-23).
 *
 * Only terminal `succeeded` rows are deletable: a queued/running row has no
 * bytes yet, and tombstoning it would let the async purge run before the
 * worker writes the key (delete-vs-generation race). Cancelling an in-flight
 * request is the dedicated cancel route's job.
 *
 * `options.userId` scopes the delete to the caller's own rows; route callers
 * omit it only for an admin or the workspace owner (D-21).
 */
export async function softDeleteWorkspaceImage(
  imageId: string,
  workspaceId: string,
  options?: { userId?: string },
): Promise<boolean> {
  const result = await prisma.generatedImage.updateMany({
    where: {
      id: imageId,
      workspaceId,
      deletedAt: null,
      status: "succeeded",
      ...(options?.userId ? { userId: options.userId } : {}),
    },
    data: { deletedAt: new Date() },
  });
  return result.count > 0;
}

/**
 * Mark a request cancelled (D-02). Idempotent: unknown ids return null and a
 * terminal request is returned unchanged. The read, the flag write and the
 * final read are all scoped on the actor so a foreign user/workspace cannot
 * cancel (or observe) another principal's request.
 */
export async function cancelImageRequest(
  requestId: string,
  actor: ImageActor,
) {
  const rows = await prisma.generatedImage.findMany({
    where: {
      requestId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      deletedAt: null,
    },
  });
  if (rows.length === 0) return null;

  await prisma.generatedImage.updateMany({
    where: {
      requestId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      status: { in: ["queued", "running"] },
      cancelRequestedAt: null,
    },
    data: { cancelRequestedAt: new Date() },
  });

  return prisma.generatedImage.findMany({
    where: {
      requestId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
    },
    orderBy: { createdAt: "asc" },
  });
}
