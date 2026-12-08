// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02, D-01/D-02) — the pg-boss image-generation worker.
 *
 * One job per REQUEST, not per image: the payload carries only `requestId`,
 * the worker re-reads the masked rows, calls the engine once and writes one
 * row per produced image. The row is the authoritative state machine.
 *
 * The worker runs OUTSIDE the request tenant ALS, so every query re-asserts
 * tenancy explicitly: rows are read by `requestId`, every row's
 * `organizationId` is asserted to agree, and all follow-up reads/writes carry
 * that organization id. Storage and the ledger use the row's organization,
 * workspace and actor — never the queue payload.
 */

import { imageJobPayloadSchema } from "@simmetric-chat/shared";
import prisma from "../../utils/prisma";
import { logger } from "../../utils/logger";
import { decrypt } from "../encryptionService";
import { getStorageProvider } from "../storageProvider";
import { buildUserStorageKey } from "../storage/userStorageKeys";
import { recordProviderCall } from "../privacyLedgerService";
import { settleCostHold } from "../costQuotaService";
import { createQueue, getBoss } from "../jobQueue";
import { a1111Adapter } from "./a1111Adapter";
import { normalizeImage, removeNormalizedImage } from "./imageNormalize";
import {
  ImageEngineError,
  type ImageAdapter,
  type ImageGenerationParams,
} from "./types";

/** THE single definition of the image queue name (imageService imports it). */
export const IMAGE_GENERATION_QUEUE = "image_generation";

/**
 * Pitfall 13: a local GPU generation can exceed the default 900s expiry, and
 * a retry would double the work and risk a second charge. One attempt only,
 * one hour of runway (D-13 / T-263-11).
 */
const IMAGE_QUEUE_OPTIONS = {
  expireInSeconds: 3600,
  retryLimit: 0,
} as const;

const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled"]);

type GeneratedImageRow = Awaited<
  ReturnType<typeof prisma.generatedImage.findMany>
>[number];

