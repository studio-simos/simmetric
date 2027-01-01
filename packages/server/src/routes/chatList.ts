// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import {
  resolveAccessContext,
  resolveChatWorkspaceRole,
  chatAccessWhere,
  canAccessChat,
  documentAccessWhere,
} from "../services/accessService";
import prisma from "../utils/prisma";
import { parseMetadata } from "../utils/parseMetadata";
import { logger } from "../utils/logger";
import {
  isChatSecretRevealAllowed,
  isChatSecretRevealBaseAllowed,
} from "../services/chatSecretAccessService";
import {
  isChatDestinationLocal,
  readSecretDestinationFromMetadata,
  type ChatDestinationSelection,
} from "../services/chatDestinationService";
import { listChatSecretsByMessages } from "../services/chatSecretService";
import { chatListQuerySchema, messagesQuerySchema } from "@simmetric-chat/shared";
import {
  sendError,
  sendInternalServerError,
  encodeCursor,
  decodeCursor,
  keysetWhere,
} from "../utils/httpError";

/**
 * Safety net for the legacy (non-envelope) listing and the unpaginated message
 * read. These are NOT pagination: the response shape is unchanged and the caps
 * are high enough not to affect real usage. They exist so a single request
 * cannot ask the DB for an unbounded result set. When a cap is hit the route
 * logs a warning (the client cannot be told without a shape change).
 */
const LEGACY_CHAT_LIST_MAX = 1000;
const CHAT_MESSAGES_MAX = 5000;
/** Page size when `limit` is present but its value is not the client's concern. */
const MESSAGES_DEFAULT_LIMIT = 50;

const router = Router();
router.use(authMiddleware);// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

// GET /api/workspaces/:workspaceId/chats — list chats in workspace
/**
 * @openapi
 * /workspaces/{workspaceId}/chats:
 *   get:
 *     tags: [Chat]
 *     summary: List chats in a workspace (workspace-access gated)
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - name: workspaceId
 *         in: path
 *         required: true
 *         schema: { type: string }
 *       - name: limit
 *         in: query
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 50 }
 *       - name: cursor
 *         in: query
 *         schema: { type: string }
 *         description: "Opaque keyset cursor (base64url v1|updatedAt|id)"
 *     responses:
 *       200: { description: "Legacy bare array OR the items/nextCursor envelope in cursor mode" }
 *       400: { description: Invalid query parameters or cursor }
 *       403: { description: Not a workspace member }
 */
