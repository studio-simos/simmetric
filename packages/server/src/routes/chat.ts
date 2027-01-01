// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
// Phase 189 (D-13, Plan 04 gate swap): requireWorkspaceWriteAccess is the SOLE
// enforcement gate on the chat mutates (the binary gate retired at the flip —
// flag persisted "true"). Chat GETs in chatTokens.ts/mcpPins.ts stay binary on
// requireWorkspaceAccess (D-11 read half, v1.5 debt unchanged).
import { requireWorkspaceWriteAccess } from "../middleware/rbac";
// Phase 274 (D-04, D-05, D-06, D-07): shared access predicates — no inline
// workspace-role or creator tri-checks in this route.
import {
  resolveAccessContext,
  canAccessWorkspace,
  canAccessChat,
  type AccessContext,
} from "../services/accessService";
import { runAgent, runAgentStreaming } from "../agent/orchestrator";
// Phase 207 (D-04): quota breach family — mapped 1:1 in both chat catches.
import { QuotaError, resolveWidgetQuotaPrincipal } from "../services/quotaService";
import prisma from "../utils/prisma";
import { logEvent } from "../services/eventLogService";
import { scanContentAsync, resolveActiveScanPatterns } from "../services/dlpFilter";
// Phase 281 (DLP-02): pattern-aware streaming scanner, encrypted vault and
// local-destination eligibility for chat secrets.
import {
  type StreamingSecretScanner,
  type ChatSecretEntry,
} from "../services/chatMaskingService";
import {
  writeChatSecretsInTx,
  redactChatSecretPlaceholders,
} from "../services/chatSecretService";
import { createSafeStreamingScanner } from "../services/dlpSafeScanner";
import type { Prisma } from "@prisma/client";
import {
  CHAT_SECRET_DESTINATION_METADATA_KEY,
  isChatDestinationLocal,
} from "../services/chatDestinationService";
import { isChatSecretOwner } from "../services/chatSecretAccessService";
// 261205-hp8 (D-01/D-06): multi-document attachment resolver + context
// composer (workspace-scoped silent filter, per-file ingest notice).
import {
  resolveAttachedDocuments,
  buildAttachedDocumentsContext,
} from "../services/documentAttachmentService";
// Phase 192 (D-08/D-09): stream-end DLP re-composition (plan 03).
// Phase 248 plan 04: both arms call the REPORT-returning twin and forward the
// report to the audit seam — a gate miss or a zero-substitution pass returns
// `report: null`, so `report !== null` alone decides whether a row is written.
import {
  recomposeForUserWithReport,
  extractCitedDocumentIds,
} from "../services/dlpRecomposeService";
// Phase 248 plan 04 (UNMASK-03): the sole dlp_unmask_events writer.
import { recordUnmaskEvent } from "../services/dlpUnmaskEventService";
import { getAndClearDlpMatches, getDlpBypassRoles, countByType, type DlpMatchCount } from "../filters/plugins/dlp";
// Phase 221 (D-06): the per-run privacy summary consumed ONCE at stream end —
// each provider-call row (client-wrapper/dispatch) already fed the Map.
import { getAndClearPrivacyRunSummary, mergePrivacyIntoLatestUserMessage } from "../services/privacyLedgerService";
import { getSetting, isShowServerErrorsEnabled } from "../services/systemConfigService";
import { isDlpEnabled } from "../services/dlpEnabledService";
import {
  classifyChatError,
  withChatErrorDetail,
  type ClassifiedChatError,
  type ChatErrorDetailGate,
} from "../services/chatErrorClassifier";
import { describeBoundaryError } from "../utils/boundaryError";
import { runInlet, runOutlet } from "../filters/filterChain";
import {
  withDlpStage,
  runDlpStage,
  getDlpStage,
  stageOfError,
} from "../services/dlpStage";
// Phase 276 (SEARCH-01, D-02): single write-side helper for ChatMessage.searchVectorMulti.
import { indexChatMessageVector } from "../services/chatSearchService";

import { sendPushNotification } from "../routes/push";
import { logger } from "../utils/logger";
import { chatRequestSchema } from "@simmetric-chat/shared";
import type { AgentPlan } from "@simmetric-chat/shared";
import { resolveWikilinks, extractWikilinkSlugs } from "../services/wikiLinkService";
// Phase 215 gap closure (CR-01): the chat route's display-side link-map
// resolution is lattice-scoped — the body-less service arm narrows to the
// caller's visibleSet (per-request resolve, never cached — 213 D-04).
import { getVisibilityScope, loadVisibilityScope } from "../services/visibilityScopeService";
import { recordWidgetEvent } from "../services/widgetAnalyticsService";
import { resolveMcpSourceName } from "../agent/mcpClient";
import { generateAutoTitle, generateTagsAndFollowUps, generateBatchedTitleTagsAndFollowUps } from "../services/postProcessingService";
import { getRedis } from "../services/redisService";
import type Redis from "ioredis";
import "../agent/builtinSkills"; // Ensure skills are registered
// Phase 190 (SKIL-04, D-13): explicit skillCall handling — the compiled prompt
// is built SERVER-SIDE (the frontend never compiles; D-11) from the DB row
// resolved through the D-05 scope filter (IDOR guard, Pattern 3b) and rides
// AgentRunParams.skillCall into BOTH orchestrator loops.
import * as skillService from "../services/skillService";
// Phase 191 (KNOW-01 D-03/D-05): org-scoped archive attachment resolver +
// per-chat mirror (silent filter, never a 4xx oracle).
import { resolveAttachedArchives, syncChatAttachment } from "../services/archiveAttachmentService";
// Phase 10 fix: explicit stop. The client's fetch abort does not reach the
// server through nginx until the next write; this registry lets a dedicated
// route abort the run in process.
import {
  registerActiveRun,
  requestActiveRunAbort,
  unregisterActiveRun,
} from "../services/activeRunRegistry";
import { sendError } from "../utils/httpError";

// Phase 154 (CSW-02): chat route file map — each sub-file owns one domain.
// chat.ts ← chatCrud.ts — rename/move/edit-message/link-archive mutations on chats.
// chat.ts ← chatList.ts — list chats in a workspace (with pin + message counts).
// chat.ts ← chatAgentConfig.ts — workspace agent config get/upsert + enabled skills.
// chat.ts ← chatExport.ts — export all/single chat as JSON download.
// chat.ts ← chatImport.ts — preview + confirm chat JSON import (multer in-memory).
// chat.ts ← chatRetention.ts — audited system chat-retention-days write (confirmDataLoss).
// chat.ts ← chatTokens.ts — aggregate per-message token usage for a single chat.

// Token usage threshold for push notifications
const TOKEN_THRESHOLD = 100000;

/**
 * Phase 290 (DIAG-01, D-02/D-03): read SHOW_SERVER_ERRORS once per request.
 * Widget requests never read the setting and never enable additive detail; a
 * failing config read fails closed to the default-off legacy payload.
 */
async function resolveShowServerErrors(isWidgetSource: boolean): Promise<boolean> {
  if (isWidgetSource) return false;
  try {
    return await isShowServerErrorsEnabled();
  } catch {
    return false;
  }
}

function chatErrorGate(enabled: boolean, isWidgetSource: boolean): ChatErrorDetailGate {
  return { enabled, isWidgetSource };
}

/** Top-level additive fields for canonical `sendError` chat envelopes. */
function chatCanonicalErrorExtra(
  classification: ClassifiedChatError,
  gate: ChatErrorDetailGate,
): Record<string, unknown> {
  return withChatErrorDetail({}, classification, gate);
}

function chatInternalErrorResponse(
  res: Response,
  classification: ClassifiedChatError,
  gate: ChatErrorDetailGate,
): void {
  sendError(
    res,
    500,
    "internal_error",
    "Internal server error",
    undefined,
    chatCanonicalErrorExtra(classification, gate),
  );
}

const router = Router();
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// ---------------------------------------------------------------------------
// SSE pub/sub fan-out (SCALE-02, D-03)
// ---------------------------------------------------------------------------
// When multiple server instances run behind a load balancer, a user connected
// to instance B must be able to see a chat stream originating on instance A.
// Redis pub/sub bridges the gap: the originating instance publishes each SSE
// event to channel `sse:chat:{chatId}` AFTER writing to its local client
// (fire-and-forget — pub/sub failure never blocks the local stream). Other
// instances subscribed to the same channel relay the events to their own
// connected clients.
//
// Pitfall 1: the subscriber connection uses redis.duplicate() — ioredis
// enters subscriber mode on subscribe() and cannot issue regular commands
// (PUBLISH, SET, GET) on the same connection.
//
// Pitfall 6: the originating instance must NOT relay its own published events
// back to its local client — that would double-write every token. We track
// originating chatIds in a module-level Set and skip relay for those.

/**
 * Module-level set of chatIds that THIS instance is currently originating.
 * The subscriber message handler checks this to skip relay of our own
 * published events (Pitfall 6 — double-write prevention).
 */
const originatingChats = new Set<string>();

/**
 * Publish an SSE event to the Redis pub/sub channel `sse:chat:{chatId}`.
 * Called by sendSSE() AFTER the local res.write() — fire-and-forget so a
 * pub/sub failure never breaks the local stream (D-03).
 *
 * Exposed for unit testing. Production callers use sendSSE() which calls this
 * internally.
 */
/**
 * @public — SSE pub/sub helper extracted for the fan-out test seam
 * (sseFanout.test.ts requires it from a fresh module). Phase 180
 * reviewed-keep.
 */
export function publishSSEEvent(
  res: { write: (chunk: string) => void },
  chatId: string,
  event: string,
  data: unknown,
): void {
  // 1. Local write FIRST (D-03 — local client always gets the event)
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  // 2. Fire-and-forget publish to Redis (AFTER local write)
  const redis = getRedis();
  if (redis) {
    redis
      .publish(`sse:chat:${chatId}`, JSON.stringify({ event, data }))
      .catch((err: Error) => {
        logger.warn("[sse] pub/sub publish failed (non-blocking)", {
          error: err.message,
          chatId,
        });
      });
  }
}

/**
 * Set up a Redis pub/sub subscriber for the given chatId on stream start.
 * Returns the subscriber connection (for teardown) or null when Redis is
 * unavailable (graceful degradation — SSE stays single-instance per D-02).
 *
 * @param res       The SSE response to relay events to.
 * @param chatId    The chat ID to subscribe to.
 * @param isOriginating  true if THIS instance is the origin of the stream
 *                       (it publishes events and must NOT relay its own —
 *                       Pitfall 6). false for relay-only subscribers.
 * @returns The subscriber connection, or null when Redis is unavailable.
 */
/**
 * @public — SSE subscriber bridge extracted for the fan-out test seam
 * (sseFanout.test.ts). Phase 180 reviewed-keep.
 */
export async function setupSSESubscriber(
  res: { write: (chunk: string) => void; writableEnded: boolean; on: (event: string, cb: () => void) => void },
  chatId: string,
  isOriginating: boolean,
): Promise<Redis | null> {
  const redis = getRedis();
  if (!redis) return null; // D-02: graceful degradation — single-instance mode

  // Pitfall 1: duplicate the connection for subscriber mode — the main
  // connection cannot issue regular commands after subscribe().
  const sub = redis.duplicate();

  await sub.subscribe(`sse:chat:${chatId}`);

  // Register the message handler for relay
  sub.on("message", (channel: string, message: string) => {
    // Only relay messages for our channel
    if (channel !== `sse:chat:${chatId}`) return;
    // Pitfall 6: the originating instance already wrote locally — skip relay
    if (isOriginating && originatingChats.has(chatId)) return;
    // Guard against write-after-end
    if (res.writableEnded) return;

    try {
      const parsed = JSON.parse(message) as { event: string; data: unknown };
      res.write(`event: ${parsed.event}\n`);
      res.write(`data: ${JSON.stringify(parsed.data)}\n\n`);
    } catch {
      // Malformed pub/sub message — skip (T-104-04: not raw passthrough)
    }
  });

  // Track originating chat for double-write prevention (Pitfall 6)
  if (isOriginating) {
    originatingChats.add(chatId);
  }

  // Teardown on res close — unsubscribe + disconnect to avoid leaks (T-104-05)
  res.on("close", () => {
    if (isOriginating) {
      originatingChats.delete(chatId);
    }
    sub
      .unsubscribe(`sse:chat:${chatId}`)
      .then(() => sub.disconnect())
      .catch(() => {
        // Best-effort cleanup — connection may already be closed
      });
  });

  return sub;
}

// ---------------------------------------------------------------------------
// Phase 190 (SKIL-04): explicit skillCall handling (D-11/D-13/D-09)
// ---------------------------------------------------------------------------
// The compiled prompt is built SERVER-SIDE in the route (D-11 — the frontend
// never compiles) through the mask → compile → spotlight pipeline:
//   1. resolveInvocableSkill re-resolves the slug with the D-05 scope filter
//      (IDOR guard T-190-15 — never trust the client's palette query); an
//      unresolvable/disabled/deleted slug surfaces a chat-level error notice
//      (SSE error on the stream arm, 400 on the non-stream arm — never a
//      500, never silent; D-09 explicit-invocation arm).
//   2. Mask BEFORE compile (D-13 ordering, Pitfall 5): every param value is
//      scanned via scanContentAsync gated on the SAME dlpScanEnabled the
//      message inlet uses (bypass-role semantics inherited) — the compiled
//      prompt contains only masked params.
//   3. compileTemplate (whitelisted {{param}} replacement) +
//      wrapSpotlightedTemplate (D-12 delimiters) — the result rides
//      AgentRunParams.skillCall into BOTH orchestrator loops.
//
// Both chat handlers share this block; the raw typed user message (e.g.
// "/translate Ciao mondo") persists as the normal user message — only the
// compiled prompt is injected (spotlighted user-level data, D-12).