function readParams(row: GeneratedImageRow): Record<string, unknown> {
  const value = row.params;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function pickGenerationParams(row: GeneratedImageRow): Partial<ImageGenerationParams> {
  const params = readParams(row);
  return {
    ...(readNumber(params.width) !== undefined ? { width: readNumber(params.width) } : {}),
    ...(readNumber(params.height) !== undefined ? { height: readNumber(params.height) } : {}),
    ...(readNumber(params.steps) !== undefined ? { steps: readNumber(params.steps) } : {}),
    ...(readNumber(params.cfgScale) !== undefined ? { cfgScale: readNumber(params.cfgScale) } : {}),
    ...(readNumber(params.seed) !== undefined ? { seed: readNumber(params.seed) } : {}),
  };
}

function adapterFor(engine: string): ImageAdapter {
  if (engine === "a1111") return a1111Adapter;
  // The remote engines are added by the next plan; until then a row carrying
  // one is a typed provider failure, never an unhandled crash.
  throw new ImageEngineError(
    "image.provider_unavailable",
    "No adapter is available for this image engine",
  );
}

async function markRowsTerminal(
  ids: string[],
  organizationId: string,
  status: "failed" | "cancelled",
  errorCode: string,
): Promise<void> {
  if (ids.length === 0) return;
  await prisma.generatedImage.updateMany({
    where: {
      id: { in: ids },
      organizationId,
      status: { notIn: [...TERMINAL_STATUSES] },
    },
    data: { status, progress: 100, errorCode, costCents: 0 },
  });
}

async function updateRow(
  id: string,
  organizationId: string,
  data: Record<string, unknown>,
): Promise<void> {
  await prisma.generatedImage.update({
    where: { id, organizationId },
    data,
  });
}

/**
 * Process ONE image request. Exported so the direct service-plus-job test can
 * drive it without a live pg-boss.
 */
export async function processImageJob(
  data: unknown,
  jobSignal?: AbortSignal,
): Promise<void> {
  const payload = imageJobPayloadSchema.safeParse(data);
  if (!payload.success) {
    logger.warn("[image-job] payload failed schema validation — skipping (no-op)");
    return;
  }
  const { requestId } = payload.data;

  // The payload is requestId-only by design; the worker reads the rows and
  // asserts a single organization before doing anything else (Pitfall 8).
  const rows = await prisma.generatedImage.findMany({
    where: { requestId },
    orderBy: { createdAt: "asc" },
  });
  if (rows.length === 0) {
    logger.warn("[image-job] no rows for request — skipping", { requestId });
    return;
  }

  const organizationId = rows[0]!.organizationId;
  if (rows.some((row) => row.organizationId !== organizationId)) {
    logger.error("[image-job] request rows span multiple organizations — refusing", {
      requestId,
    });
    return;
  }

  const pending = rows.filter((row) => !TERMINAL_STATUSES.has(row.status));
  if (pending.length === 0) {
    // Idempotence: a second pass over a terminal request performs no engine
    // call and no settle (T-263-11).
    return;
  }

  const costHoldId = rows.find((row) => row.costHoldId)?.costHoldId ?? "";
  const unitCents = readNumber(readParams(pending[0]!).unitCents) ?? 0;

  // A cancel requested before the engine call starts: cancel without a charge.
  if (pending.some((row) => row.cancelRequestedAt)) {
    await markRowsTerminal(
      pending.map((row) => row.id),
      organizationId,
      "cancelled",
      "image.cancelled",
    );
    await settleCostHold(costHoldId, 0);
    return;
  }

  await prisma.generatedImage.updateMany({
    where: {
      requestId,
      organizationId,
      status: { in: ["queued", "running"] },
    },
    data: { status: "running" },
  });

  const lead = pending[0]!;
  let produced = 0;

  try {
    const provider = lead.providerId
      ? await prisma.provider.findUnique({
          where: { id: lead.providerId, organizationId },
        })
      : null;
    if (!provider) {
      throw new ImageEngineError(
        "image.invalid_parameters",
        "The image provider no longer exists",
      );
    }

    const adapter = adapterFor(lead.engine);
    const outputs = await adapter.generate(
      {
        prompt: lead.prompt,
        ...(lead.negativePrompt ? { negativePrompt: lead.negativePrompt } : {}),
        count: pending.length,
        ...pickGenerationParams(lead),
      },
      {
        baseUrl: provider.baseUrl,
        apiKey: provider.apiKey ? decrypt(provider.apiKey) : null,
        signal: jobSignal,
      },
    );

    // Late-cancel: the flag may be written while the engine runs. The late
    // response is discarded — no storage put, no charge (D-02).
    const after = await prisma.generatedImage.findMany({
      where: { requestId, organizationId },
    });
    if (after.some((row) => row.cancelRequestedAt && !TERMINAL_STATUSES.has(row.status))) {
      await markRowsTerminal(
        pending.map((row) => row.id),
        organizationId,
        "cancelled",
        "image.cancelled",
      );
      await settleCostHold(costHoldId, 0);
      return;
    }

    const storage = await getStorageProvider(organizationId);
    const currency =
      typeof readParams(lead).currency === "string"
        ? (readParams(lead).currency as string)
        : null;

    for (let index = 0; index < pending.length; index++) {
      const row = pending[index]!;
      const output = outputs[index];
      if (!output) {
        await updateRow(row.id, organizationId, {
          status: "failed",
          progress: 100,
          errorCode: "image.provider_unavailable",
          costCents: 0,
        });
        continue;
      }

      const normalized = await normalizeImage(output.bytes);
      try {
        const key = await buildUserStorageKey({
          organizationId,
          userId: row.userId,
          purpose: "images",
          filename: `${row.id}.png`,
        });
        const put = await storage.put(normalized.tempPath, key);
        await updateRow(row.id, organizationId, {
          status: "succeeded",
          progress: 100,
          errorCode: null,
          storageKey: put.key,
          mimeType: normalized.mimeType,
          sizeBytes: put.size ?? normalized.sizeBytes,
          width: normalized.width,
          height: normalized.height,
          costCents: unitCents,
          currency,
        });
        produced += 1;
      } finally {
        await removeNormalizedImage(normalized.tempPath);
      }
    }

    // One ledger row per engine call (D-06/IMG-05). A1111 is local: no
    // destination URL, so recordProviderCall writes metadata only.
    await recordProviderCall({
      destinationUrl: lead.engine === "a1111" ? undefined : provider.baseUrl,
      isCloudModel: false,
      ctx: {
        pipeline: "image",
        userId: lead.userId,
        providerId: lead.providerId ?? undefined,
        chatId: lead.chatId ?? undefined,
      },
      model: lead.model ?? undefined,
      payload: lead.prompt,
      bytes: Buffer.byteLength(lead.prompt, "utf8"),
    });

    // THE single terminal settle (D-06): produced images × the rounded unit.
    await settleCostHold(costHoldId, produced * unitCents);
  } catch (err) {
    const code =
      err instanceof ImageEngineError ? err.code : "image.provider_unavailable";
    logger.warn("[image-job] image generation failed", { requestId, code });
    await markRowsTerminal(
      pending.map((row) => row.id),
      organizationId,
      "failed",
      code,
    );
    await settleCostHold(costHoldId, produced * unitCents);
  }
}

/**
 * Register the image-generation consumer. Called at boot AFTER
 * startJobQueue; null-guards getBoss() internally and never blocks boot.
 */
export async function initImageGenerationScheduler(): Promise<void> {
  const boss = getBoss();
  if (!boss) {
    logger.warn("[image-job] pg-boss unavailable — image generation offline");
    return;
  }
  await createQueue(IMAGE_GENERATION_QUEUE, IMAGE_QUEUE_OPTIONS);
  await boss.work(
    IMAGE_GENERATION_QUEUE,
    { batchSize: 1, localConcurrency: 1 },
    async (jobs) => {
      for (const job of jobs) {
        await processImageJob(job.data, job.signal);
      }
    },
  );
  logger.info(
    `[image-job] consumer registered (queue ${IMAGE_GENERATION_QUEUE}, expireInSeconds 3600, retryLimit 0)`,
  );
}
