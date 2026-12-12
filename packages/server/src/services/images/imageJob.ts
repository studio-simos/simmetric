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
import { settleCostHold, type SettleImageUsage } from "../costQuotaService";
import { createQueue, getBoss, schedule } from "../jobQueue";
import { a1111Adapter } from "./a1111Adapter";
import { geminiImagesAdapter } from "./geminiImagesAdapter";
import { openaiImagesAdapter } from "./openaiImagesAdapter";
import { normalizeImage, removeNormalizedImage } from "./imageNormalize";
import { imageBytesFit } from "./imageQuotaService";
import {
  ImageEngineError,
  type ImageAdapter,
  type ImageAdapterContext,
  type ImageAdapterOutput,
  type ImageGenerationParams,
} from "./types";

/** THE single definition of the image queue name (imageService imports it). */
export const IMAGE_GENERATION_QUEUE = "image_generation";

/**
 * Pitfall 13: a local GPU generation can exceed the default 900s expiry, and
 * a retry would double the work and risk a second charge. One attempt only,
 * one hour of runway (D-13 / T-263-11).
 */
const IMAGE_QUEUE_EXPIRE_SECONDS = 3600;
const IMAGE_QUEUE_OPTIONS = {
  expireInSeconds: IMAGE_QUEUE_EXPIRE_SECONDS,
  retryLimit: 0,
} as const;

/**
 * Stale-row sweep cadence and threshold (Pitfall 14). A crashed/expired
 * request must not leave a row `running` and its hold open.
 *
 * The threshold sits STRICTLY beyond the job's own expiry plus a margin: if
 * the sweep could select a row while its worker is still alive, the sweep and
 * the worker would race to terminalize the same row and settle the same hold
 * (a double charge). `expireInSeconds + 15 min` guarantees the queue has
 * already expired a genuinely stuck job before the sweep looks.
 */
const IMAGE_SWEEP_QUEUE = "image_generation_sweep";
const IMAGE_SWEEP_CRON = "*/15 * * * *";
const IMAGE_STALE_MARGIN_MS = 15 * 60 * 1000;
export const IMAGE_STALE_THRESHOLD_MS =
  IMAGE_QUEUE_EXPIRE_SECONDS * 1000 + IMAGE_STALE_MARGIN_MS;

/**
 * WR-01 (Phase 263 review): the image quota hold must OUTLIVE the whole
 * terminal path — the job's own expiry (60 min) AND the stale sweep that
 * settles it (threshold 65 min, selected by the next quarter-hour run).
 * Deriving the hold TTL from the same numbers keeps the three constants from
 * drifting: a hold that expires first makes the worker's and the sweep's
 * settle a conditional no-op, so delivered images would bill zero.
 */
export const IMAGE_HOLD_TTL_MS =
  IMAGE_STALE_THRESHOLD_MS + IMAGE_STALE_MARGIN_MS;

/** Bounded in-flight cancel watcher (D-02). */
const IMAGE_CANCEL_POLL_MS = 5_000;

const TERMINAL_STATUSES = new Set(["succeeded", "failed", "cancelled"]);

type GeneratedImageRow = Awaited<
  ReturnType<typeof prisma.generatedImage.findMany>
>[number];