router.get("/:workspaceId/chats", async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;

  try {
    // Phase 274 (D-04, D-05, D-07): per-request shared access resolution
    // replaces the old workspace-access middleware. The non-enumerating
    // workspace 404 is preserved: a caller with no workspace role and no
    // creator-scoped chats gets the exact `{ error: "Workspace not found" }`.
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const role = await resolveChatWorkspaceRole(ctx, workspaceId);
    const accessWhere = await chatAccessWhere(ctx, workspaceId);
    if (role === null) {
      const visibleCount = await prisma.chat.count({ where: accessWhere });
      if (visibleCount === 0) {
        res.status(404).json({ error: "Workspace not found" });
        return;
      }
    }

    // api-design sweep (2026-09-24): opt-in keyset pagination (documents.list
    // twin). No query params → legacy bare array (byte-identical); `cursor`
    // or `limit` → {items, nextCursor} envelope. Keyset on (updatedAt DESC,
    // id DESC) — the id tiebreaker makes the order total.
    const listQuery = chatListQuerySchema.safeParse(req.query);
    if (!listQuery.success) {
      sendError(res, 400, "invalid_query", "Invalid query parameters", listQuery.error.flatten().fieldErrors);
      return;
    }
    const { cursor, limit: rawLimit } = listQuery.data;
    const envelopeMode = cursor !== undefined || rawLimit !== undefined;
    const limit = rawLimit ?? 50;

    const where: Record<string, unknown> = accessWhere as Record<string, unknown>;
    let cursorWhere: Record<string, unknown> | null = null;
    if (cursor) {
      const decoded = decodeCursor(cursor);
      if (!decoded) {
        sendError(res, 400, "invalid_cursor", "Invalid cursor");
        return;
      }
      cursorWhere = keysetWhere("updatedAt", decoded);
    }

    const chats = await prisma.chat.findMany({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- cursor-mode AND-composition over the typed base where
      where: cursorWhere ? ({ AND: [cursorWhere, where] } as any) : (where as any),
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }] as const,
      take: envelopeMode ? limit : LEGACY_CHAT_LIST_MAX,
      include: {
        _count: { select: { messages: true } },
        pins: { where: { userId: req.userId! } },
        // Phase 199 (ECCO-05 §7.9-1, D-10): zero-migration platform badge join —
        // the include is transitive and tenant-safe (the route resolves shared
        // chat access per request) and the select narrows to `platform` only,
        // so no connector secret column is reachable through the projection
        // (T-199-12 mitigation).
        connectorSessions: {
          include: { connector: { select: { platform: true } } },
        },
      },
    });
    const rows = chats.map(
      (c: {
        _count: { messages: number };
        pins: unknown[];
        connectorSessions?: { connector?: { platform: string | null } }[];
      }) => ({
        ...c,
        isPinned: c.pins.length > 0,
        messageCount: c._count.messages,
        // D-10 nullable mapping: a chat with zero connector sessions (every
        // human-created chat) serializes null — the response shape stays
        // byte-identical for non-connector chats apart from the additive
        // null field, and nothing rides the row that can't render.
        connectorPlatform:
          c.connectorSessions?.[0]?.connector?.platform ?? null,
      }),
    );
    if (!envelopeMode) {
      if (chats.length === LEGACY_CHAT_LIST_MAX) {
        logger.warn(
          `[chats] Legacy listing hit the ${LEGACY_CHAT_LIST_MAX}-chat safety cap (workspace=${workspaceId}) — older chats are not returned; the client should switch to cursor mode`,
        );
      }
      res.json(rows);
      return;
    }
    const last = chats[chats.length - 1];
    const nextCursor = chats.length === limit && last ? encodeCursor(last.updatedAt, last.id) : null;
    res.json({ items: rows, nextCursor });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/workspaces/:workspaceId/chats/:chatId — single chat summary.