/** Payload the route hands to the orchestrator via AgentRunParams.skillCall. */
interface SkillCallForAgent {
  slug: string;
  params: Record<string, string>;
  compiledPrompt: string;
}

/** Chat-level error notice for an unresolvable/disabled/deleted skill slug. */
function skillUnavailableNotice(slug: string): string {
  return `Skill '/${slug}' is not available`;
}

/**
 * Resolve an incoming parsed.data.skillCall server-side and build the
 * spotlighted payload for the orchestrator. Returns:
 *  - { skillCall: payload } on success;
 *  - { error: notice } when the slug does not resolve (the caller turns it
 *    into its surface-appropriate chat-level error notice — D-09).
 * When skillCall is absent the function is never called (byte-identical
 * handlers for requests without it).
 */
async function resolveSkillCallForAgent(
  skillCall: { slug: string; params?: Record<string, string> },
  workspaceId: string,
  userId: string,
  dlpScanEnabled: boolean,
): Promise<{ skillCall?: SkillCallForAgent; error?: string }> {
  const row = await skillService.resolveInvocableSkill({
    slug: skillCall.slug,
    workspaceId,
    userId, // org via the ALS tenant context (TENANT_READ_MODELS AND-merge)
  });
  if (!row) {
    return { error: skillUnavailableNotice(skillCall.slug) };
  }
  // D-13 ORDERING IS LOAD-BEARING: mask each param value BEFORE
  // compileTemplate — the compiled prompt contains only masked params;
  // reverse order double-redacts template literals and lets template-authored
  // text hide params from the scanner (Pitfall 5).
  const masked: Record<string, string> = {};
  const rawParams = skillCall.params ?? {};
  for (const [k, v] of Object.entries(rawParams)) {
    masked[k] = dlpScanEnabled ? (await scanContentAsync(v)).redactedText : v;
  }
  // Safe JSON shape (mirrors the test-preview idiom in routes/skills.ts:460-470)
  let config: Record<string, unknown> = {};
  try {
    const pc: unknown = typeof row.config === "string" ? JSON.parse(row.config) : row.config;
    if (pc !== null && typeof pc === "object" && !Array.isArray(pc)) {
      config = pc as Record<string, unknown>;
    }
  } catch {
    config = {};
  }
  const template = typeof config.template === "string" ? config.template : "";
  const defaults = (config.defaultParams as Record<string, unknown>) ?? {};
  const compiled = skillService.compileTemplate(
    template,
    masked,
    defaults,
    skillService.allowedKeysFrom(row.inputSchema, defaults),
  );
  return {
    skillCall: {
      slug: row.slug,
      params: masked,
      compiledPrompt: skillService.wrapSpotlightedTemplate(compiled),
    },
  };
}

/**
 * @openapi
 * /workspaces/{workspaceId}/chat:
 *   post:
 *     tags: [Chat]
 *     summary: Send a message and get a synchronous agent response
 *     security: [{ bearerAuth: [] }, { apiKeyAuth: [] }]
 *     parameters:
 *       - { name: workspaceId, in: path, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message: { type: string, description: User message }
 *               chatId: { type: string, description: Existing chat ID to continue }
 *               ragContext: { type: string, description: Pre-computed RAG context from widget chat (optional) }
 *     responses:
 *       200:
 *         description: Agent response with metadata
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 chatId: { type: string }
 *                 messageId: { type: string }
 *                 response: { type: string }
 *                 sources: { type: array, items: { type: object } }
 *                 toolCalls: { type: array, items: { type: object } }
 *                 iterations: { type: number }
 *                 tokenUsage: { type: object }
 *       400: { description: message is required }
 *       500: { description: Agent execution failed }
 */