function readParams(row: { params: unknown }): Record<string, unknown> {
  const value = row.params;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readCurrency(row: { params: unknown }): string | null {
  const value = readParams(row).currency;
  return typeof value === "string" ? value : null;
}

/** The structural slice every settle site carries to the CR-01 ledger row. */
type ImageSettleRow = {
  organizationId: string;
  workspaceId: string;
  userId: string;
  chatId: string | null;
  model: string | null;
  engine: string;
  params: unknown;
};

/** CR-01 — the ledger provenance for the request's produced-image charge. */
function imageSettleUsage(
  row: ImageSettleRow,
  count: number,
): SettleImageUsage {
  return {
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    userId: row.userId,
    chatId: row.chatId,
    model: row.model ?? row.engine,
    currency: readCurrency(row),
    count,
  };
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
  if (engine === "openai") return openaiImagesAdapter;
  if (engine === "gemini") return geminiImagesAdapter;
  if (engine === "a1111") return a1111Adapter;
  throw new ImageEngineError(
    "image.provider_unavailable",
    "No adapter is available for this image engine",
  );
}

/**
 * Bounded transient retry (T-263-24). Only an adapter failure explicitly
 * marked `retryable` is retried, only while NO image has been produced (so a
 * retry can never double-charge), and at most twice. The hold is opened once
 * by the service and settled once by this worker; a retry never reserves
 * again.
 */
const IMAGE_MAX_RETRIES = 2;
const IMAGE_RETRY_BACKOFF_MS = 250;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * Terminalize a set of rows CONDITIONALLY (status notIn TERMINAL). Returns how
 * many rows this call actually transitioned; 0 means another path (the stale
 * sweep, a cancel, a prior pass) already owns them — the caller must not
 * overwrite them nor settle the hold a second time.
 */
async function markRowsTerminal(
  ids: string[],
  organizationId: string,
  status: "failed" | "cancelled",
  errorCode: string,
): Promise<number> {
  if (ids.length === 0) return 0;
  const { count } = await prisma.generatedImage.updateMany({
    where: {
      id: { in: ids },
      organizationId,
      status: { notIn: [...TERMINAL_STATUSES] },
    },
    data: { status, progress: 100, errorCode, costCents: 0 },
  });
  return count;
}

/**
 * Every per-row terminal write is conditional on the row still being
 * non-terminal. Returns false when the sweep (or a cancel) closed the row
 * first, so a late success is discarded instead of overwriting it.
 */
async function transitionRow(
  id: string,
  organizationId: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  const { count } = await prisma.generatedImage.updateMany({
    where: { id, organizationId, status: { notIn: [...TERMINAL_STATUSES] } },
    data,
  });
  return count > 0;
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
    const closed = await markRowsTerminal(
      pending.map((row) => row.id),
      organizationId,
      "cancelled",
      "image.cancelled",
    );
    // Only the path that actually closed the rows may settle; a 0 count means
    // the sweep already did.
    if (closed > 0) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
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
  // Counts the rows THIS worker actually transitioned; a 0 count at terminal
  // time means the stale sweep already closed the request and owns the settle.
  let transitioned = 0;
  // WR-03: the engine attempt is recorded ONCE (in the finally) whether it
  // succeeded, failed, timed out or was aborted by a cancel — a call that left
  // the machine must never be invisible to the privacy audit.
  let engineInvoked = false;
  let engineBaseUrl: string | undefined;

  // D-02: combine the pg-boss job signal with a bounded watcher that re-reads
  // cancelRequestedAt. A set flag aborts the in-flight HTTP call; the late
  // response is discarded without a storage put or a charge.
  const controller = new AbortController();
  // IN-06: distinguish a pg-boss job expiry (the queue aborts at
  // expireInSeconds) from a user cancel — the two terminalize differently.
  let jobAborted = false;
  const onJobAbort = () => {
    jobAborted = true;
    controller.abort();
  };
  if (jobSignal) {
    if (jobSignal.aborted) {
      jobAborted = true;
      controller.abort();
    } else jobSignal.addEventListener("abort", onJobAbort, { once: true });
  }
  let cancelObserved = false;
  const cancelWatcher = setInterval(() => {
    void prisma.generatedImage
      .findFirst({
        where: { requestId, organizationId, cancelRequestedAt: { not: null } },
        select: { id: true },
      })
      .then((flag) => {
        if (flag) {
          cancelObserved = true;
          controller.abort();
        }
      })
      .catch(() => undefined); // best-effort watcher — never fails the job
  }, IMAGE_CANCEL_POLL_MS);
  cancelWatcher.unref?.();

  // IN-06: the terminal outcome for an aborted engine call. A user cancel
  // (flag observed) stays `cancelled`; a pg-boss job expiry is a failure, not
  // a cancellation the user asked for.
  const abortOutcome = (): { status: "cancelled" | "failed"; code: string } =>
    jobAborted && !cancelObserved
      ? { status: "failed", code: "image.engine_unreachable" }
      : { status: "cancelled", code: "image.cancelled" };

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
    engineBaseUrl = provider.baseUrl;
    const adapterContext: ImageAdapterContext = {
      baseUrl: provider.baseUrl,
      ...(lead.model ? { model: lead.model } : {}),
      apiKey: provider.apiKey ? decrypt(provider.apiKey) : null,
      signal: controller.signal,
    };
    const baseParams: ImageGenerationParams = {
      prompt: lead.prompt,
      ...(lead.negativePrompt ? { negativePrompt: lead.negativePrompt } : {}),
      count: pending.length,
      ...pickGenerationParams(lead),
    };

    const images: ImageAdapterOutput[] = [];
    const retryState = { retries: 0 };
    const callAdapter = async (
      adapterParams: ImageGenerationParams,
    ): Promise<ImageAdapterOutput[]> => {
      for (;;) {
        try {
          const produced = await adapter.generate(adapterParams, adapterContext);
          images.push(...produced);
          return produced;
        } catch (err) {
          // Bounded transient retry only before any image exists (T-263-24).
          if (
            !(err instanceof ImageEngineError) ||
            !err.retryable ||
            images.length > 0 ||
            retryState.retries >= IMAGE_MAX_RETRIES ||
            controller.signal.aborted
          ) {
            throw err;
          }
          retryState.retries += 1;
          await sleep(IMAGE_RETRY_BACKOFF_MS * retryState.retries, controller.signal);
        }
      }
    };

    let outputs: ImageAdapterOutput[];
    // WR-03: mark the attempt BEFORE the first outbound call, so a throw,
    // timeout or cancel still records the one ledger row in the finally.
    engineInvoked = true;
    if (lead.engine === "gemini") {
      // Gemini's image contract has no batch count: one engine call per
      // requested image, concatenated into the request's outputs.
      for (let index = 0; index < pending.length; index++) {
        await callAdapter({ ...baseParams, count: 1 });
      }
      outputs = images;
    } else {
      // OpenAI-compatible and A1111 answer the whole batch in one call.
      outputs = await callAdapter(baseParams);
    }

    if (cancelObserved || controller.signal.aborted) {
      // IN-06: map a job-expiry abort to failed/engine_unreachable, keep the
      // watcher-driven path as cancelled.
      const outcome = abortOutcome();
      const closed = await markRowsTerminal(
        pending.map((row) => row.id),
        organizationId,
        outcome.status,
        outcome.code,
      );
      if (closed > 0) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
      return;
    }

    // Late-cancel: the flag may be written while the engine runs. The late
    // response is discarded — no storage put, no charge (D-02).
    const after = await prisma.generatedImage.findMany({
      where: { requestId, organizationId },
    });
    if (after.some((row) => row.cancelRequestedAt && !TERMINAL_STATUSES.has(row.status))) {
      const closed = await markRowsTerminal(
        pending.map((row) => row.id),
        organizationId,
        "cancelled",
        "image.cancelled",
      );
      if (closed > 0) await settleCostHold(costHoldId, 0, { holdKind: "cost" });
      return;
    }

    const storage = await getStorageProvider(organizationId);
    const currency =
      typeof readParams(lead).currency === "string"
        ? (readParams(lead).currency as string)
        : null;

    // The stale sweep may have terminalized rows while the engine ran. A late
    // success must be discarded: no storage put, no overwrite, no charge.
    const latestStatus = new Map(after.map((row) => [row.id, row.status]));

    for (let index = 0; index < pending.length; index++) {
      const row = pending[index]!;
      if (TERMINAL_STATUSES.has(latestStatus.get(row.id) ?? "")) {
        continue; // the sweep closed this row first
      }
      const output = outputs[index];
      if (!output) {
        if (
          await transitionRow(row.id, organizationId, {
            status: "failed",
            progress: 100,
            errorCode: "image.provider_unavailable",
            costCents: 0,
          })
        ) {
          transitioned += 1;
        }
        continue;
      }

      const normalized = await normalizeImage(output.bytes);
      // Phase 264 (IMG-03, D-14/D-25, T-264-06): the per-image byte quota is
      // re-checked at persist, INSIDE the same transaction that writes the
      // row. `imageBytesFit` takes the advisory lock on the workspace, reads
      // the aggregate through the transaction and returns the decision; the
      // losing side of a concurrent pair fails here, alone and uncharged.
      //
      // WR-06: a persist fault is a STORAGE fault, not a provider fault. Only
      // the key build + put are wrapped, so a DB error in the transition below
      // keeps its own classification. The temp file is unlinked on EVERY path:
      // the finally around the whole transaction covers the quota-refused early
      // return and an imageBytesFit throw too, not just the put path (temp-file
      // leak / disk-exhaustion guard).
      let persist: { kind: "quota" | "stored"; won: boolean; key: string | null };
      try {
        persist = await prisma.$transaction(async (tx) => {
          const fits = await imageBytesFit(row.workspaceId, normalized.sizeBytes, tx);
          if (!fits) {
            // Do not store the bytes and do not charge: the row fails alone with
            // the typed code. A count of 0 means the sweep already closed it.
            const { count } = await tx.generatedImage.updateMany({
              where: { id: row.id, organizationId, status: { notIn: [...TERMINAL_STATUSES] } },
              data: {
                status: "failed",
                progress: 100,
                errorCode: "image.quota_exceeded",
                costCents: 0,
              },
            });
            return { kind: "quota" as const, won: count > 0, key: null as string | null };
          }

          let put: { key: string; size?: number | null };
          try {
            const key = await buildUserStorageKey({
              organizationId,
              userId: row.userId,
              purpose: "images",
              filename: `${row.id}.png`,
            });
            put = await storage.put(normalized.tempPath, key);
          } catch (err) {
            if (err instanceof ImageEngineError) throw err;
            throw new ImageEngineError(
              "image.storage_failed",
              "The generated image could not be stored",
              { cause: err },
            );
          }

          const { count } = await tx.generatedImage.updateMany({
            where: { id: row.id, organizationId, status: { notIn: [...TERMINAL_STATUSES] } },
            data: {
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
            },
          });
          return { kind: "stored" as const, won: count > 0, key: put.key as string | null };
        });
      } finally {
        await removeNormalizedImage(normalized.tempPath);
      }

      if (persist.kind === "quota") {
        // The row is terminal (failed) but no bytes were written and no cost
        // is charged; it still counts as a transition so the hold settles.
        if (persist.won) transitioned += 1;
        continue;
      }
      if (!persist.won) {
        // Lost to the sweep between the read above and this write: remove
        // the orphaned object and never count it as produced.
        if (persist.key) {
          try {
            await storage.delete?.(persist.key);
          } catch {
            // best-effort cleanup of an unowned object
          }
        }
        continue;
      }
      produced += 1;
      transitioned += 1;
    }

    // One ledger row per engine call (D-06/IMG-05) is written in the finally
    // below, so a failed, timed-out or cancelled call leaves its trace too.

    // THE single terminal settle (D-06): produced images × the rounded unit.
    // Only the path that actually transitioned a row settles; when the sweep
    // already closed the request (transitioned === 0) it owns the settle.
    // CR-01: the same flip writes the ledger row `getCostUsageCents` prices.
    if (transitioned > 0) {
      await settleCostHold(costHoldId, produced * unitCents, {
        holdKind: "cost",
        imageUsage: imageSettleUsage(lead, produced),
      });
    }
  } catch (err) {
    if (cancelObserved || controller.signal.aborted) {
      // The engine call was aborted by a user cancel or the pg-boss job
      // signal: the produced count so far is charged, the rest is released. A
      // 0 count means the sweep already closed the rows and settled the hold.
      // IN-06: a job-expiry abort is `failed`, never a user `cancelled`.
      const outcome = abortOutcome();
      const closed = await markRowsTerminal(
        pending.map((row) => row.id),
        organizationId,
        outcome.status,
        outcome.code,
      );
      if (closed > 0)
        await settleCostHold(costHoldId, produced * unitCents, {
          holdKind: "cost",
          imageUsage: imageSettleUsage(lead, produced),
        });
      return;
    }
    const code =
      err instanceof ImageEngineError ? err.code : "image.provider_unavailable";
    logger.warn("[image-job] image generation failed", { requestId, code });
    const closed = await markRowsTerminal(
      pending.map((row) => row.id),
      organizationId,
      "failed",
      code,
    );
    if (closed > 0)
      await settleCostHold(costHoldId, produced * unitCents, {
        holdKind: "cost",
        imageUsage: imageSettleUsage(lead, produced),
      });
  } finally {
    clearInterval(cancelWatcher);
    jobSignal?.removeEventListener("abort", onJobAbort);
    // WR-03: EXACTLY ONE privacy-ledger row per engine attempt, whatever the
    // outcome. WR-02: the online/local split is keyed on the RESOLVED
    // destination, never the engine label — `recordProviderCall` classifies
    // loopback/RFC1918 itself, so an a1111-labelled provider pointed at a
    // public host is logged as online. The payload is the DLP-masked prompt.
    if (engineInvoked && engineBaseUrl !== undefined) {
      await recordProviderCall({
        destinationUrl: engineBaseUrl,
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
    }
  }
}

export interface StaleImageSweepResult {
  failed: number;
  cancelled: number;
}

/**
 * Pitfall 14 — reclaim rows a crashed/expired job left non-terminal.
 *
 * Selects non-terminal rows older than the threshold (a succeeded row is
 * never selected, so it can never be rewritten), groups by request, asserts
 * a single organization per request (the worker has no ALS), marks the
 * affected rows failed — or cancelled when cancelRequestedAt is set — and
 * settles each hold with the request's succeeded count. Exported for the
 * direct sweep test.
 */
export async function recoverStaleImageRequests(
  thresholdMs: number = IMAGE_STALE_THRESHOLD_MS,
): Promise<StaleImageSweepResult> {
  const cutoff = new Date(Date.now() - thresholdMs);
  const stale = await prisma.generatedImage.findMany({
    where: {
      status: { in: ["queued", "running"] },
      createdAt: { lt: cutoff },
      deletedAt: null,
    },
    select: {
      id: true,
      requestId: true,
      organizationId: true,
      workspaceId: true,
      userId: true,
      chatId: true,
      model: true,
      engine: true,
      cancelRequestedAt: true,
      costHoldId: true,
      params: true,
    },
  });
  type StaleRow = (typeof stale)[number];

  const byRequest = new Map<string, StaleRow[]>();
  for (const row of stale) {
    const list = byRequest.get(row.requestId) ?? [];
    list.push(row);
    byRequest.set(row.requestId, list);
  }

  let failed = 0;
  let cancelled = 0;
  for (const [requestId, rows] of byRequest) {
    const organizations = new Set(rows.map((row) => row.organizationId));
    if (organizations.size !== 1) {
      logger.error("[image-job] stale rows span multiple organizations — refusing", {
        requestId,
      });
      continue;
    }
    const organizationId = rows[0]!.organizationId;
    const isCancelled = rows.some((row) => row.cancelRequestedAt);
    const status = isCancelled ? "cancelled" : "failed";
    const errorCode = isCancelled ? "image.cancelled" : "image.engine_unreachable";

    const result = await prisma.generatedImage.updateMany({
      where: {
        requestId,
        organizationId,
        status: { notIn: [...TERMINAL_STATUSES] },
      },
      data: { status, progress: 100, errorCode, costCents: 0 },
    });
    if (isCancelled) cancelled += result.count;
    else failed += result.count;

    // F5 — if nothing was transitioned here, the worker (or another path)
    // already owns these rows and will settle. Never settle a hold this sweep
    // did not close.
    if (result.count === 0) continue;

    // Settle with the produced count: succeeded rows already carry their
    // per-image cost; the hold's remainder is released.
    const succeeded = await prisma.generatedImage.count({
      where: { requestId, organizationId, status: "succeeded" },
    });
    const unitCents = readNumber(readParams(rows[0]!).unitCents) ?? 0;
    const holdId = rows.find((row) => row.costHoldId)?.costHoldId ?? "";
    await settleCostHold(holdId, succeeded * unitCents, {
      holdKind: "cost",
      imageUsage: imageSettleUsage(rows[0]!, succeeded),
    });
  }

  if (failed > 0 || cancelled > 0) {
    logger.info("[image-job] stale sweep complete", { failed, cancelled });
  }
  return { failed, cancelled };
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

  // Pitfall 14: the SAME awaited init schedules the stale-row sweep — a
  // crashed request cannot leave a row running or a hold open past it. The
  // queue must exist before schedule() references it; the handler logs and
  // resolves (no retry storm). No fallback timer (pg-boss-offline contract).
  await createQueue(IMAGE_SWEEP_QUEUE);
  await schedule(IMAGE_SWEEP_QUEUE, IMAGE_SWEEP_CRON);
  await boss.work(IMAGE_SWEEP_QUEUE, async (jobs) => {
    for (const _job of jobs) {
      try {
        await recoverStaleImageRequests();
      } catch (err) {
        logger.error("[image-job] stale sweep failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });

  logger.info(
    `[image-job] consumer registered (queue ${IMAGE_GENERATION_QUEUE}, expireInSeconds 3600, retryLimit 0; sweep ${IMAGE_SWEEP_QUEUE} cron ${IMAGE_SWEEP_CRON})`,
  );
}
