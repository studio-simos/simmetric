// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { isLocalDestination } from "@simmetric-chat/shared";
import { scanContent } from "./dlpFilter";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";

/**
 * Phase 221 (PRIVLOG-01..04) — Privacy Ledger service.
 *
 * One row per OUTBOUND LLM-provider call (any pipeline) with the
 * ONLINE|LOCAL split; kind="online" record the transmitted payload in the
 * DLP-masked canonical form; kind="local" record METADATA ONLY.
 *
 * Fire-and-forget contract (D-01 — logEvent idiom): a ledger failure NEVER
 * degrades the request — recordOnline/recordLocal resolve even when the
 * write fails, and every code path that logs stays non-catching (the
 * promise is dropped with a .catch that swallows, never .finally blocking).
 *
 * Privacy contract (T-221-01): the payload passes `scanContent()`
 * UNCONDITIONALLY (the ledger does not mirror DLP_ENABLED — it is never a
 * second PII channel). Head-capped at 64KB with the real byte count in
 * `bytes`. Headers, keys and credential material are NEVER recorded.
 *
 * Run aggregate (D-06): each record with a chatId feeds a per-chat summary
 * Map (dlpMatchesByChat precedent); the chat stream handler reads it ONCE at
 * stream end via getAndClearPrivacyRunSummary and rides the additive
 * `privacy` field on the done payload + assistant metadata (Phase 222
 * contract pre-annotation, doneReason convention).
 */

export const PRIVACY_PAYLOAD_CAP = 64 * 1024;

/** The caller-declared pipeline tag (D-04 — optional, default "other"). */
export interface LedgerCtx {
  pipeline?: string;
  chatId?: string;
  userId?: string;
  providerId?: string;
  documentId?: string;
}

export interface PrivacyLedgerEntry {
  kind: "online" | "local";
  origin?: "server" | "collector";
  pipeline?: string;
  providerId?: string;
  model?: string;
  userId?: string;
  chatId?: string;
  documentId?: string;
  bytes?: number;
  statusCode?: number;
  payload?: string | null;
}

const PIPELINE_WHITELIST = new Set([
  "chat",
  "widget",
  "ocr",
  "synthesis",
  "wiki",
  "title",
  "tags",
  "followups",
  "embed",
  "ner",
  "topic",
  "memory",
  "plan",
  // Phase 263 (IMG-05/D-06): generated-image engine calls carry pipeline
  // "image" — without this entry every image row is coerced to "other" and
  // the provenance filter returns nothing.
  "image",
  "other",
]);

/** Per-chat run summary (dlpMatchesByChat precedent): count + anyOnline. */
const runSummaryByChat = new Map<string, { online: boolean; counted: number }>();

function runAdd(chatId: string, online: boolean): void {
  const existing = runSummaryByChat.get(chatId) ?? { online: false, counted: 0 };
  existing.online = existing.online || online;
  existing.counted += 1;
  runSummaryByChat.set(chatId, existing);
}

/**
 * The run aggregate for ONE chat's streaming run — consumed exactly once at
 * stream end by the chat handler; the read clears (single-consumption, the
 * dlp getAndClearDlpMatches contract). Omitted (undefined) when the run
 * produced no ledger rows.
 */
export function getAndClearPrivacyRunSummary(chatId: string): { online: boolean; counted: number } | undefined {
  const summary = runSummaryByChat.get(chatId);
  if (!summary || summary.counted === 0) return undefined;
  runSummaryByChat.delete(chatId);
  return summary;
}

/** Defensive masking: the built-in sync scan (DB-free, deterministic) — the
 * ledger is NOT a second PII channel even with DLP disabled. */
export function maskPayload(text: string): string {
  return scanContent(text).redactedText;
}

/** 64KB head cap with an explicit truncation marker; real byte count stays
 * in `bytes` (UTF-8 byte length). */
export function truncateHead(text: string, cap = PRIVACY_PAYLOAD_CAP): string {
  if (Buffer.byteLength(text, "utf8") <= cap) return text;
  const marker = `\n...[privacy-ledger: payload truncated at ${cap} bytes]`;
  let sliced = text.slice(0, cap);
  while (Buffer.byteLength(sliced, "utf8") > cap) {
    sliced = sliced.slice(0, sliced.length - 1024);
  }
  return `${sliced}${marker}`;
}

/** Write ONE row (fire-and-forget). Resolves even on write failure (D-01):
 * the promise carried to callers is always resolved-void; the actual write
 * failure only logs. */