// POST /api/workspaces/:workspaceId/chat — send a message and get agent response
router.post("/:workspaceId/chat", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;
  const isWidgetSource = Boolean(req.headers["x-widget-id"]);
  const showServerErrors = await resolveShowServerErrors(isWidgetSource);
  const gate = chatErrorGate(showServerErrors, isWidgetSource);

  const parsed = chatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(
      withChatErrorDetail(
        { error: "Invalid request body", details: parsed.error.flatten().fieldErrors },
        classifyChatError(parsed.error, { code: "invalid_request" }),
        gate,
      ),
    );
    return;
  }
  const { message, chatId, ragContext, providerId, model, attachedDocumentId, attachedDocumentIds } = parsed.data;
  // 261205-hp8 (D-03): the array is authoritative when present; the legacy
  // single field remains accepted for older clients.
  const requestedDocumentIds =
    attachedDocumentIds ?? (attachedDocumentId ? [attachedDocumentId as string] : []);
  // Phase 291 (code-review WR-06): the non-streaming route runs the DLP plugin
  // inlet/outlet but never consumes the per-chat match buffer — clear it when
  // the turn ends so stale counts never bleed into the next streaming turn.
  let dlpCleanupChatId: string | null = null;

  try {
    // Phase 274 (D-07): privacy-aware workspace write gate — JWT entry point
    // ONLY. The shared handleChatStream core is reused by internalWidget's
    // service-account delegate and MUST NOT run this gate (its gate is the
    // widget API key + DB workspace whitelist).
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    if (!(await canAccessWorkspace(ctx, workspaceId, { minRole: "editor" }))) {
      res.status(404).json(
        withChatErrorDetail(
          { error: "Workspace not found" },
          classifyChatError(null, { code: "invalid_request" }),
          gate,
        ),
      );
      return;
    }

    // Get or create chat (D-05): a supplied chatId must resolve shared access;
    // absent, soft-deleted, foreign or inaccessible → one 404 chat_not_found
    // and NO silent create. Full-row lookup (no narrow select).
    let chat;
    let chatCreatedInThisRequest = false;
    if (chatId) {
      const existingChat = await prisma.chat.findFirst({ where: { id: chatId as string, workspaceId } });
      if (!existingChat || !(await canAccessChat(ctx, existingChat, workspaceId))) {
        sendError(
          res,
          404,
          "chat_not_found",
          "Chat not found",
          undefined,
          chatCanonicalErrorExtra(classifyChatError(null, { code: "invalid_request" }), gate),
        );
        return;
      }
      chat = existingChat;
    }

    if (!chat) {
      chat = await prisma.chat.create({
        data: {
          workspaceId,
          name: message.substring(0, 50),
          ...(providerId && { providerId }),
          ...(model && { model }),
          // CR-03 (185-05, D-04): explicit org stamp (JWT path — the tenant
          // slot populated req.organizationId upstream).
          organizationId: req.organizationId!,
          // Phase 274 (D-03): deterministic owner stamp — the authenticated
          // actor (JWT user or widget service account via apiKeyMiddleware).
          createdBy: req.userId!,
        },
      });
      chatCreatedInThisRequest = true;
    }
    dlpCleanupChatId = chat.id;

    // Phase 232 (COST-02, D-01): the widget-session attach — the NON-STREAMING twin
    // of the streaming arm above (the header carries the session ID; absent on the
    // JWT path → byte-identical no-op). The non-streaming widget sends don't exist
    // today (the widget only streams) — the stamp is defense-in-depth for a future
    // widget arm.
    const nonStreamingWidgetSessionId = req.headers["x-widget-session-id"] as string | undefined;
    if (nonStreamingWidgetSessionId) {
      const widgetSession = await prisma.widgetSession.findUnique({
        where: { id: nonStreamingWidgetSessionId },
        select: { id: true },
      });
      if (widgetSession && chat.widgetSessionId !== widgetSession.id) {
        await prisma.chat.update({
          where: { id: chat.id },
          data: { widgetSessionId: widgetSession.id },
        });
        chat.widgetSessionId = widgetSession.id;
      }
    }

    // 261205-hp8 (D-03/D-06): resolve every attached document BEFORE the user
    // row is written — the resolved ids are persisted on it. Phase 274
    // (D-05/D-10): actor-aware silent filter — foreign/unknown/soft-deleted
    // and inaccessible ids simply vanish (no 4xx oracle).
    const resolvedDocuments = await resolveAttachedDocuments(requestedDocumentIds, workspaceId, ctx);
    const effectiveDocumentIds = resolvedDocuments.map((doc) => doc.id);
    const firstEffectiveDocumentId = effectiveDocumentIds[0];

    // Phase 281 (DLP-02, D-01/D-05): compute the DLP decision BEFORE the
    // inlet so the user row can be persisted with the MASKED canonical text
    // (never the raw message). Vault eligibility requires DLP scanning on,
    // a non-widget JWT turn, the explicit chat owner and a local non-:cloud
    // destination resolved through the turn chain.
    const userRoleNames = req.user?.roles?.map((ur: { role: { name: string } }) => ur.role.name) ?? [];
    const dlpEnabled = await isDlpEnabled();
    const dlpScanEnabled = dlpEnabled && (await getDlpBypassRoles(userRoleNames)).length === 0;
    // WR-12: the effective selection for THIS turn (request override wins over
    // the chat's saved values) — used for vault eligibility AND recorded on
    // the message so reveal/revealable evaluate the same destination later.
    const effectiveSelection = {
      providerId: providerId || chat.providerId || null,
      model: model || chat.model,
    };
    const vaultEligible = dlpScanEnabled
      && !isWidgetSource
      && isChatSecretOwner(chat, req.userId!)
      && await isChatDestinationLocal(chat, req.userId!, effectiveSelection);

    // 261205-hp8 (D-06): ground the turn in EVERY resolved document. Documents
    // still ingesting (or failed/cancelled) contribute the truthful per-file
    // notice instead of an empty injection (see buildAttachedDocumentsContext).
    const effectiveRagContext = buildAttachedDocumentsContext(ragContext, resolvedDocuments);
    // Phase 100-01: FilterChain inlet — pre-LLM filter plugins (DLP redaction
    // at priority -1). Replaces direct scanContent call; chat continues on
    // plugin crash (D-05 crash isolation). This incidentally closes the
    // pre-existing non-streaming DLP gap (RESEARCH Open Question 2).
    // 260829-n95: role NAMES threaded into the FilterContext so dlpPlugin can
    // evaluate DLP_BYPASS_ROLES (spec §2.2).
    // Phase 281 (D-01/D-05): the RAW message enters the vault-aware masker;
    // `processedMessage` is the only text persisted or handed to the model.
    const inletCtx = await withDlpStage("dlp.inlet", () =>
      runInlet({
        message,
        chatId: chat.id,
        requestId: req.requestId,
        workspaceId,
        userId: req.userId!,
        role: "user",
        metadata: {},
        streaming: false,
        // 260829-ms8: JWT route — always "chat" (widget never enters here).
        source: "chat",
        // 260829-n95: role names for the DLP bypass check — from the same
        // req.user payload authMiddleware already resolved (getUserWithRoles).
        userRoles: userRoleNames,
        chatSecretVault: { allowVault: vaultEligible, reservedText: message },
      }),
    );
    let processedMessage = inletCtx.message;
    let userSecretEntries: ChatSecretEntry[] = Array.isArray(inletCtx.metadata["chatSecretEntries"])
      ? (inletCtx.metadata["chatSecretEntries"] as ChatSecretEntry[])
      : [];

    // Save user message — Phase 281 (D-05): persist the MASKED canonical form
    // produced by the vault-aware inlet (placeholder or [REDACTED]).
    const buildUserMessageData = (
      content: string,
      includeSecretDestination: boolean,
    ): Prisma.ChatMessageUncheckedCreateInput => {
      const metadata: Record<string, unknown> = {
        ...(effectiveDocumentIds.length > 0
          ? { attachedDocumentIds: effectiveDocumentIds }
          : {}),
        ...(includeSecretDestination
          ? { [CHAT_SECRET_DESTINATION_METADATA_KEY]: effectiveSelection }
          : {}),
      };
      return {
        chatId: chat.id,
        role: "user",
        content,
        // Legacy read-through: the column keeps the first effective id.
        ...(firstEffectiveDocumentId ? { attachedDocumentId: firstEffectiveDocumentId } : {}),
        // D-05: the array is the canonical per-message record; WR-12 adds the
        // effective turn selection alongside vault rows.
        ...(Object.keys(metadata).length > 0
          ? { metadata: JSON.stringify(metadata) }
          : {}),
        // CR-03 (185-05, D-04): explicit org stamp.
        organizationId: req.organizationId!,
      };
    };
    const userSecretScope = {
      organizationId: chat.organizationId || req.organizationId!,
      workspaceId,
      chatId: chat.id,
    };
    // WR-05: the user row and its vault rows commit atomically. Phase 291
    // (DLP-01, D-05): a vault failure degrades to a redacted canonical with
    // zero vault rows (never an unrevealable [SECRET_N]) and the turn continues.
    let userMessage: { id: string };
    if (userSecretEntries.length > 0) {
      const entriesToVault = userSecretEntries;
      try {
        userMessage = await prisma.$transaction(async (tx) => {
          const created = await tx.chatMessage.create({
            data: buildUserMessageData(processedMessage, true),
          });
          await writeChatSecretsInTx(tx, created.id, userSecretScope, entriesToVault);
          return created;
        });
      } catch (err: unknown) {
        logger.warn("[agent] DLP vault write failed — degrading to [REDACTED]", {
          requestId: req.requestId,
          boundary: describeBoundaryError("dlp.vault", err),
          stage: "dlp.vault",
        });
        processedMessage = redactChatSecretPlaceholders(
          processedMessage,
          entriesToVault.map((entry) => entry.placeholder),
        );
        userSecretEntries = [];
        userMessage = await prisma.chatMessage.create({
          data: buildUserMessageData(processedMessage, false),
        });
      }
    } else {
      userMessage = await prisma.chatMessage.create({
        data: buildUserMessageData(processedMessage, false),
      });
    }
    // Phase 276 (SEARCH-01, D-02): index the stored canonical content.
    await indexChatMessageVector(userMessage.id);

    // Phase 281 (D-05): a chat named from the raw first message is re-titled
    // to the masked prefix so the title never carries a plaintext secret.
    if (
      chatCreatedInThisRequest &&
      chat.name === message.substring(0, 50) &&
      processedMessage.substring(0, 50) !== chat.name
    ) {
      const maskedName = processedMessage.substring(0, 50);
      await prisma.chat.update({ where: { id: chat.id }, data: { name: maskedName } });
      chat.name = maskedName;
    }

    // Load chat history AFTER the user row exists so the model receives the
    // masked canonical turn (Phase 281 D-05).
    // Code review WR-02: "asc + take 20" returned the OLDEST 20 messages and
    // dropped the recent ones. Read the latest window, then restore order.
    const messages = (
      await prisma.chatMessage.findMany({
        // Retention-reaped rows (soft-deleted by the reaper) must neither be
        // shown nor sent to the provider as conversation context.
        where: { chatId: chat.id, deletedAt: null },
        orderBy: { createdAt: "desc" } as const,
        take: 20,
      })
    ).reverse();

    const history = messages.map((m: { role: string; content: string }) => ({
      role: m.role as "user" | "assistant" | "system",
      content: m.content,
    }));

    // Phase 190 (SKIL-04, D-13): skillCall resolution — AFTER the chat row is
    // resolved and AFTER the inlet computed the DLP decision. The gate mirrors
    // the stream handler's dlpScanEnabled idiom (DLP_ENABLED true AND no
    // bypass role) so bypass-role semantics are inherited by the params
    // masking gate. Absent skillCall → the resolution block is skipped and
    // the handler is byte-identical (the dlpMaskingEnabled flag below is
    // still passed to the orchestrator — WR-02: the LLM-invoked custom-skill
    // path masks through the executor on every chat, skillCall or not).
    const { skillCall } = parsed.data;
    let skillCallForAgent: SkillCallForAgent | undefined;
    if (skillCall) {
      const resolved = await resolveSkillCallForAgent(skillCall, workspaceId, req.userId!, dlpScanEnabled);
      if (resolved.error) {
        // D-09 explicit-invocation arm: chat-level error notice, never a 500.
        res.status(400).json(
          withChatErrorDetail(
            { error: resolved.error },
            classifyChatError(resolved.error, { code: "skill_not_found" }),
            gate,
          ),
        );
        return;
      }
      skillCallForAgent = resolved.skillCall;
    }

    // CR-01 (D-04): resolve the caller's visibility scope once and reuse it for
    // both wiki skill execution and post-run wikilink resolution.
    const archiveVisibility = await getVisibilityScope(req.userId!, req.user);

    // Run the agent
    const result = await runAgent({
      workspaceId,
      userId: req.userId!,
      ...(req.organizationId ? { organizationId: req.organizationId } : {}),
      message: processedMessage,
      chatId: chat.id,
      history,
      ragContext: effectiveRagContext,  // Pre-computed RAG context from widget chat + attached document
      providerId: providerId || chat.providerId || undefined,
      model: model || chat.model || undefined,
      archiveId: chat.archiveId ?? undefined,  // D-08: deterministic chat-scoped archiveId
      visibleUserIds: archiveVisibility.visibleUserIds,
      // Phase 190 (SKIL-04): the spotlighted payload rides the additive-optional
      // field (Pattern 4 ordering — resolve → mask → compile → spread).
      ...(skillCallForAgent ? { skillCall: skillCallForAgent } : {}),
      // Phase 190 (WR-02, D-13): the SAME DLP decision gates the LLM-invoked
      // custom-skill executor (mask-before-compile on both invocation styles).
      dlpMaskingEnabled: dlpScanEnabled,
      // 260919 model-missing UX: user-facing chat → strict model resolution.
      // The user-selected model is honored; a missing model throws the typed
      // [MODEL_NOT_AVAILABLE] error the frontend turns into a model-choice
      // prompt (no silent substitution).
      strictModelResolution: true,
    });

    // Phase 100-01: FilterChain outlet — post-LLM filter plugins (DLP
    // redaction at priority -1) applied to the assistant response before
    // it is persisted and returned to the user.
    // 260829-n95: userRoles threaded for the outlet-side bypass check.
    const outletCtx = await runOutlet({
      message: result.response,
      chatId: chat.id,
      requestId: req.requestId,
      workspaceId,
      userId: req.userId!,
      role: "assistant",
      // Phase 291 (DLP-01, D-01): the inlet already emitted the single
      // dlp.bypassed audit for this non-streaming turn when the acting user's
      // roles intersect DLP_BYPASS_ROLES — mark the outlet so the plugin does
      // not log it a second time (still honoured for non-bypass turns).
      metadata: dlpEnabled && !dlpScanEnabled ? { dlpBypassAlreadyLogged: true } : {},
      streaming: false,
      // 260829-ms8: JWT route — always "chat" (widget never enters here).
      source: "chat",
      // 260829-n95: same acting user as the inlet — roles resolved once.
      userRoles: userRoleNames,
      // Phase 281 (D-01/D-05): vault-aware outlet — same eligibility as inlet.
      chatSecretVault: { allowVault: vaultEligible, reservedText: result.response },
    });
    let finalResponse = outletCtx.message;
    let assistantSecretEntries: ChatSecretEntry[] = Array.isArray(outletCtx.metadata["chatSecretEntries"])
      ? (outletCtx.metadata["chatSecretEntries"] as ChatSecretEntry[])
      : [];

    // Phase 192 (D-08): non-streaming re-composition twin — the SAME gate
    // ladder via recomposeForUserWithReport (source "chat" only; the widget route
    // never enters this handler). Runs AFTER the dlpPlugin redaction pass:
    // placeholders contain no PII so dlpPlugin never re-redacts them —
    // the ordering is safe by construction. Persisted canonical stays
    // MASKED (A4); the additive-optional response `content` field carries
    // the per-request re-composed text, omitted when byte-identical
    // (doneReason convention — old clients unaffected).
    const dlpRecomposeEnabledNs = dlpScanEnabled
      && ((result.sources?.length ?? 0) > 0 || effectiveDocumentIds.length > 0);
    let finalForUserNs = finalResponse;
    if (dlpRecomposeEnabledNs) {
      const recomposed = await withDlpStage("dlp.recompose", () =>
        recomposeForUserWithReport(finalResponse, {
          citedDocumentIds: extractCitedDocumentIds(result.sources),
          attachedDocumentIds: effectiveDocumentIds,
          userId: req.userId!,
          workspaceId,
          chatId: chat.id,
          user: req.user,
          isWidgetSource: false,
          requestId: req.requestId,
          // WR-02: same effective turn selection as the vault-eligibility gate.
          providerId: providerId || chat.providerId,
          model: model || chat.model,
        }),
      );
      finalForUserNs = recomposed.text;
      // Phase 248 (UNMASK-03): one event per successful unmask — written after
      // re-composition and BEFORE persistence; the persisted canonical below
      // stays the masked `finalResponse`.
      if (recomposed.report !== null) {
        await recordUnmaskEvent({
          // UNMASK-06: attribute the event to the tenant that OWNS the chat,
          // not the actor's membership org — a platform admin can act
          // cross-org, and the owning org must see its own trail.
          organizationId: chat.organizationId || req.organizationId!,
          workspaceId,
          actorUserId: req.userId!,
          chatId: chat.id,
          surface: "chat",
          ...recomposed.report,
        });
      }
    }

    // Save assistant response
    const assistantMessageData: Prisma.ChatMessageUncheckedCreateInput = {
      chatId: chat.id,
      role: "assistant",
      content: finalResponse,
      metadata: JSON.stringify({
        sources: result.sources,
        toolCalls: result.toolCalls,
        iterations: result.iterations,
        tokenUsage: result.tokenUsage ?? null,
        // Phase 203 (MCC-02, D4): additive cost snapshot on the done
        // payload — JSON-safe, null = pricing unset (N/A, never "free").
        cost: result.cost ?? null,
        modelUsed: result.resolvedModel ?? null,
        modelProvider: result.providerType ?? null,
        ...(assistantSecretEntries.length > 0
          ? { [CHAT_SECRET_DESTINATION_METADATA_KEY]: effectiveSelection }
          : {}),
      }),
      // CR-03 (185-05, D-04): explicit org stamp.
      organizationId: req.organizationId!,
    };
    const assistantSecretScope = {
      organizationId: chat.organizationId || req.organizationId!,
      workspaceId,
      chatId: chat.id,
    };
    const redactedAssistantFallbackData = (): Prisma.ChatMessageUncheckedCreateInput => ({
      ...assistantMessageData,
      content: finalResponse,
      metadata: JSON.stringify({
        sources: result.sources,
        toolCalls: result.toolCalls,
        iterations: result.iterations,
        tokenUsage: result.tokenUsage ?? null,
        cost: result.cost ?? null,
        modelUsed: result.resolvedModel ?? null,
        modelProvider: result.providerType ?? null,
      }),
    });
    const persistVaultedAssistantNs = async (): Promise<{ id: string }> => {
      const entriesToVault = assistantSecretEntries;
      try {
        return await prisma.$transaction(async (tx) => {
          const created = await tx.chatMessage.create({ data: assistantMessageData });
          await writeChatSecretsInTx(tx, created.id, assistantSecretScope, entriesToVault);
          return created;
        });
      } catch (err: unknown) {
        // Phase 291 (DLP-01, D-05): a vault failure degrades to a redacted
        // canonical with zero vault rows and lets the turn complete.
        logger.warn("[agent] DLP vault write failed — degrading to [REDACTED]", {
          requestId: req.requestId,
          boundary: describeBoundaryError("dlp.vault", err),
          stage: "dlp.vault",
        });
        const placeholders = entriesToVault.map((entry) => entry.placeholder);
        finalResponse = redactChatSecretPlaceholders(finalResponse, placeholders);
        finalForUserNs = redactChatSecretPlaceholders(finalForUserNs, placeholders);
        assistantSecretEntries = [];
        return prisma.chatMessage.create({ data: redactedAssistantFallbackData() });
      }
    };
    // Phase 281 (D-03/D-09, WR-05): the assistant row and its vault rows commit
    // atomically now that the message id can be allocated inside the transaction.
    const assistantMessage = assistantSecretEntries.length > 0
      ? await persistVaultedAssistantNs()
      : await prisma.chatMessage.create({ data: assistantMessageData });
    // Phase 276 (SEARCH-01, D-02): index the stored canonical content.
    await indexChatMessageVector(assistantMessage.id);

    await logEvent("chat", chat.id, "message", req.userId!, { iterations: result.iterations });

    // Record widget analytics event if this is a widget-originated request (per D-05)
    const widgetId = req.headers["x-widget-id"] as string | undefined;
    if (widgetId) {
      const widgetSessionId = req.headers["x-widget-session-id"] as string | undefined;
      const hasCitations = (result.sources?.length ?? 0) > 0;
      const qualityScore = hasCitations ? 1 : 0;
      recordWidgetEvent({
        widgetId,
        sessionId: widgetSessionId || null,
        // Phase 281 (D-05): analytics consumes the masked canonical text.
        query: processedMessage,
        hasCitations,
        qualityScore,
        responseLength: finalResponse?.length,
      }).catch(err => logger.error("[agent] Widget event recording failed", { error: (err instanceof Error ? err.message : String(err)) }));
    }

    // Check token usage threshold for push notification
    if (result.tokenUsage && result.tokenUsage.totalTokens > TOKEN_THRESHOLD) {
      sendPushNotification(
        "Token Usage Alert",
        `Workspace ${workspaceId.substring(0, 8)}... used ${result.tokenUsage.totalTokens.toLocaleString()} tokens`
      ).catch(() => {});
    }

    // Extract and resolve [[wikilink]] references from the agent response
    const wikilinkSlugsNs = extractWikilinkSlugs(finalResponse);
    // Phase 215 gap closure (CR-01): scope the wikilink resolution to the
    // caller's visibleSet (SC-1 — the body-less arm was a cross-org oracle).
    const resolvedWikilinksNs = await resolveWikilinks(wikilinkSlugsNs, undefined, archiveVisibility.visibleUserIds);

    res.json({
      chatId: chat.id,
      messageId: assistantMessage.id,
      response: finalResponse,
      // Phase 192 (D-09): additive optional — terminal re-composed text for
      // permitted DLP users. Omitted when byte-identical (no DLP document
      // content involved / gate not passed) — old clients unaffected.
      content: finalForUserNs !== finalResponse ? finalForUserNs : undefined,
      sources: result.sources,
      toolCalls: result.toolCalls,
      iterations: result.iterations,
      tokenUsage: result.tokenUsage,
      // Phase 203 (MCC-02, D4): additive cost snapshot.
      cost: result.cost ?? null,
      model: result.resolvedModel,
      providerType: result.providerType,
      resolvedWikilinks: resolvedWikilinksNs,
    });
  } catch (err: unknown) {
    // Phase 207 (D-04): quota breaches map 1:1 onto the HTTP contract —
    // 409 { error, quota: "tokens" } (+ advisory fields) — BEFORE the generic
    // 500 arm. The frontend keys on the `quota` field (206 D-12 family).
    if (err instanceof QuotaError) {
      res.status(err.status).json(err.payload);
      return;
    }
    const stage = stageOfError(err);
    const classified = classifyChatError(
      err,
      getDlpStage(err) ? { code: "dlp_blocked" } : undefined,
    );
    logger.error("[agent] Error:", {
      requestId: req.requestId,
      boundary: describeBoundaryError(classified.code, err),
      stage,
    });
    chatInternalErrorResponse(res, classified, gate);
  } finally {
    // WR-06: always drop any per-chat DLP match buffer left by the plugin.
    if (dlpCleanupChatId) getAndClearDlpMatches(dlpCleanupChatId);
  }
});