// Audit fix: the sidebar list is paginated (100 per page), so a deep-link or
// search hit to an older chat could not rely on the first page containing it.
// Same access gate + non-enumerating 404 as the list/messages routes.
router.get("/:workspaceId/chats/:chatId", async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;
  const chatId = req.params.chatId as string;
  try {
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const chat = await prisma.chat.findFirst({
      where: { id: chatId, workspaceId },
      include: {
        _count: { select: { messages: true } },
        pins: { where: { userId: req.userId! } },
        connectorSessions: {
          include: { connector: { select: { platform: true } } },
        },
      },
    });
    if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
      sendError(res, 404, "chat_not_found", "Chat not found");
      return;
    }
    const { _count, pins, connectorSessions, ...rest } = chat;
    res.json({
      ...rest,
      isPinned: pins.length > 0,
      messageCount: _count.messages,
      connectorPlatform: connectorSessions?.[0]?.connector?.platform ?? null,
    });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// GET /api/workspaces/:workspaceId/chats/:chatId/messages — get chat messages
router.get("/:workspaceId/chats/:chatId/messages", async (req: Request, res: Response) => {
  const workspaceId = req.params.workspaceId as string;
  const chatId = req.params.chatId as string;

  try {
    // Phase 274 (D-04, D-05): every chat-id lookup goes through canAccessChat.
    // One byte-identical 404 for absent, soft-deleted, foreign or inaccessible
    // chats (T-274-05 non-enumerating).
    const ctx = await resolveAccessContext({
      userId: req.userId!,
      user: req.user,
      organizationId: req.organizationId,
    });
    const chat = await prisma.chat.findFirst({ where: { id: chatId, workspaceId } });
    if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
      sendError(res, 404, "chat_not_found", "Chat not found");
      return;
    }

    // Opt-in keyset pagination (the chat-list duality, replayed on createdAt).
    // No query params → legacy bare array capped at CHAT_MESSAGES_MAX;
    // `before` or `limit` → {items, nextCursor}, where items is the NEWEST
    // page at or before the cursor and is still returned ASCENDING (the
    // client's chronological contract). The id tiebreaker makes the order
    // total, so a page boundary cannot drop or repeat a same-timestamp row.
    const messagesQuery = messagesQuerySchema.safeParse(req.query);
    if (!messagesQuery.success) {
      sendError(
        res,
        400,
        "invalid_query",
        "Invalid query parameters",
        messagesQuery.error.flatten().fieldErrors,
      );
      return;
    }
    const { before, limit: rawLimit } = messagesQuery.data;
    const envelopeMode = before !== undefined || rawLimit !== undefined;
    const limit = rawLimit ?? MESSAGES_DEFAULT_LIMIT;

    let cursorWhere: Record<string, unknown> | null = null;
    if (before) {
      const decoded = decodeCursor(before);
      if (!decoded) {
        sendError(res, 400, "invalid_cursor", "Invalid cursor");
        return;
      }
      cursorWhere = keysetWhere("createdAt", decoded);
    }

    // Safety cap only in legacy mode. Envelope mode asks for one extra row to
    // learn whether an older page exists without a second count query.
    const messagesDesc = await prisma.chatMessage.findMany({
      // Bind the chat to the URL's workspace. The access gate proves access
      // to the chat, NOT that :chatId belongs to :workspaceId — without this
      // relation filter a caller could read another workspace's chat (same org)
      // by passing its id. Applies to both legacy and envelope modes.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- cursor-mode AND-composition over the typed base where
      where: cursorWhere
        ? ({ chatId, chat: { workspaceId, deletedAt: null }, deletedAt: null, AND: [cursorWhere] } as any)
        : { chatId, chat: { workspaceId, deletedAt: null }, deletedAt: null },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }] as const,
      take: envelopeMode ? limit + 1 : CHAT_MESSAGES_MAX,
    });

    const hasOlderPage = envelopeMode && messagesDesc.length > limit;
    // Drop the look-ahead row before reversing; the last row of this DESC
    // slice is the OLDEST message the caller is receiving.
    const pageDesc = hasOlderPage ? messagesDesc.slice(0, limit) : messagesDesc;
    const messages = pageDesc.slice().reverse();
    if (!envelopeMode && messagesDesc.length === CHAT_MESSAGES_MAX) {
      logger.warn(
        `[chats] Chat ${chatId} hit the ${CHAT_MESSAGES_MAX}-message safety cap — older messages are not returned`,
      );
    }
    const oldest = pageDesc[pageDesc.length - 1];
    const nextCursor = hasOlderPage && oldest ? encodeCursor(oldest.createdAt, oldest.id) : null;

    // 261205-hp8 (D-03/D-05): derive each message's attached-document ids from
    // the metadata array (canonical) with the legacy single column as fallback,
    // then resolve every unique id in ONE workspace-scoped batch. Soft-deleted
    // and foreign ids simply resolve to null in the aligned names array (the
    // ids array itself stays as stored, so the client renders a fallback chip).
    const parsedWithIds = messages.map((m: { id: string; attachedDocumentId: string | null; metadata: string | null }) => {
      const metadata = m.metadata ? parseMetadata(m.metadata) : null;
      const metaIds =
        metadata && Array.isArray(metadata["attachedDocumentIds"])
          ? (metadata["attachedDocumentIds"] as unknown[]).filter(
              (id): id is string => typeof id === "string" && id !== "",
            )
          : [];
      const ids = metaIds.length > 0 ? metaIds : m.attachedDocumentId ? [m.attachedDocumentId] : [];
      return { message: m, metadata, ids };
    });

    // Phase 281 (DLP-02, D-06/D-10): server-authoritative, response-only
    // revealability signal. The gate is fail-closed (owner + dlp:unmask +
    // DLP_ENABLED + local non-:cloud destination); when it fails the vault is
    // never queried at all. Token/patternType only — never values, never
    // persisted into ChatMessage.metadata.
    //
    // WR-12: a turn run with a request-level provider/model override records
    // that effective selection next to its vault rows. Evaluate destination
    // per message with the recorded selection when present, falling back to
    // the chat's saved selection; base gates are still required in every arm.
    const storedSelections = new Map<string, ChatDestinationSelection | undefined>();
    let hasStoredSelection = false;
    for (const entry of parsedWithIds) {
      const selection = readSecretDestinationFromMetadata(entry.metadata);
      if (selection) {
        hasStoredSelection = true;
        storedSelections.set(entry.message.id, selection);
      }
    }
    const chatLevelRevealAllowed = await isChatSecretRevealAllowed({
      chat,
      userId: req.userId!,
      workspaceId,
      user: req.user,
    });
    let allowedMessageIds: Set<string> | null = null;
    let shouldQueryVault = chatLevelRevealAllowed;
    if (hasStoredSelection) {
      if (chatLevelRevealAllowed) {
        allowedMessageIds = new Set();
      } else if (await isChatSecretRevealBaseAllowed({
        chat,
        userId: req.userId!,
        workspaceId,
        user: req.user,
      })) {
        allowedMessageIds = new Set();
      }
      if (allowedMessageIds) {
        const destinationCache = new Map<string, Promise<boolean>>();
        const isLocalSelection = (selection: ChatDestinationSelection) => {
          const key = `${selection.providerId ?? ""}\u0000${selection.model ?? ""}`;
          let cached = destinationCache.get(key);
          if (!cached) {
            cached = isChatDestinationLocal(chat, req.userId!, selection);
            destinationCache.set(key, cached);
          }
          return cached;
        };
        for (const entry of parsedWithIds) {
          const selection = storedSelections.get(entry.message.id);
          if (
            selection
              ? await isLocalSelection(selection)
              : chatLevelRevealAllowed
          ) {
            allowedMessageIds.add(entry.message.id);
          }
        }
        shouldQueryVault = allowedMessageIds.size > 0;
      }
    }
    const fetchedSecrets = shouldQueryVault
      ? await listChatSecretsByMessages(messages.map((m) => m.id), {
          organizationId: chat.organizationId || req.organizationId!,
          workspaceId,
          chatId,
        })
      : null;
    const secretsByMessage =
      fetchedSecrets && allowedMessageIds
        ? new Map(
            Array.from(fetchedSecrets.entries()).filter(([id]) =>
              allowedMessageIds.has(id),
            ),
          )
        : fetchedSecrets;

    const allIds = Array.from(new Set(parsedWithIds.flatMap((entry) => entry.ids)));
    const docs = allIds.length > 0
      ? await prisma.document.findMany({
          // Phase 274 (D-10): attached document names go through the shared
          // document access predicate; inaccessible ids stay null in the name
          // array while the ids array stays as stored.
          where: { ...documentAccessWhere(ctx), id: { in: allIds }, workspaceId },
          select: { id: true, name: true },
        })
      : [];
    const docMap = new Map(docs.map((d) => [d.id, d.name]));

    // Parse metadata JSON for each message.
    // CSW-04: parseMetadata never returns null (it returns {} on bad/empty
    // JSON), but the ternary preserves the "no metadata column → null" shape
    // callers expect (absent vs. empty metadata).
    const parsed = parsedWithIds.map(({ message: m, metadata, ids }) => {
      const firstId = ids[0];
      const existingMetadata = m.metadata ? metadata : null;
      const secretEntries = secretsByMessage?.get(m.id);
      const revealableSecrets =
        secretEntries && secretEntries.length > 0
          ? secretEntries.map(({ placeholder, patternType }) => ({
              placeholder,
              patternType,
            }))
          : undefined;
      // Response-only merge: when no vault rows exist the existing metadata
      // value stays byte-identical (null stays null). Never written back.
      const responseMetadata =
        revealableSecrets !== undefined
          ? { ...(existingMetadata ?? {}), revealableSecrets }
          : existingMetadata;
      return {
        ...m,
        metadata: responseMetadata,
        // Legacy fields keep the first id so existing consumers are unchanged.
        attachedDocumentName: firstId ? docMap.get(firstId) ?? null : null,
        // Additive multi-document fields (null entry = missing/soft-deleted doc).
        attachedDocumentIds: ids,
        attachedDocumentNames: ids.map((id) => docMap.get(id) ?? null),
      };
    });

    if (!envelopeMode) {
      res.json(parsed);
      return;
    }
    res.json({ items: parsed, nextCursor });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