export async function recordPrivacyLedgerEntry(entry: PrivacyLedgerEntry): Promise<void> {
  try {
    const pipeline = entry.pipeline && PIPELINE_WHITELIST.has(entry.pipeline) ? entry.pipeline : "other";
    const online = entry.kind === "online";
    const writePromise = prisma.privacyLedger
      .create({
        data: {
          kind: entry.kind,
          origin: entry.origin ?? "server",
          pipeline,
          providerId: entry.providerId ?? null,
          model: entry.model ?? null,
          userId: entry.userId ?? null,
          chatId: entry.chatId ?? null,
          documentId: entry.documentId ?? null,
          bytes: entry.bytes ?? null,
          statusCode: entry.statusCode ?? null,
          // Unconditional masking + cap: ONLY online rows carry a payload;
          // local rows are metadata-only (D-07).
          payload: online ? truncateHead(maskPayload(entry.payload ?? "")) : null,
        },
      })
      .catch((err: unknown) => {
        // Never throw upward (D-01): a ledger write failure must not degrade
        // the request; log provider/context only (T-195-05 posture).
        logger.warn("[privacy-ledger] write failed", {
          kind: entry.kind,
          pipeline,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    // Drop the promise without awaiting — fire-and-forget; attach a void
    // resolution so the caller await NEVER rejects (the .catch above already
    // covers the rejection arm).
    void writePromise;
    // Run-summary feed: only rows that know the chat (threaded via ledgerCtx).
    // Post-processing pipelines (title/tags/followups) run fire-and-forget
    // AFTER the streaming run consumed its summary, so feeding them here leaks
    // an "online" cloud title call into the NEXT turn's badge (a local-only
    // chat showed "Online" after regenerate). They stay in the ledger, not in
    // the per-run aggregate.
    const isPostProcessing =
      pipeline === "title" || pipeline === "tags" || pipeline === "followups";
    if (entry.chatId && !isPostProcessing) runAdd(entry.chatId, online);
  } catch (err: unknown) {
    // Same fire-and-forget outer arm — a sync factory failure never throws.
    void err;
    logger.warn("[privacy-ledger] record setup failed", { kind: entry.kind });
  }
}

/** Online|local split for one outbound call — THE single decision site:
 * online = cloud-relayed model (`:cloud`) OR a non-local destination URL
 * (Research: the local daemon relays :cloud payloads to ollama.com — an
 * URL-only classifier would mark them local and LIE). Local rows register
 * METADATA ONLY (payload = null, D-07). Fire-and-forget (D-01). */
export async function recordProviderCall(params: {
  destinationUrl?: string;  // absent → the call never left the machine (local)
  isCloudModel?: boolean;
  ctx?: LedgerCtx;
  model?: string;
  statusCode?: number;
  payload?: string | null;
  origin?: "server" | "collector";
  bytes?: number;
}): Promise<void> {
  // THE online decision (one site): cloud-relayed (:cloud) OR non-local URL.
  const isOnline = params.isCloudModel === true ||
    (params.destinationUrl !== undefined && !isLocalDestination(params.destinationUrl));
  await recordPrivacyLedgerEntry({
    kind: isOnline ? "online" : "local",
    origin: params.origin,
    pipeline: params.ctx?.pipeline,
    providerId: params.ctx?.providerId,
    userId: params.ctx?.userId,
    chatId: params.ctx?.chatId,
    documentId: params.ctx?.documentId,
    model: params.model,
    statusCode: params.statusCode,
    bytes: params.bytes,
    payload: isOnline ? (params.payload ?? null) : null,
  });
}

/** Whitelisted read for the admin panel (PRIVLOG-03): filters validated, sort
 * pinned createdAt desc, limit ≤ 100, offset pagination. */
export async function getPrivacyLedger(params: {
  kind?: string;
  pipeline?: string;
  userId?: string;
  chatId?: string;
  // Phase 222 (D-06): additive-optional document scope — the by-document arm
  // (OCR cards / synthesis / upload outcome). Same whitelist discipline.
  documentId?: string;
  from?: Date;
  to?: Date;
  limit?: number;
  offset?: number;
}): Promise<{ logs: Array<Record<string, unknown>>; total: number }> {
  const where: Record<string, unknown> = {};
  if (params.kind === "online" || params.kind === "local") where.kind = params.kind;
  if (params.pipeline && PIPELINE_WHITELIST.has(params.pipeline)) where.pipeline = params.pipeline;
  if (params.userId) where.userId = params.userId;
  if (params.chatId) where.chatId = params.chatId;
  if (params.documentId) where.documentId = params.documentId;
  if (params.from || params.to) {
    where.createdAt = {
      ...(params.from ? { gte: params.from } : {}),
      ...(params.to ? { lte: params.to } : {}),
    };
  }
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
  const offset = Math.max(params.offset ?? 0, 0);
  const [logs, total] = await Promise.all([
    prisma.privacyLedger.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.privacyLedger.count({ where }),
  ]);
  return { logs, total };
}

/**
 * Phase 222 (D-03): additive JSON-merge of the run's privacy aggregate into
 * the metadata of the turn's USER message row — the reload-symmetry arm of
 * the badge (the assistant row already persists the aggregate since 221).
 * The latest user message of the chat is the turn's row (fresh turn just
 * created; regeneration keeps its existing last-user row). Parse-error →
 * no-op logged (never a throw: fire-and-forget posture, PRIVLOG-04).
 */
export async function mergePrivacyIntoLatestUserMessage(
  chatId: string,
  summary: { online: boolean; counted: number } | undefined,
): Promise<void> {
  if (!summary) return; // zero ledger rows → nothing to persist (badge stays absent)
  try {
    const lastUser = await prisma.chatMessage.findFirst({
      where: { chatId, role: "user" },
      orderBy: { createdAt: "desc" },
      select: { id: true, metadata: true },
    });
    if (!lastUser) return;
    let metadata: Record<string, unknown> = {};
    if (typeof lastUser.metadata === "string" && lastUser.metadata.trim()) {
      try {
        const parsed: unknown = JSON.parse(lastUser.metadata);
        if (parsed && typeof parsed === "object") metadata = parsed as Record<string, unknown>;
      } catch {
        metadata = {};
      }
    } else if (lastUser.metadata && typeof lastUser.metadata === "object") {
      metadata = lastUser.metadata as Record<string, unknown>;
    }
    await prisma.chatMessage.update({
      where: { id: lastUser.id },
      data: { metadata: JSON.stringify({ ...metadata, privacy: summary }) },
    });
  } catch (err: unknown) {
    logger.warn("[privacy-ledger] user-row privacy merge failed", {
      chatId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}