/**
 * @openapi
 * /workspaces/{workspaceId}/chat/stream:
 *   post:
 *     tags: [Chat]
 *     summary: Send a message and receive a streaming SSE response
 *     description: |
 *       Server-Sent Events (SSE) streaming endpoint. The response uses `text/event-stream` content type.
 *       Each event is formatted as `event: <type>\ndata: <json>\n\n`.
 *
 *       **SSE Event Types:**
 *       - `token` — A single LLM output token. Data is a raw string.
 *       - `status` — Tool execution status update. Data: `{ "message": "..." }`.
 *       - `plan` — Structured plan from the planning phase (plan mode only, emitted before `token`). Data: `{ "goal": "...", "steps": [{ "step": 1, "action": "...", "tool": "..." | null }] }`.
 *       - `citations` — RAG source citations. Data: `{ "sources": [...] }`.
 *       - `done` — Stream complete. Data: `{ chatId, messageId, iterations, tokenUsage }`.
 *       - `error` — Agent execution error. Data: `{ "error": "..." }`. When SHOW_SERVER_ERRORS is on and the request is not from the widget, additive top-level `code` (closed 11-code chat taxonomy) and `detail` (fixed sanitized phrase) are included.
 *     security: [{ bearerAuth: [] }, { apiKeyAuth: [] }]
 *     parameters:
 *       - { name: workspaceId, in: path, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message: { type: string, description: User message }
 *               chatId: { type: string, description: Existing chat ID to continue }
 *               ragContext: { type: string, description: Pre-computed RAG context from widget chat (optional) }
 *     responses:
 *       200:
 *         description: SSE stream of agent tokens and metadata
 *         content:
 *           text/event-stream:
 *             schema:
 *               type: object
 *               description: Stream of SSE events (token, status, citations, done, error)
 *       400: { description: message is required }
 *       500: { description: Agent execution failed (sent as SSE error event) }
 */
// POST /api/workspaces/:workspaceId/chat/stream — SSE streaming chat endpoint.
// Thin JWT wrapper over the shared handleChatStream core (260809-tuw): the
// internal widget route (internalWidget.ts POST /chat/stream) reuses the same
// handler with the widget-service account as the acting user.
router.post("/:workspaceId/chat/stream", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;
  const isWidgetSource = Boolean(req.headers["x-widget-id"]);
  const showServerErrors = await resolveShowServerErrors(isWidgetSource);
  const gate = chatErrorGate(showServerErrors, isWidgetSource);
  try {
    // Phase 274 (D-07): privacy-aware workspace write gate — JWT entry point
    // ONLY (never inside the shared handleChatStream core, which the
    // internalWidget service-account delegate calls directly).
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    if (!(await canAccessWorkspace(ctx, workspaceId, { minRole: "editor" }))) {
      res.status(404).json(
        withChatErrorDetail(
          { error: "Workspace not found" },
          classifyChatError(null, { code: "invalid_request" }),
          gate,
        ),
      );
      return;
    }
    // 260815-k5s: thread the body's archiveId (selected before the first
    // message) as the 4th arg. `handleChatStream` validates the full body via
    // `chatRequestSchema.safeParse` (line 426) — an invalid archiveId is
    // rejected with 400 before reaching chat.create. `?? null` normalizes
    // undefined to null so the existing `...(archiveId && { archiveId })`
    // spread at line 489 omits the key (byte-identical to today when absent).
    // Phase 274: the already-resolved AccessContext rides the trailing arg.
    await handleChatStream(
      req,
      res,
      workspaceId,
      req.body?.archiveId ?? null,
      undefined,
      undefined,
      undefined,
      undefined,
      ctx,
      gate,
    );
  } catch (err: unknown) {
    const classified = classifyChatError(err);
    logger.error("[agent/stream] Route error:", {
      requestId: req.requestId,
      boundary: describeBoundaryError(classified.code, err),
      stage: stageOfError(err),
    });
    chatInternalErrorResponse(res, classified, gate);
  }
});

/**
 * Shared SSE stream-handler core (260809-tuw). Handles body parsing, SSE
 * headers, disconnect handling, chat get-or-create, Redis pub/sub fan-out,
 * DLP progressive flush, runAgentStreaming with all callbacks, wikilinks/MCP
 * sources, persistence, citations/done events, widget analytics, and the
 * error catch. Reads ONLY req.userId (populated by the JWT authMiddleware or
 * the internal apiKeyMiddleware), the X-Widget-Id / X-Widget-Session-Id
 * headers, and req.body. The workspace is passed in by the caller:
 * - JWT route: req.params.workspaceId (behind requireWorkspaceWriteAccess)
 * - internal widget route: whitelist[0] resolved from the widget's DB
 *   WidgetWorkspace rows (IDOR-safe — never client-supplied)
 */
export async function handleChatStream(req: Request, res: Response, workspaceId: string, archiveId?: string | null, locale?: string, widgetModel?: { providerId?: string | null; model?: string | null; systemPrompt?: string | null; systemPromptIsCustom?: boolean }, chatName?: string, // Quick 261020-gf5: the per-widget cost-attribution override (the widget row's costAttributionUserId — threaded from the internal route, never client-influenced; the JWT route never sends it).
 widgetCostAttributionUserId?: string | null, accessCtx?: AccessContext, errorGate?: ChatErrorDetailGate): Promise<void> {
  // Phase 290 (DIAG-01, D-02/D-03): compute the widget/setting gate once per
  // request before the body parse so every pre-SSE HTTP arm and SSE error arm
  // shares it. The JWT wrapper passes its already-read gate so the setting is
  // read exactly once per request.
  const isWidgetSource = Boolean(req.headers["x-widget-id"]);
  const gate: ChatErrorDetailGate =
    errorGate ?? chatErrorGate(await resolveShowServerErrors(isWidgetSource), isWidgetSource);

  const parsed = chatRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(
      withChatErrorDetail(
        { error: "Invalid request body", details: parsed.error.flatten().fieldErrors },
        classifyChatError(parsed.error, { code: "invalid_request" }),
        gate,
      ),
    );
    return;
  }
  const { message, chatId, ragContext, disableRagSearch, providerId, model, attachedDocumentId, attachedDocumentIds, isRegeneration, include_thinking } = parsed.data;
  // 261205-hp8 (D-03): the array is authoritative when present; the legacy
  // single field remains accepted for older clients.
  const requestedDocumentIds =
    attachedDocumentIds ?? (attachedDocumentId ? [attachedDocumentId as string] : []);

  // 131-07 (G-131-19): the visitor locale is a WIDGET-only field — the JWT
  // route never sends it (chatRequestSchema.locale is additive-optional, so
  // the JWT route is byte-identical). The internal widget route passes it as
  // the 5th arg (threaded from the composed body's parsed.data.locale).
  const effectiveLocale = locale ?? parsed.data.locale;

  // 260831-hgy: per-widget response model pin. Priority chain:
  // body > widget config > chat record. The internal widget route passes the
  // DB-resolved widget row's responseProviderId/responseModel as the 6th arg
  // (server-side, NEVER client-supplied — the composed body schema strips
  // unknown keys and the widget proxy never sends model fields, so in
  // practice the widget config wins whenever set). The JWT route passes no
  // 6th arg → effective* === body values (byte-identical legacy behavior).
  const effectiveProviderId = providerId || widgetModel?.providerId || undefined;
  const effectiveModel = model || widgetModel?.model || undefined;

  // Phase 274 (D-06, D-07): reuse the caller's pre-resolved access context when
  // provided (the JWT route wrapper resolves it for the workspace write gate).
  // The internalWidget delegate path resolves its own service-account
  // self-scope here with NO workspace role and NO workspace write gate — the
  // widget gate remains the API key + DB workspace whitelist.
  const ctx = accessCtx ?? (await resolveAccessContext({
    userId: req.userId!,
    user: req.user,
    organizationId: req.organizationId,
  }));

  // Phase 274 (D-05, D-06): resolve the chat BEFORE the SSE headers are
  // flushed so an absent, soft-deleted, foreign or inaccessible supplied
  // chatId answers a plain 404 chat_not_found and NEVER silently creates a
  // chat or falls through to the widget-session arm (T-274-05).
  // 261020-jaf: the session id is HOISTED above get-or-create — it now
  // participates in chat RESOLUTION (was append-only since Phase 232
  // COST-02). JWT path: header absent → every step below stays inert.
  const widgetSessionIdHeader = req.headers["x-widget-session-id"] as string | undefined;
  type ChatRow = NonNullable<Awaited<ReturnType<typeof prisma.chat.findFirst>>>;
  let chat: ChatRow | null = null;
  try {
    // 1) client-supplied chatId — workspace-scoped full-row lookup (no narrow
    //    select so createdBy/deletedAt/widgetSessionId are available).
    if (chatId) {
      chat = await prisma.chat.findFirst({ where: { id: chatId as string, workspaceId } });
      const sessionMismatch =
        Boolean(widgetSessionIdHeader) &&
        (chat as { widgetSessionId?: string | null } | null)?.widgetSessionId !== widgetSessionIdHeader;
      if (!chat || !(await canAccessChat(ctx, chat, workspaceId)) || sessionMismatch) {
        sendError(
          res,
          404,
          "chat_not_found",
          "Chat not found",
          undefined,
          chatCanonicalErrorExtra(classifyChatError(null, { code: "invalid_request" }), gate),
        );
        return;
      }
    }

    // 2) 261020-jaf (one-thread-per-visitor-session): the widget client does
    //    not always know the chatId at POST time — a rapid second send
    //    outruns the first stream's `chat` event, and a restored session may
    //    arrive without a preserved chat map. Creating on a missing chatId
    //    spawned the "one chat per question / per reload" rows. When the
    //    proxy supplies the visitor's WidgetSession id, CONTINUE that
    //    session's current thread (its latest non-deleted chat — explicit
    //    `deletedAt: null` because `withSoftDelete` is a no-op; workspace-
    //    scoped to the whitelist arm) instead of forking a new one. The
    //    resolved chat still passes canAccessChat: a legacy NULL-createdBy
    //    widget chat fails closed with 404 (D-02 residual gap, D-06).
    if (!chat && widgetSessionIdHeader) {
      chat = await prisma.chat.findFirst({
        where: { widgetSessionId: widgetSessionIdHeader, workspaceId, deletedAt: null },
        orderBy: { updatedAt: "desc" },
      });
      if (chat && !(await canAccessChat(ctx, chat, workspaceId))) {
        sendError(
          res,
          404,
          "chat_not_found",
          "Chat not found",
          undefined,
          chatCanonicalErrorExtra(classifyChatError(null, { code: "invalid_request" }), gate),
        );
        return;
      }
    }
  } catch (err: unknown) {
    const classified = classifyChatError(err);
    logger.error("[agent/stream] Chat lookup error:", {
      requestId: req.requestId,
      boundary: describeBoundaryError(classified.code, err),
      stage: stageOfError(err),
    });
    chatInternalErrorResponse(res, classified, gate);
    return;
  }

  // Set SSE headers
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // Disable nginx buffering
  res.flushHeaders();

  // Handle client disconnect
  let clientDisconnected = false;
  // Phase 281 (D-09): persistence seams assigned inside the try and invoked by
  // the outer catch so an abort/error after partial tokens still persists the
  // masked canonical assistant row and its vault rows.
  let persistAssistantCanonicalFn: (() => Promise<{ id: string } | null>) | null = null;
  let flushContentOnAbortFn: (() => void) | null = null;
  let assistantPersisted = false;
  // Phase 291 (code-review WR-01): hoisted so the vault-failure catch can
  // redact the per-request display text alongside the canonical, and the done
  // payload can reconcile the streamed text when a vault fallback redacted it.
  let finalForUserStream: string | null = null;
  let assistantRedactedAfterVaultFailure = false;
  const abortController = new AbortController();
  // Audit fix (Node ≥ 16): `req` 'close' fires when the REQUEST stream ends —
  // i.e. as soon as the POST body is consumed — not when the client
  // disconnects, so the abort could be missed and an orphaned LLM run kept
  // streaming (cost leak). The RESPONSE's 'close' is the disconnect signal:
  // abort only when the response did not finish normally.
  res.on("close", () => {
    if (!res.writableEnded) {
      clientDisconnected = true;
      abortController.abort();
    }
  });

  // D-03: chatId for Redis pub/sub — set after chat is created/found inside
  // the try block. Declared here so sendSSE (also defined before try) can
  // reference it via closure.
  let streamChatId = "";

  // SSE helper — defined before try block so it's accessible in catch.
  // D-03: publishes to Redis pub/sub AFTER the local res.write (fire-and-
  // forget). The publish is handled by publishSSEEvent which writes locally
  // first, then fire-and-forget publishes to sse:chat:{chatId}.
  const sendSSE = (event: string, data: unknown) => {
    if (clientDisconnected) return;
    try {
      publishSSEEvent(res, streamChatId, event, data);
    } catch {
      // Client already disconnected
    }
  };

  try {
    // Chat already resolved/validated before the SSE headers were flushed
    // (Phase 274). Absent chatId → create (on the JWT path the workspace
    // write gate already passed; on the widget path the whitelist workspace
    // is the gate).
    let chatCreatedInTurn = false;
    if (!chat) {
      chat = await prisma.chat.create({
        data: {
          workspaceId,
          // 20261014-wtc: the widget path passes a chatName OVERRIDE —
          // "[nome-widget-data-messaggio(gg-mm-aaaa-hh:mm)]"; the JWT main-app
          // path keeps the legacy first-50-chars title (byte-identical).
          name: chatName ?? message.substring(0, 50),
          // 260831-hgy: effective* carries the widget pin when set — widget
          // chats now record the model that actually serves them (falls back
          // to the body values on the JWT path, byte-identical).
          ...(effectiveProviderId && { providerId: effectiveProviderId }),
          ...(effectiveModel && { model: effectiveModel }),
          // 260809-uxk T3 (D-08): widget-bound knowledge archive — truthy
          // string only; null/undefined omit the key (JWT route passes no
          // 4th arg → behavior byte-identical).
          ...(archiveId && { archiveId }),
          // CR-03 (185-05, D-04): explicit org stamp (widget stream path —
          // widgetTenantContext populated req.organizationId from the
          // widget row's whitelist chain).
          organizationId: req.organizationId!,
          // Phase 274 (D-03): deterministic owner stamp — the authenticated
          // actor (JWT user or widget service account via apiKeyMiddleware).
          createdBy: req.userId!,
        },
      });
      chatCreatedInTurn = true;
    }

    // TS: the create branch above always yields a row; `activeChat` is the
    // const alias TS keeps non-null inside closures (a bare test stub that
    // returns undefined still surfaces through the outer catch, as before).
    const activeChat = chat as ChatRow;

    // Phase 10 fix: make this run abortable from an explicit stop request.
    registerActiveRun(activeChat.id, req.userId!, abortController);
    res.on("close", () => unregisterActiveRun(activeChat.id, abortController));

    // Phase 232 (COST-02, D-01): attach the widget session — the widget delegate's
    // X-Widget-Session-Id header carries the SESSION ID (the widget's chat route
    // sends session.id). Applied on create AND on continuation (an existing chat
    // first touched by this session: stamped once, idempotent) — NULL header = the
    // JWT path (byte-identical: no lookup runs). The cost-per-widget aggregation
    // (widgetCostService) walks this link: sessions → chats → ledger rows.
    // 261020-jaf: the header variable is hoisted ABOVE get-or-create (the
    // resolution arm uses it) — this block now only consumes it.
    if (widgetSessionIdHeader) {
      const widgetSession = await prisma.widgetSession.findUnique({
        where: { id: widgetSessionIdHeader },
        select: { id: true },
      });
      if (widgetSession && chat.widgetSessionId !== widgetSession.id) {
        await prisma.chat.update({
          where: { id: chat.id },
          data: { widgetSessionId: widgetSession.id },
        });
        chat.widgetSessionId = widgetSession.id;
      }
    }

    // Phase 191 (KNOW-01 D-03): chat-attached archives — org-scoped silent
    // filter (unknown/cross-org/soft-deleted IDs yield zero retrieval and
    // zero persistence, never a 4xx oracle), then mirror the validated
    // subset onto the Chat row (D-05 KNOW-02). req.organizationId is
    // populated by tenant middleware on BOTH the JWT route (authMiddleware
    // chain) and the internal widget route (widgetTenantContext) — the same
    // non-null org stamp the chat.create above uses. Absent field →
    // resolveAttachedArchives short-circuits to [] with NO DB round-trip.
    // 191-03 (WR-01/IN-01 review fix): the mirror runs ONLY when the client
    // explicitly manages attachments (field present) — an absent field
    // (stale tab, retryMessage regenerate/fallback caller, bare API
    // consumer) leaves the mirror UNCHANGED instead of wiping an existing
    // selection to []. The turn's retrieval union still uses what was sent
    // (absent → ungrounded turn, mirror untouched). A present-but-empty []
    // still clears — that is an explicit detach.
    // The widget path cannot reach here with archive IDs or a skillCall:
    // BOTH strips apply — widgetChatRequestSchema strips them at the proxy
    // re-parse, and the internal route's seam deletes them from the raw
    // body it forwards (D-08 two-hop invariant).
    const requestedArchiveIds = parsed.data.attachedArchiveIds ?? [];
    const effectiveArchiveIds = await resolveAttachedArchives(requestedArchiveIds, req.organizationId);
    if (parsed.data.attachedArchiveIds !== undefined) {
      await syncChatAttachment(chat.id, chat.attachedArchiveIds, effectiveArchiveIds);
    }

    // D-03: subscribe to Redis pub/sub channel for this chat so events
    // published by OTHER instances are relayed to this client. This instance
    // is the origin (isOriginating=true) — it publishes events via sendSSE
    // and must NOT relay its own (Pitfall 6 double-write prevention).
    streamChatId = chat.id;
    await setupSSESubscriber(
      res as unknown as { write: (chunk: string) => void; writableEnded: boolean; on: (event: string, cb: () => void) => void },
      chat.id,
      true,
    );

    // Q3-quick: EARLY chatId adoption. The Chat row exists from the first
    // millisecond of the turn, but the client only learned its id from the
    // `done` event — up to ~90s later on tool-heavy turns. A user retry in
    // that window re-sent WITHOUT a chatId → the server created a NEW chat
    // per retry (the "one message opens N chats" bug) while the in-flight
    // turn completed in background as an orphan row in the sidebar. The
    // additive `chat` event ships the id at turn START so the client adopts
    // it immediately and any retry continues the SAME chat. Byte-identical
    // for pre-Q3 clients (the fetchEventSource default case ignores unknown
    // events) and additive on the wire for new ones.
    sendSSE("chat", { chatId: chat.id });

    // 261205-hp8 (D-03/D-06): resolve every attached document BEFORE the user
    // row is written — the resolved ids are persisted on it. Resolution runs
    // even on regeneration (no new user row) because the turn still needs the
    // documents' chunks. Phase 274 (D-05/D-10): actor-aware silent filter
    // (no 4xx oracle).
    const resolvedDocuments = await resolveAttachedDocuments(requestedDocumentIds, workspaceId, ctx);
    const effectiveDocumentIds = resolvedDocuments.map((doc) => doc.id);
    const firstEffectiveDocumentId = effectiveDocumentIds[0];

    // Check DLP setting (used for ragContext logging + final output log below)
    const dlpEnabled = await isDlpEnabled();

    // DLP source tag (quick 260829-ms8, DLP_FEATURES_SPEC §2.1): this shared
    // core serves BOTH the JWT chat route and the internal widget route, so
    // the origin surface is derived from the X-Widget-Id header — the widget
    // proxy ALWAYS sends it (widget/src/routes/chat.ts) and the JWT route
    // never carries it (IDOR design: the JWT route resolves workspaceId from
    // the path, not a widget header). Tags dlp.rag_context_match and the
    // end-of-run dlp.output_match metadata + inlet FilterContext so the
    // audit row's `source` key distinguishes chat from widget events.
    const dlpSource: "chat" | "widget" = isWidgetSource ? "widget" : "chat";

    // 260829-n95: role NAMES (from req.user — the widget route's
    // apiKeyMiddleware injects the widget SERVICE ACCOUNT user, so bypass
    // evaluates service-account roles too).
    const userRoleNames = req.user?.roles?.map((ur: { role: { name: string } }) => ur.role.name) ?? [];
    // 260829-n95 (DLP_FEATURES_SPEC §2.2): role-bypass evaluation for the
    // INLINE streaming DLP block below. The inlet already logged dlp.bypassed
    // for this run when the bypass fired (single event per request); here we
    // only READ the decision to gate every inline scan site.
    const dlpScanEnabled = dlpEnabled && (await getDlpBypassRoles(userRoleNames)).length === 0;
    // Phase 281 (DLP-02, D-01/D-05): vault eligibility for THIS turn — DLP
    // scanning on, non-widget JWT turn, explicit chat owner, local non-:cloud
    // destination resolved through the turn chain.
    // WR-12: effective selection for this turn (request/widget override wins
    // over chat defaults); reused for vault eligibility, metadata and recompose.
    const effectiveSelection = {
      providerId: effectiveProviderId || chat.providerId || null,
      model: effectiveModel || chat.model,
    };
    const vaultEligible = dlpScanEnabled
      && !isWidgetSource
      && isChatSecretOwner(chat, req.userId!)
      && await isChatDestinationLocal(chat, req.userId!, effectiveSelection);

    // Phase 100-01: FilterChain inlet — pre-LLM filter plugins (DLP redaction
    // at priority -1). Replaces the direct scanContent inlet call; chat
    // continues on plugin crash (D-05). The streaming outlet progressive
    // flush stays inline below per Pitfall 4.
    // 260829-n95: role NAMES threaded into the FilterContext; dlpPlugin.inlet
    // both skips its scan AND fires the dlp.bypassed audit (fire-and-forget,
    // spec §2.2 + §4.6) when DLP_BYPASS_ROLES intersects.
    // Phase 281 (D-01/D-05): the RAW message enters the vault-aware masker;
    // `processedMessage` is the only text persisted or handed to the model.
    const inletCtx = await withDlpStage("dlp.inlet", () =>
      runInlet({
        message,
        chatId: activeChat.id,
        requestId: req.requestId,
        workspaceId,
        userId: req.userId!,
        role: "user",
        metadata: {},
        streaming: true,
        // 260829-ms8: DLP audit source tag — inlet (dlp.input_match) reads it.
        source: dlpSource,
        // 260829-n95: role names for the DLP bypass check (spec §2.2).
        userRoles: userRoleNames,
        chatSecretVault: { allowVault: vaultEligible, reservedText: message },
      }),
    );
    let processedMessage = inletCtx.message;
    let userSecretEntries: ChatSecretEntry[] = Array.isArray(inletCtx.metadata["chatSecretEntries"])
      ? (inletCtx.metadata["chatSecretEntries"] as ChatSecretEntry[])
      : [];

    // Save user message (skip for regeneration flows where the message already exists)
    // Phase 281 (D-05): persist the MASKED canonical form produced by the
    // vault-aware inlet (placeholder or [REDACTED]), never the raw message.
    let persistedUserMessage: { id: string; content: string } | null = null;
    if (!isRegeneration) {
      const buildUserMessageData = (
        content: string,
        includeSecretDestination: boolean,
      ): Prisma.ChatMessageUncheckedCreateInput => {
        const metadata: Record<string, unknown> = {
          ...(effectiveDocumentIds.length > 0
            ? { attachedDocumentIds: effectiveDocumentIds }
            : {}),
          ...(includeSecretDestination
            ? { [CHAT_SECRET_DESTINATION_METADATA_KEY]: effectiveSelection }
            : {}),
        };
        return {
          chatId: activeChat.id,
          role: "user",
          content,
          // Legacy read-through: the column keeps the first effective id.
          ...(firstEffectiveDocumentId ? { attachedDocumentId: firstEffectiveDocumentId } : {}),
          // D-05: the array is the canonical per-message record; WR-12 records
          // the effective turn selection with the vault rows.
          ...(Object.keys(metadata).length > 0
            ? { metadata: JSON.stringify(metadata) }
            : {}),
          // CR-03 (185-05, D-04): explicit org stamp (widget stream path).
          organizationId: req.organizationId!,
        };
      };
      const userSecretScope = {
        organizationId: chat.organizationId || req.organizationId!,
        workspaceId,
        chatId: chat.id,
      };
      // Phase 281 (D-03/D-09, WR-05): user row + vault rows commit atomically.
      // Phase 291 (DLP-01, D-05): a vault failure degrades to a redacted
      // canonical with zero vault rows and lets the turn continue.
      let userMessage: { id: string };
      if (userSecretEntries.length > 0) {
        const entriesToVault = userSecretEntries;
        try {
          userMessage = await prisma.$transaction(async (tx) => {
            const created = await tx.chatMessage.create({
              data: buildUserMessageData(processedMessage, true),
            });
            await writeChatSecretsInTx(tx, created.id, userSecretScope, entriesToVault);
            return created;
          });
        } catch (err: unknown) {
          logger.warn("[agent/stream] DLP vault write failed — degrading to [REDACTED]", {
            requestId: req.requestId,
            boundary: describeBoundaryError("dlp.vault", err),
            stage: "dlp.vault",
          });
          processedMessage = redactChatSecretPlaceholders(
            processedMessage,
            entriesToVault.map((entry) => entry.placeholder),
          );
          userSecretEntries = [];
          userMessage = await prisma.chatMessage.create({
            data: buildUserMessageData(processedMessage, false),
          });
        }
      } else {
        userMessage = await prisma.chatMessage.create({
          data: buildUserMessageData(processedMessage, false),
        });
      }
      // Phase 276 (SEARCH-01, D-02): index the stored canonical content.
      await indexChatMessageVector(userMessage.id);
      persistedUserMessage = { id: userMessage.id, content: processedMessage };
    }

    // Phase 281 (D-05): a chat named from the raw first message is re-titled
    // to the masked prefix so the title never carries a plaintext secret.
    if (
      chatCreatedInTurn &&
      !chatName &&
      activeChat.name === message.substring(0, 50) &&
      processedMessage.substring(0, 50) !== activeChat.name
    ) {
      const maskedName = processedMessage.substring(0, 50);
      await prisma.chat.update({ where: { id: activeChat.id }, data: { name: maskedName } });
      activeChat.name = maskedName;
    }

    // Load chat history AFTER the user row exists so history carries only
    // masked content (Phase 281 D-05).
    // Code review WR-02: "asc + take 20" returned the OLDEST 20 messages and
    // dropped the recent ones. Read the latest window, then restore order.
    const messages = (
      await prisma.chatMessage.findMany({
        // Retention-reaped rows (soft-deleted by the reaper) must neither be
        // shown nor sent to the provider as conversation context.
        where: { chatId: chat.id, deletedAt: null },
        orderBy: { createdAt: "desc" } as const,
        take: 20,
      })
    ).reverse();

    const history = messages.map((m: { role: string; content: string }) => ({
      role: m.role as "user" | "assistant" | "system",
      content: m.content,
    }));

    // Phase 190 (SKIL-04, D-13): skillCall resolution — after the chat row is
    // resolved and AFTER the runInlet call computed dlpScanEnabled (the SAME
    // gate the message inlet uses; bypass-role semantics inherited). Absent
    // skillCall → the whole block is skipped and the handler is
    // byte-identical (Pitfall 6: the widget path strips the field upstream —
    // widgetChatRequestSchema — so a widget-headered request never reaches
    // this arm).
    let skillCallForAgent: SkillCallForAgent | undefined;
    if (parsed.data.skillCall) {
      const resolved = await resolveSkillCallForAgent(
        parsed.data.skillCall,
        workspaceId,
        req.userId!,
        dlpScanEnabled,
      );
      if (resolved.error) {
        // D-09 explicit-invocation arm: SSE error event carrying the slug,
        // stream closed gracefully the same way existing error terminations
        // do — never a 500, never silent.
        sendSSE(
          "error",
          withChatErrorDetail(
            { error: resolved.error },
            classifyChatError(resolved.error, { code: "skill_not_found" }),
            gate,
          ),
        );
        if (!clientDisconnected) {
          try {
            res.end();
          } catch {
            // EPIPE/write-after-end — client already gone
          }
        }
        return;
      }
      skillCallForAgent = resolved.skillCall;
    }

    // 261205-hp8 (D-06): ground the turn in EVERY resolved document. Same
    // truthful per-file notice as the non-streaming arm for unready documents.
    const effectiveRagContext = buildAttachedDocumentsContext(ragContext, resolvedDocuments);

    // DLP: scan ragContext document chunks for PII (logging only, no redaction per revised D-13)
    // 260829-n95: gated on dlpScanEnabled (DLP_ENABLED AND no role bypass).
    // 260829-ony: DB-backed patterns via scanContentAsync (built-in fallback
    // on DB failure — spec §2.4).
    if (dlpScanEnabled && effectiveRagContext && typeof effectiveRagContext === "string" && effectiveRagContext.trim()) {
      try {
        const ragScan = await withDlpStage("dlp.scanner", () =>
          scanContentAsync(effectiveRagContext),
        );
        if (ragScan.hasMatch) {
          const matchTypes = [...new Set(ragScan.matches.map(m => m.type))];
          await logEvent("dlp", chat.id, "dlp.rag_context_match", req.userId!, { matchTypes, source: dlpSource });
        }
      } catch (err: unknown) {
        // Phase 291 (DLP-01, D-05): a RAG scan failure is a logged no-op —
        // ragContext is not redacted per Phase 190 WR-02 D-13.
        logger.warn("[agent/stream] DLP RAG scan failed — continuing", {
          requestId: req.requestId,
          boundary: describeBoundaryError("dlp.scanner", err),
          stage: "dlp.scanner",
        });
      }
    }

    // Phase 281 (DLP-02, D-09): pattern-aware streaming scanner. Resolve the
    // active pattern list ONCE per turn and share it between the content and
    // thinking scanners so holdback/masking never diverge; the content
    // scanner allocates vault placeholders only for eligible local turns while
    // thinking always uses allowVault=false ([REDACTED], never revealable).
    // Phase 291 (DLP-01, D-05): both scanners ride createSafeStreamingScanner
    // so a scanner failure degrades to [REDACTED] instead of failing the turn.
    let contentScanner: StreamingSecretScanner | null = null;
    let thinkingScanner: StreamingSecretScanner | null = null;
    if (dlpScanEnabled) {
      const onScannerError = (phase: "create" | "push" | "flush", err: unknown): void => {
        logger.warn("[agent/stream] DLP scanner degraded — emitting [REDACTED]", {
          requestId: req.requestId,
          boundary: describeBoundaryError("dlp.scanner", err),
          stage: "dlp.scanner",
        });
      };
      try {
        const activePatterns = await resolveActiveScanPatterns();
        contentScanner = createSafeStreamingScanner(
          {
            patterns: activePatterns,
            allowVault: vaultEligible,
            reservedText: message + "\n" + processedMessage,
          },
          onScannerError,
        );
        thinkingScanner = createSafeStreamingScanner(
          {
            patterns: activePatterns,
            allowVault: false,
            reservedText: "",
          },
          onScannerError,
        );
      } catch (err: unknown) {
        // Scanner setup failed: the onToken/onThinking no-scanner arms emit
        // [REDACTED] (never raw) while DLP is on, and the turn keeps going.
        contentScanner = null;
        thinkingScanner = null;
        onScannerError("create", err);
      }
    }
    let dlpHadMatch = false;
    // quick 260829-m6p: accumulate the matches found in EVERY progressive
    // flush (content + thinking) plus the final tail scan, so the end-of-run
    // dlp.output_match event carries the full match list of the run. The
    // previous behavior derived matchTypes from finalScan (the LAST chunk
    // scan) only — when the last chunk was clean but earlier chunks matched,
    // the event stored matchTypes: [] and the DLP audit panel showed
    // "no details" despite the row having a match-type badge.
    // SEC-05 (252-01, D-04): the accumulator counts per type through the same
    // `countByType` the plugin uses. Only the match TYPE is ever read here —
    // the scan's matched text never enters the accumulator, so no plaintext
    // can reach the event log.
    const dlpOutputCounts = new Map<string, number>();
    const recordDlpMatches = (matches: ReadonlyArray<{ type: string }>): void => {
      for (const { type, count } of countByType(matches)) {
        dlpOutputCounts.set(type, (dlpOutputCounts.get(type) ?? 0) + count);
      }
    };
    // Full redacted assistant content for downstream (wikilinks, mcpSources, chatMessage.create)
    let fullResponse = "";
    let assistantSecretEntries: ChatSecretEntry[] = [];
    let assistantMessage: { id: string } | null = null;
    let agentResultForPersistence: Awaited<ReturnType<typeof runAgentStreaming>> | null = null;
    let finalDlpMatchesForPersistence: DlpMatchCount[] = [];
    let privacyRunSummaryForPersistence: ReturnType<typeof getAndClearPrivacyRunSummary> | null = null;
    let mcpSources: string[] = [];
    let scannersFlushed = false;

    // Phase 281 (D-09): flush the content scanner once (normal completion or
    // abort/error persistence), collecting the vault entries allocated across
    // the whole message and returning the masked held-back tail.
    const flushContentScanner = (): string => {
      if (scannersFlushed || !contentScanner) return "";
      scannersFlushed = true;
      const flush = runDlpStage("dlp.scanner", () => contentScanner.flush());
      if (flush.matches.length > 0) dlpHadMatch = true;
      recordDlpMatches(flush.matches);
      assistantSecretEntries = contentScanner.entries();
      return flush.text;
    };
    flushContentOnAbortFn = () => {
      const tail = flushContentScanner();
      fullResponse += tail;
    };

    // Phase 281 (D-03/D-09): persist the masked canonical assistant row and
    // its encrypted vault rows after the message id exists. Shared by the
    // normal path and the outer catch (abort/error after partial tokens).
    const persistAssistantCanonical = async (): Promise<{ id: string } | null> => {
      if (assistantPersisted || fullResponse.length === 0) return assistantMessage;
      const buildAssistantMetadata = (includeSecretDestination: boolean): string =>
        JSON.stringify({
          sources: agentResultForPersistence?.sources ?? [],
          toolCalls: agentResultForPersistence?.toolCalls ?? [],
          iterations: agentResultForPersistence?.iterations ?? 0,
          mcpSources,
          tokenUsage: agentResultForPersistence?.tokenUsage ?? null,
          cost: agentResultForPersistence?.cost ?? null,
          modelUsed: agentResultForPersistence?.resolvedModel ?? null,
          modelProvider: agentResultForPersistence?.providerType ?? null,
          dlpMatches: finalDlpMatchesForPersistence.length > 0 ? finalDlpMatchesForPersistence : undefined,
          privacy: privacyRunSummaryForPersistence,
          ...(includeSecretDestination
            ? { [CHAT_SECRET_DESTINATION_METADATA_KEY]: effectiveSelection }
            : {}),
        });
      const assistantData: Prisma.ChatMessageUncheckedCreateInput = {
        chatId: activeChat.id,
        role: "assistant",
        content: fullResponse,
        metadata: buildAssistantMetadata(
          vaultEligible && assistantSecretEntries.length > 0,
        ),
        // CR-03 (185-05, D-04): explicit org stamp.
        organizationId: req.organizationId!,
      };
      const vaultEntries = vaultEligible ? assistantSecretEntries : [];
      let created: { id: string };
      try {
        if (vaultEntries.length > 0) {
          try {
            // Phase 281 (D-03/D-09, WR-05): the assistant row and its vault
            // rows commit atomically.
            created = await prisma.$transaction(async (tx) => {
              const row = await tx.chatMessage.create({ data: assistantData });
              await writeChatSecretsInTx(
                tx,
                row.id,
                {
                  organizationId: activeChat.organizationId || req.organizationId!,
                  workspaceId,
                  chatId: activeChat.id,
                },
                vaultEntries,
              );
              return row;
            });
          } catch (err: unknown) {
            // Phase 291 (DLP-01, D-05): a vault failure degrades to a redacted
            // canonical with zero vault rows (never an unrevealable [SECRET_N])
            // and the turn still completes.
            logger.warn("[agent/stream] DLP vault write failed — degrading to [REDACTED]", {
              requestId: req.requestId,
              boundary: describeBoundaryError("dlp.vault", err),
              stage: "dlp.vault",
            });
            const placeholders = vaultEntries.map((entry) => entry.placeholder);
            fullResponse = redactChatSecretPlaceholders(fullResponse, placeholders);
            // WR-01: the display/recomposed text must be redacted too — the
            // done payload prefers it over the streamed tokens.
            finalForUserStream =
              finalForUserStream === null
                ? fullResponse
                : redactChatSecretPlaceholders(finalForUserStream, placeholders);
            assistantRedactedAfterVaultFailure = true;
            assistantSecretEntries = [];
            created = await prisma.chatMessage.create({
              data: {
                ...assistantData,
                content: fullResponse,
                metadata: buildAssistantMetadata(false),
              },
            });
          }
        } else {
          created = await prisma.chatMessage.create({ data: assistantData });
        }
        // Only mark persisted AFTER the row (+ vault write) committed.
        assistantMessage = created;
        assistantPersisted = true;
      } catch (err: unknown) {
        logger.warn("[agent/stream] Failed to save assistant message", {
          requestId: req.requestId,
          boundary: describeBoundaryError("persist_assistant", err),
          stage: vaultEntries.length > 0 ? "dlp.vault" : "agent",
        });
        return assistantMessage;
      }
      // Phase 276 (SEARCH-01, D-02): index the stored canonical content. A
      // post-commit indexing failure must not be misreported as a failed save.
      try {
        await indexChatMessageVector(created.id);
      } catch (err: unknown) {
        logger.warn("[agent/stream] Failed to index assistant message", {
          requestId: req.requestId,
          boundary: describeBoundaryError("index_assistant", err),
        });
      }
      return assistantMessage;
    };
    persistAssistantCanonicalFn = persistAssistantCanonical;

    // Forward wiki_edit events from skills to the SSE stream
    const onEvent = (event: string, data: unknown) => {
      if (event === "wiki_edit") {
        sendSSE("wiki_edit", data);
      }
    };

    // Forward the structured plan from the planning phase (plan mode only).
    // Emitted before any `token`/`status` so the frontend can render the
    // PlanBanner above the in-flight response.
    const onPlan = (plan: AgentPlan) => {
      sendSSE("plan", plan);
    };

    // D-03 (Phase 94): onThinking callback — mirror of onToken DLP progressive
    // flush. The callback ALWAYS fires when the provider yields reasoning
    // (Ollama `message.thinking`); the opt-in gate is load-bearing here:
    // `event: thinking` is emitted ONLY when `include_thinking === true`.
    // When false/absent, reasoning is parsed and silently discarded (Pitfall 4
    // HIGHEST RISK — widget cached clients must never receive thinking).
    // DLP pattern-aware holdback applies to thinking too (T-94-01): PII in
    // reasoning is redacted before SSE emission and thinking never allocates
    // a vault placeholder (allowVault=false -> [REDACTED]).
    // 260829-n95: role bypass — thinking gate gated on dlpScanEnabled too
    // (PII in reasoning passes through unredacted for bypassed roles).
    const onThinking = (thinking: string) => {
      if (!dlpScanEnabled || !thinkingScanner) {
        if (!dlpScanEnabled) {
          if (include_thinking === true && !clientDisconnected) {
            sendSSE("thinking", { content: thinking });
          }
          return;
        }
        // DLP on but no live thinking scanner (setup failure): never emit raw.
        if (include_thinking === true && !clientDisconnected) {
          sendSSE("thinking", { content: "[REDACTED]" });
        }
        return;
      }
      const step = runDlpStage("dlp.scanner", () => thinkingScanner.push(thinking));
      if (step.matches.length > 0) dlpHadMatch = true;
      recordDlpMatches(step.matches);
      if (step.safePrefix && include_thinking === true && !clientDisconnected) {
        sendSSE("thinking", { content: step.safePrefix });
      }
    };

    // Run the streaming agent
    // Phase 207 (CLOUD-03 D-03 site 2 / D-05): quota principal — JWT chat =
    // the acting user; the widget proxy authenticates as widget-service@system
    // (NEVER a quota principal, P2) — resolve the widget org's admin owner so
    // anonymous-surface consumption draws the ORG OWNER's quota. The
    // orchestrator's pre-turn gate checks this principal and the usage ledger
    // attributes to it (one principal, both sides). Unresolvable → fail-loud
    // Error (500 — fail-closed beats mis-attribution).
    const quotaPrincipal = isWidgetSource
      ? await resolveWidgetQuotaPrincipal(workspaceId, widgetCostAttributionUserId ?? undefined)
      : undefined;

    // CR-01 (D-04): resolve the caller's visibility scope once and reuse it for
    // wiki skill execution and post-run wikilink resolution. The widget proxy
    // runs as the zero-role widget-service account while its bound archive is
    // owner/admin-configured — resolve the owner principal's scope so widget
    // archive Q&A keeps working while the lattice stays enforced.
    const archiveVisibility = isWidgetSource
      ? await loadVisibilityScope(quotaPrincipal!)
      : await getVisibilityScope(req.userId!, req.user);

    const result = await runAgentStreaming(
      {
        workspaceId,
        userId: req.userId!,
        ...(req.organizationId ? { organizationId: req.organizationId } : {}),
        ...(quotaPrincipal ? { quotaPrincipal } : {}),
        message: processedMessage,
        chatId: chat.id,
        history,
        ragContext: effectiveRagContext,  // Pre-computed RAG context from widget chat + attached document (NOT redacted per D-13)
        visibleUserIds: archiveVisibility.visibleUserIds,
        disableRagSearch,  // WID-02 D-04: forwarded to orchestrator to filter rag_search fallback
        // 131-07 (G-131-19): the visitor locale reaches the orchestrator so
        // the no-results sentence follows the chat language (additive — the
        // JWT route never sends it).
        ...(effectiveLocale ? { locale: effectiveLocale } : {}),
        // 260831-hgy: priority chain for the serving model —
        // effective* (body > widget pin) BEFORE chat.providerId/chat.model.
        // The widget pin MUST sit BEFORE chat.model because Chat.model has a
        // schema default ("qwen2.5:3b") which would otherwise mask the widget
        // selection on chat continuation (chat.model is always truthy once
        // the chat row exists). The orchestrator honors params.model by
        // skipping the workspace agentConfig.model override
        // (orchestrator.ts resolveProviderConfig) → widget config > workspace
        // default > global default.
        providerId: effectiveProviderId || chat.providerId || undefined,
        model: effectiveModel || chat.model || undefined,
        // 260917-mz6: the widget grounding prompt — DB-resolved from the
        // Widget row by the internal widget route (default constant when
        // the column is null), NEVER client-supplied. The JWT route passes
        // no 6th arg → the key is omitted (byte-identical guard).
        ...(widgetModel?.systemPrompt ? { widgetSystemPrompt: widgetModel.systemPrompt } : {}),
        // quick 261116-q9e follow-up: an admin-authored widget prompt keeps
        // its own grounding policy — the workspace allowGeneralKnowledge flag
        // only relaxes the platform GROUNDING_FLOOR. Omitted for the JWT
        // route and for floor-only widgets (byte-identical).
        ...(widgetModel?.systemPromptIsCustom === true ? { widgetPromptIsCustom: true } : {}),
        archiveId: chat.archiveId ?? undefined,  // D-08: deterministic chat-scoped archiveId
        // Phase 190 (SKIL-04): the spotlighted payload rides the
        // additive-optional field, next to the effectiveLocale conditional
        // spread (Pattern 4 ordering — resolve → mask → compile → spread).
        ...(skillCallForAgent ? { skillCall: skillCallForAgent } : {}),
        // Phase 190 (WR-02, D-13): the SAME dlpScanEnabled gates the
        // LLM-invoked custom-skill executor (mask-before-compile on both
        // invocation styles).
        dlpMaskingEnabled: dlpScanEnabled,
        // Phase 191 (KNOW-01 D-04): chat-attached archives ride the
        // additive-optional field into rag_search's retrieval union.
        // Conditional spread mirrors the skillCall pattern — only when the
        // org-validated subset is non-empty (absent = byte-identical).
        ...(effectiveArchiveIds.length > 0 && { attachedArchiveIds: effectiveArchiveIds }),
        // 260919 model-missing UX: streaming twin — strict model resolution
        // on the user-facing SSE path (typed [MODEL_NOT_AVAILABLE] error
        // instead of a silent substitute model).
        strictModelResolution: true,
      },
      // onToken — Phase 281 (D-09) pattern-aware holdback: push into the
      // shared streaming scanner, emit only its masked safePrefix and append
      // the same masked text to the canonical response.
      // 260829-n95: dlpScanEnabled=false (role bypass) → skip the scan
      // entirely, emit the raw token (every-other-path gated below).
      (token: string) => {
        if (!dlpScanEnabled || !contentScanner) {
          // DLP on but no live content scanner (setup failure): never emit raw.
          if (dlpScanEnabled) {
            fullResponse += "[REDACTED]";
            if (!clientDisconnected) sendSSE("token", "[REDACTED]");
            return;
          }
          fullResponse += token;
          if (!clientDisconnected) sendSSE("token", token);
          return;
        }
        const step = runDlpStage("dlp.scanner", () => contentScanner.push(token));
        if (step.matches.length > 0) dlpHadMatch = true;
        recordDlpMatches(step.matches);
        if (step.safePrefix && !clientDisconnected) {
          sendSSE("token", step.safePrefix);
        }
        fullResponse += step.safePrefix;
      },
      // onStatus — notify client of tool execution status
      (statusMessage: string) => {
        sendSSE("status", { message: statusMessage });
      },
      abortController.signal,
      onEvent,
      onPlan,
      onThinking,
    );
    agentResultForPersistence = result;

    // Phase 281 (D-09): flush the pattern-aware thinking scanner — thinking
    // never allocates a vault placeholder (allowVault=false -> [REDACTED]) and
    // is emitted ONLY when `include_thinking === true` (opt-in gate, Pitfall 4).
    if (dlpScanEnabled && thinkingScanner) {
      const thinkingFlush = runDlpStage("dlp.scanner", () => thinkingScanner.flush());
      if (thinkingFlush.matches.length > 0) dlpHadMatch = true;
      recordDlpMatches(thinkingFlush.matches);
      if (thinkingFlush.text && include_thinking === true && !clientDisconnected) {
        sendSSE("thinking", { content: thinkingFlush.text });
      }
    }

    // Phase 281 (D-09): flush the content scanner — append its masked text to
    // the canonical response and emit it as the final token. The scanner's
    // entries become the assistant vault payload persisted below.
    const finalResponse = flushContentScanner();
    fullResponse += finalResponse;
    if (finalResponse && !clientDisconnected) {
      sendSSE("token", finalResponse);
    }

    // Phase 192 (D-08/D-09): stream-end DLP re-composition — exactly once,
    // AFTER the final tail flush (fullResponse is now the complete redacted
    // text) and BEFORE persistence (Pitfall 4 fixed order: tail flush →
    // recompose → persist masked canonical → done). Chat-source only — the
    // widget arm is a hard never inside recomposeForUserWithReport (no entity-map
    // load for widget requests, T-192-12). Lazy gates: the toggle read +
    // permission resolution run ONLY when citations/attached docs exist on
    // a chat-source request (zero cost on every other chat).
    const dlpRecomposeEnabled = dlpScanEnabled && !isWidgetSource
      && ((result.sources?.length ?? 0) > 0 || effectiveDocumentIds.length > 0);
    finalForUserStream = fullResponse;
    if (dlpRecomposeEnabled) {
      const recomposed = await withDlpStage("dlp.recompose", () =>
        recomposeForUserWithReport(fullResponse, {
          citedDocumentIds: extractCitedDocumentIds(result.sources),
          attachedDocumentIds: effectiveDocumentIds,
          userId: req.userId!,
          workspaceId,
          chatId: activeChat.id,
          user: req.user,
          isWidgetSource,
          requestId: req.requestId,
          // WR-02: same effective turn selection as the vault-eligibility gate.
          providerId: effectiveProviderId || activeChat.providerId,
          model: effectiveModel || activeChat.model,
        }),
      );
      finalForUserStream = recomposed.text;
      // Phase 248 (UNMASK-03): one event per successful unmask — after
      // re-composition, before the masked canonical is persisted below. The
      // seam never blocks the reply (fail-open, D-04).
      if (recomposed.report !== null) {
        await recordUnmaskEvent({
          // UNMASK-06: attribute the event to the tenant that OWNS the chat,
          // not the actor's membership org — a platform admin can act
          // cross-org, and the owning org must see its own trail.
          organizationId: chat.organizationId || req.organizationId!,
          workspaceId,
          actorUserId: req.userId!,
          chatId: chat.id,
          surface: "chat",
          ...recomposed.report,
        });
      }
    }

    // Phase 115: retrieve accumulated DLP matches for SSE done event and metadata persistence
    const finalDlpMatches = getAndClearDlpMatches(chat.id);
    finalDlpMatchesForPersistence = finalDlpMatches;
    // Phase 221 (D-06): the run's privacy ledger aggregate — consumed exactly
    // once (single-consumption contract); rides the done payload + assistant
    // metadata (Phase 222 contract pre-annotation, doneReason convention).
    // Widget runs included — the VISITOR arm receives BOOLEAN ONLY payload
    // (prohibition P5; the badge rendering is Phase 222).
    const privacyRunSummary = getAndClearPrivacyRunSummary(chat.id);
    privacyRunSummaryForPersistence = privacyRunSummary;

    // DLP log event — fire once if any scan across the run had a match.
    // quick 260829-m6p: matchTypes + matchCounts derive from the accumulated
    // flush counts of the WHOLE run (content + thinking + tail), not from
    // finalScan alone. SEC-05 (252-01, D-04): the metadata carries aggregated
    // {type, count} only — the matched text is neither persisted nor logged.
    // 260829-n95: dlpScanEnabled (not dlpEnabled) — a bypassed run never
    // scans, so dlpHadMatch stays false anyway; the gate documents intent.
    if (dlpScanEnabled && dlpHadMatch) {
      const matchCounts: DlpMatchCount[] = [...dlpOutputCounts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([type, count]) => ({ type, count }));
      await logEvent("dlp", chat.id, "dlp.output_match", req.userId!, {
        matchTypes: matchCounts.map(m => m.type),
        matchCounts: matchCounts.length > 0 ? matchCounts : undefined,
        // 260829-ms8: origin surface — "widget" when the shared core was
        // entered via internalWidget.ts (X-Widget-Id header), "chat" for JWT.
        source: dlpSource,
      });
    }

    // Extract and resolve [[wikilink]] references from the FULL response (NOT
    // finalResponse, which is only the DLP tail-holdback ~64 char — extracting
    // from there would miss wikilinks in the body of the answer).
    const wikilinkSlugs = extractWikilinkSlugs(fullResponse);
    // Phase 215 gap closure (CR-01): lattice-scoped link-map resolution
    // (SC-1 — the body-less service arm narrows to the caller's visibleSet).
    const resolvedWikilinks = await resolveWikilinks(wikilinkSlugs, undefined, archiveVisibility.visibleUserIds);

    // Extract MCP sources from tool calls (per D-16, D-17, D-18).
    // D-13: resolve UUID-prefixed tool names back to human-readable connection.name
    // via the resolveMcpSourceName helper (Pitfall 2: lastIndexOf split broke under UUID).
    const mcpToolCalls = (result.toolCalls || []).filter(tc => tc.tool.startsWith("mcp_"));
    const resolvedNames = await Promise.all(
      mcpToolCalls.map(tc => resolveMcpSourceName(tc.tool))
    );
    mcpSources = [...new Set(resolvedNames.filter((n): n is string => n !== null))];

    // Save assistant response to DB (masked canonical content + vault rows via
    // the shared helper). D-08: persistence MUST NOT depend on client
    // connection. D-04 (plan 62-05): on unknown_tool_breaker trip, SKIP the
    // assistant save (no hallucinated tool-call content persisted to chat
    // history) and emit an SSE event:error to the user.
    if (result.abortReason !== "unknown_tool_breaker") {
      assistantMessage = await persistAssistantCanonical();
    } else {
      // D-04 breaker trip: surface the failure to the user as an SSE error event.
      // No assistant chatMessage.create — hallucinated tool-call content is not persisted.
      if (!clientDisconnected) {
        sendSSE(
          "error",
          withChatErrorDetail(
            { error: "Il modello ha tentato tool inesistenti ripetutamente" },
            classifyChatError(undefined, { code: "tool_loop" }),
            gate,
          ),
        );
      }
    }

    // D-02 (Phase 98): fire-and-forget auto title generation — post-commit
    // (assistantMessage already saved above), non-blocking (does NOT await),
    // before sendSSE("done"). Pattern identical to recordWidgetEvent/sendPushNotification.
    // Gates inside the service: auto_title_enabled + license + titleSource + count === 1.
    if (assistantMessage) {
      // Phase 157 (CSW-12 D-10): when auto_batch_title_tags=true AND both
      // auto_title_enabled + auto_tags_enabled are on, issue ONE batched LLM
      // call (title + tags + follow-ups) instead of the two-call default path.
      // The gate reads are cheap (cached SystemConfig lookups) and run after
      // the assistant message is saved, so they don't block the SSE response.
      const batchEnabled = (await getSetting("auto_batch_title_tags")).value === "true";
      const titleOn = (await getSetting("auto_title_enabled")).value === "true";
      const tagsOn = (await getSetting("auto_tags_enabled")).value === "true";
      // Post-processing defaults to the provider/model that served THIS turn
      // (same key principal as the turn: widget runs never use personal keys),
      // so a local chat never gets an online title/tags call from the global
      // default model. An explicit auto_title_model setting still overrides.
      const postProcessingTarget = {
        providerId: result.resolvedProviderId,
        model: result.resolvedModel,
        principalUserId: isWidgetSource ? undefined : req.userId!,
      };
      if (batchEnabled && titleOn && tagsOn) {
        // Phase 281 (D-05): post-processing consumes the masked message only.
        void generateBatchedTitleTagsAndFollowUps(activeChat.id, assistantMessage.id, processedMessage, fullResponse, postProcessingTarget).catch(
          (err: unknown) =>
            logger.warn("[post-proc] Batched generation failed", {
              chatId: activeChat.id,
              error: err instanceof Error ? err.message : String(err),
            }),
        );
      } else {
        void generateAutoTitle(activeChat.id, processedMessage, fullResponse, postProcessingTarget).catch((err: unknown) =>
          logger.warn("[post-proc] Auto title generation failed", {
            chatId: activeChat.id,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        // D-06: Tag + follow-up gen — fire-and-forget, parallel with title gen.
        void generateTagsAndFollowUps(activeChat.id, assistantMessage.id, processedMessage, fullResponse, postProcessingTarget).catch(
          (err: unknown) =>
            logger.warn("[post-proc] Tag/follow-up generation failed", {
              chatId: activeChat.id,
              error: err instanceof Error ? err.message : String(err),
            }),
        );
      }
    }

    // Log event
    await logEvent("chat", chat.id, "message", req.userId!, { iterations: result.iterations, streaming: true });

    // Check token usage threshold
    if (result.tokenUsage && result.tokenUsage.totalTokens > TOKEN_THRESHOLD) {
      sendPushNotification(
        "Token Usage Alert",
        `Workspace ${workspaceId.substring(0, 8)}... used ${result.tokenUsage.totalTokens.toLocaleString()} tokens`
      ).catch(() => {});
    }

    // Send citations
    sendSSE("citations", { sources: result.sources || [] });

    // Send done event with metadata (includes mcpSources per D-17).
    // D-08: sendSSE helper already guards against clientDisconnected (line 274)
    // so the done event is suppressed silently when the client has disconnected.
    sendSSE("done", {
      chatId: chat.id,
      messageId: assistantMessage?.id ?? null,
      // Phase 281 (D-09/D-10): additive masked user-message reconciliation
      // contract for the optimistic raw client bubble. Absent on regeneration;
      // carries only the persisted masked canonical row — never plaintext or
      // revealable values.
      userMessage: persistedUserMessage ?? undefined,
      iterations: result.iterations,
      tokenUsage: result.tokenUsage,
      // Phase 203 (MCC-02, D4): additive cost snapshot.
      cost: result.cost ?? null,
      model: result.resolvedModel,
      providerType: result.providerType,
      mcpSources,
      resolvedWikilinks,
      // Phase 115: dlp_matches — only present when DLP is enabled and matches found
      // 260829-n95: dlpScanEnabled — bypassed runs carry no matches.
      dlp_matches: dlpScanEnabled && finalDlpMatches.length > 0 ? finalDlpMatches : undefined,
      // Phase 221 (D-06): the run's privacy aggregate — additive-optional,
      // omitted (undefined) when the run produced no ledger rows (doneReason
      // convention; old clients ignore unknown fields).
      privacy: privacyRunSummary,
      // D-04 (Phase 94): additive optional — per-provider normalized
      // termination reason. Omitted (undefined) when not mappable; old
      // clients ignore the field (JS graceful on unknown object fields).
      doneReason: result.doneReason,
      // Phase 192 (D-09): additive optional — terminal re-composed text for
      // permitted DLP users (dlp:unmask + workspace toggle + cited docs).
      // Omitted (undefined) when no DLP document content was involved or
      // the text is byte-identical to the streamed tokens — old clients
      // ignore the field (doneReason convention) and the frontend falls
      // back to streamingContentRef byte-identically (Pitfall 9).
      // Canonical persistence stays MASKED (A4) — this field is per-request.
      // WR-01: also send the redacted display text after a vault-failure
      // fallback so the client replaces the streamed [SECRET_N] placeholders.
      content:
        assistantRedactedAfterVaultFailure ||
        (finalForUserStream !== null && finalForUserStream !== fullResponse)
          ? (finalForUserStream ?? fullResponse)
          : undefined,
      // Pipeline info — describes what tools were called and whether sources
      // were found. Used by the frontend to show the user how the answer was
      // produced.
      pipeline: result.pipeline,
    });

    // Phase 222 (D-03/PRIVIND-01): the reload-symmetry arm — the run's privacy
    // aggregate is ALSO merged additively into the metadata of the turn's user
    // message row (assistant row already carries it since 221). Fire-and-forget
    // (PRIVLOG-04): the merge never gates the done event, which has already
    // been sent above.
    void mergePrivacyIntoLatestUserMessage(chat.id, privacyRunSummary);

    // Record widget analytics event if this is a widget-originated request (per D-03)
    const widgetId = req.headers["x-widget-id"] as string | undefined;
    if (widgetId) {
      const widgetSessionId = req.headers["x-widget-session-id"] as string | undefined;
      const hasCitations = (result.sources?.length ?? 0) > 0;
      const qualityScore = hasCitations ? 1 : 0;
      recordWidgetEvent({
        widgetId,
        sessionId: widgetSessionId || null,
        // Phase 281 (D-05): analytics consumes the masked canonical text.
        query: processedMessage,
        hasCitations,
        qualityScore,
        responseLength: result.response?.length,
      }).catch(err => logger.error("[agent] Widget event recording failed", { error: (err instanceof Error ? err.message : String(err)) }));
    }

    // D-08: EPIPE guard — only end the response if the client is still connected.
    if (!clientDisconnected) {
      try {
        res.end();
      } catch {
        // EPIPE/write-after-end — client already gone
      }
    }
  } catch (err: unknown) {
    // Phase 291 (code-review WR-06): a failed/aborted streaming turn never
    // reaches the normal getAndClearDlpMatches below — clear the per-chat
    // match buffer here so stale counts never leak into the next turn.
    if (chat) getAndClearDlpMatches(chat.id);
    const stage = stageOfError(err);
    const classified = classifyChatError(
      err,
      getDlpStage(err) ? { code: "dlp_blocked" } : undefined,
    );
    logger.error("[agent/stream] Error:", {
      requestId: req.requestId,
      boundary: describeBoundaryError(classified.code, err),
      stage,
    });

    // Phase 281 (D-09): an abort/error after partial tokens must still persist
    // the masked canonical assistant row and its vault rows before the error
    // event is emitted. Flush the pending scanner buffer first so a held-back
    // secret is masked into the canonical text rather than dropped raw.
    if (persistAssistantCanonicalFn && !assistantPersisted) {
      try {
        flushContentOnAbortFn?.();
        await persistAssistantCanonicalFn();
      } catch (persistErr: unknown) {
        logger.warn("[agent/stream] Failed to persist partial assistant message", {
          requestId: req.requestId,
          boundary: describeBoundaryError("persist_partial_assistant", persistErr),
          stage: getDlpStage(persistErr) ?? "dlp.vault",
        });
      }
    }

    // Try to send error event if client is still connected
    if (!clientDisconnected) {
      try {
        // Phase 207 (D-04): quota breaches ride the structured family on the
        // SSE error event — the client keys on the `quota` field; advisory
        // fields (resetAt/limit/used) pass through for the breach message
        // (UI-SPEC E6). HTTP status is already committed on SSE paths.
        if (err instanceof QuotaError) {
          sendSSE("error", err.payload);
          res.end();
        } else {
          // Same info-disclosure rule as the 500 body (utils/httpError.ts):
          // the real error is already in the server log above; the client gets
          // a generic message instead of internal text. The structured
          // QuotaError payload above is intentional and unaffected.
          sendSSE(
            "error",
            withChatErrorDetail({ error: "Agent execution failed" }, classified, gate),
          );
          res.end();
        }
      } catch {
        // Client already disconnected
      }
    }
  }
}

/**
 * Phase 10 fix — explicit stop.
 *
 * The streaming route aborts on `req.close`, but behind nginx that close does
 * not reach the server until it writes, so a stop pressed during token
 * generation never fires. This route aborts the run instead. Only the run's
 * owner may stop it (the userId check applies on the owning replica too); the
 * chat is resolved inside the workspace first, so a foreign id is a 404.
 *
 * Multi-instance: the run lives on whichever replica served the stream. A local
 * miss publishes the stop on the Redis bus (`requestActiveRunAbort`), so the
 * owner aborts it there. Without `REDIS_URL` the miss stays a 404 — the same
 * in-process answer as before the bus existed.
 */
router.post(
  "/:workspaceId/chat/:chatId/stop",
  requireWorkspaceWriteAccess(),
  async (req: Request, res: Response) => {
    const { workspaceId, chatId } = req.params;
    // Express 5 types params as `string | string[] | undefined`; named
    // segments are strings, but narrow explicitly so the Prisma where-clause
    // and the registry key stay string-typed.
    if (typeof workspaceId !== "string" || typeof chatId !== "string") {
      res.status(400).json({ error: "invalid_params" });
      return;
    }
    // Phase 274 (D-04, D-05): shared chat access check — a missing or
    // inaccessible chat returns the existing 404 chat_not_found. Full-row
    // lookup (no narrow select) so canAccessChat reads createdBy/deletedAt.
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const chat = await prisma.chat.findFirst({
      where: { id: chatId, workspaceId },
    });
    if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
      res.status(404).json({ error: "chat_not_found" });
      return;
    }
    const outcome = requestActiveRunAbort(chatId, req.userId!);
    // 404 only when the run is neither here nor reachable. A relayed stop is
    // accepted: pub/sub cannot tell whether some replica was holding the run.
    res.status(outcome === "none" ? 404 : 200).json({ aborted: outcome !== "none" });
  },
);

export default router;
