// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Router, type Request, type Response } from "express";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
// Phase 189 (D-13, Plan 04 gate swap): requireWorkspaceWriteAccess is the SOLE
// enforcement gate on the chat mutates (the binary gate retired at the flip —
// flag persisted "true").
import { requirePermission, requireWorkspaceWriteAccess } from "../middleware/rbac";
import prisma, { withSoftDelete } from "../utils/prisma";
import { renameChatSchema, updateChatModelSchema, moveChatSchema, editMessageSchema, linkArchiveSchema } from "@simmetric-chat/shared";
import { z } from "zod";
import type { Chat } from "@prisma/client";
import { linkArchive } from "../services/chatArchiveService";
import { resolveAccessContext, canAccessChat } from "../services/accessService";
import { indexChatMessageVector } from "../services/chatSearchService";
import { parseMetadata } from "../utils/parseMetadata";
import { sendError, sendInternalServerError } from "../utils/httpError";
import { logger } from "../utils/logger";
import { describeBoundaryError } from "../utils/boundaryError";
import {
  classifyChatError,
  withChatErrorDetail,
  type ChatErrorDetailGate,
} from "../services/chatErrorClassifier";
import { withDlpStage, getDlpStage, stageOfError } from "../services/dlpStage";
import { redactChatSecretPlaceholders } from "../services/chatSecretService";
import { isShowServerErrorsEnabled } from "../services/systemConfigService";
// Phase 281 (DLP-02, D-05/D-12): the edit route is a canonical write path —
// mask the edited content with the same active-pattern masking core before
// persistence and keep ChatSecret vault rows consistent transactionally.
import * as encryptionService from "../services/encryptionService";
import { isDlpEnabled } from "../services/dlpEnabledService";
import { getDlpBypassRoles } from "../filters/plugins/dlp";
import { resolveActiveScanPatterns } from "../services/dlpFilter";
import {
  createSecretAllocator,
  maskChatSecrets,
  type ChatSecretEntry,
} from "../services/chatMaskingService";
import { isChatSecretOwner } from "../services/chatSecretAccessService";
import {
  CHAT_SECRET_DESTINATION_METADATA_KEY,
  isChatDestinationLocal,
} from "../services/chatDestinationService";

const router = Router();
router.use(authMiddleware);
// Phase 185 (D-09): chain order auth → tenant → permission. The tenant
// middleware resolves req.organizationId (D-01 membership lookup) and opens
// the ALS tenant run before any rbac/license gate.
router.use(tenantContextMiddleware);

/**
 * Phase 274 (D-04, D-05, D-07): resolve the per-request access context, fetch
 * the chat row, then require the shared `canAccessChat` predicate. Returns
 * null for an absent, foreign, soft-deleted or inaccessible chat so every
 * handler answers the same non-enumerating 404.
 *
 * The lookup keeps the full chat row (no narrow `select`) so `createdBy` and
 * `deletedAt` are real values when the creator arm and soft-delete guard run.
 */
async function findAccessibleChat(
  req: Request,
  chatId: string,
  workspaceId: string,
  options?: { activeOnly?: boolean },
): Promise<Chat | null> {
  const ctx = await resolveAccessContext({
    userId: req.userId!,
    user: req.user,
    organizationId: req.organizationId,
  });
  const where = options?.activeOnly
    ? withSoftDelete({ id: chatId, workspaceId, deletedAt: null })
    : { id: chatId, workspaceId };
  const chat = await prisma.chat.findFirst({ where });
  if (!chat) return null;
  return (await canAccessChat(ctx, chat, workspaceId)) ? chat : null;
}

// PUT /api/workspaces/:workspaceId/chats/:chatId — rename a chat
router.put("/:workspaceId/chats/:chatId", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    const parsed = renameChatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const validated = parsed.data;

    const chat = await findAccessibleChat(req, chatId, workspaceId);

    if (!chat) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    // D-01 (Phase 98): set titleSource="user" atomically with name so
    // generateAutoTitle skips this chat (Pitfall 10 — no overwrite user rename).
    const updated = await prisma.chat.update({
      where: { id: chatId },
      data: { name: validated.name, titleSource: "user" },
    });

    res.json(updated);
  } catch (err: unknown) {
    res.status(400).json({ error: (err instanceof Error ? err.message : String(err)) });
  }
});

// PATCH /api/workspaces/:workspaceId/chats/:chatId/model — update chat model selection
router.patch("/:workspaceId/chats/:chatId/model", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    const parsed = updateChatModelSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const validated = parsed.data;

    const chat = await findAccessibleChat(req, chatId, workspaceId);

    if (!chat) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    const updated = await prisma.chat.update({
      where: { id: chatId },
      data: {
        ...(validated.providerId !== undefined && { providerId: validated.providerId }),
        // Phase 272 (FIX-02, D-05): Chat.model is a non-nullable string whose
        // "" value is the follow-the-chain sentinel — a null payload maps to
        // "" and SQL NULL is never written.
        ...(validated.model !== undefined && { model: validated.model ?? "" }),
      } as Record<string, unknown>,
    });

    res.json({
      providerId: updated.providerId,
      model: updated.model,
    });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: "Invalid request body", details: err.flatten().fieldErrors });
      return;
    }
    sendInternalServerError(res, err);
  }
});

// PATCH /api/workspaces/:workspaceId/chats/:chatId/archive — link/unlink a workspace archive (D-09, D-11, D-12)
// Mirrors PATCH /model but ADDS requirePermission("chat:write") (Pitfall 1 — /model omits it).
// Delegates to shared linkArchive service (D-10) so the widget API-key route (80-07) reuses the same logic.
router.patch(
  "/:workspaceId/chats/:chatId/archive",
  requireWorkspaceWriteAccess(),
  requirePermission("chat:write"),
  async (req: Request, res: Response) => {
    const chatId = req.params.chatId as string;
    const workspaceId = req.params.workspaceId as string;

    try {
      const parsed = linkArchiveSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
        return;
      }
      const validated = parsed.data;

      // Phase 274 (D-04, D-05): the shared chat access decision runs BEFORE
      // linkArchive so the widget and JWT paths share the same predicate.
      const accessibleChat = await findAccessibleChat(req, chatId, workspaceId);
      if (!accessibleChat) {
        res.status(404).json({ error: "Chat not found" });
        return;
      }

      const result = await linkArchive({
        chatId,
        archiveId: validated.archiveId,
        workspaceId,
        userId: req.userId!,
      });

      if ("error" in result) {
        if (result.error === "chat_not_found") {
          res.status(404).json({ error: "Chat not found" });
          return;
        }
        // archive_not_found — IDOR hide existence (ARCH-LINK-02)
        res.status(404).json({ error: "Archive not found" });
        return;
      }

      // D-11 — return the full updated Chat entity
      res.json(result.chat);
    } catch (err: unknown) {
      if (err instanceof z.ZodError) {
        res.status(400).json({ error: "Invalid request body", details: err.flatten().fieldErrors });
        return;
      }
      sendInternalServerError(res, err);
    }
  },
);

// DELETE /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId — delete a single message
router.delete("/:workspaceId/chats/:chatId/messages/:messageId", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const messageId = req.params.messageId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    // Verify chat belongs to workspace and the actor can access it
    const chat = await findAccessibleChat(req, chatId, workspaceId);

    if (!chat) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    const message = await prisma.chatMessage.findUnique({
      where: { id: messageId },
    });

    // T-185-10 org assertion (Pitfall-2 grep-gate, option b): cross-org
    // message hides as 404 — fail-closed.
    if (!message || message.chatId !== chatId || message.organizationId !== req.organizationId) {
      res.status(404).json({ error: "Message not found" });
      return;
    }

    await prisma.chatMessage.delete({ where: { id: messageId } });

    res.json({ id: messageId, status: "deleted" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// PUT /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId — edit a user message
router.put("/:workspaceId/chats/:chatId/messages/:messageId", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const messageId = req.params.messageId as string;
  const workspaceId = req.params.workspaceId as string;

  // Phase 291 (DLP-02, D-09): read SHOW_SERVER_ERRORS once per request. Widget
  // requests never read the setting and never enable additive detail.
  const isWidgetSource = Boolean(req.headers["x-widget-id"]);
  const showServerErrors = isWidgetSource
    ? false
    : await isShowServerErrorsEnabled().catch(() => false);
  const gate: ChatErrorDetailGate = {
    enabled: showServerErrors,
    isWidgetSource,
  };

  try {
    const parsed = editMessageSchema.safeParse(req.body);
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
    const validated = parsed.data;

    const chat = await findAccessibleChat(req, chatId, workspaceId);
    if (!chat) {
      res.status(404).json(
        withChatErrorDetail(
          { error: "Chat not found" },
          classifyChatError(null, { code: "invalid_request" }),
          gate,
        ),
      );
      return;
    }

    const message = await prisma.chatMessage.findUnique({
      where: { id: messageId },
    });
    // T-185-10 org assertion (Pitfall-2 grep-gate, option b): cross-org
    // message hides as 404 — fail-closed. Compare against the chat's owning
    // org (the resolved, accessible chat) so a platform admin acting
    // cross-org edits the chat's own tenant and never an unrelated message.
    const chatOrganizationId = chat.organizationId || req.organizationId!;
    if (!message || message.chatId !== chatId || message.organizationId !== chatOrganizationId) {
      res.status(404).json(
        withChatErrorDetail(
          { error: "Message not found" },
          classifyChatError(null, { code: "invalid_request" }),
          gate,
        ),
      );
      return;
    }
    if (message.role !== "user") {
      res.status(400).json(
        withChatErrorDetail(
          { error: "Only user messages can be edited" },
          classifyChatError(null, { code: "invalid_request" }),
          gate,
        ),
      );
      return;
    }

    // Phase 281 (DLP-02, D-05/D-12): the edit route writes canonical content —
    // re-run the same active-pattern masking core used by chat turns BEFORE
    // persistence. Vault rows are replaced only when the edit is eligible
    // (DLP scanning on, explicit chat owner, local non-:cloud destination);
    // otherwise the masked/[REDACTED] or unscanned content persists and any
    // stale vault rows for this message are deleted.
    const roleNames = req.user?.roles?.map((ur: { role: { name: string } }) => ur.role.name) ?? [];
    // Phase 291 (DLP-02, D-07): the edit gate resolves through the single
    // fail-safe isDlpEnabled() wrapper (truth table + read-failure → enabled).
    const dlpEnabled = await isDlpEnabled();
    const dlpScanEnabled = dlpEnabled && (await getDlpBypassRoles(roleNames)).length === 0;
    // WR-18: the edit has no request override — the selection it evaluates and
    // records is the chat's saved provider/model.
    const editSelection = {
      providerId: chat.providerId ?? null,
      model: chat.model,
    };
    const vaultEligible = dlpScanEnabled
      && isChatSecretOwner(chat, req.userId!)
      && await isChatDestinationLocal(chat, req.userId!, editSelection);

    let nextContent: string;
    let newEntries: ChatSecretEntry[] = [];
    if (dlpScanEnabled) {
      // Phase 291 (DLP-01, D-03): pattern resolution and masking are the
      // dlp.scanner stage so a residual throw is classified dlp_blocked.
      const masked = await withDlpStage("dlp.scanner", async () => {
        const patterns = await resolveActiveScanPatterns();
        const allocator = createSecretAllocator({
          patterns,
          reservedText: validated.content,
        });
        return maskChatSecrets(validated.content, patterns, allocator, {
          allowVault: vaultEligible,
        });
      });
      nextContent = masked.maskedText;
      newEntries = vaultEligible ? masked.entries : [];
    } else {
      nextContent = validated.content;
      newEntries = [];
    }

    // WR-05: an edit that still carries a previously vaulted [SECRET_N]
    // placeholder must not delete the ChatSecret row that backs it. Carry the
    // existing row over when the edit is vault-eligible; otherwise (or if the
    // ciphertext cannot be read) redact the surviving placeholder so no
    // unrevealable placeholder is ever persisted.
    const existingSecrets = (await prisma.chatSecret.findMany({
      where: { messageId },
      select: {
        placeholder: true,
        patternType: true,
        originalEncrypted: true,
        occurrences: true,
      },
    })) ?? [];
    const survivingExisting = existingSecrets.filter(
      (row) =>
        typeof row.placeholder === "string" &&
        row.placeholder.length > 0 &&
        nextContent.includes(row.placeholder),
    );
    const carriedEntries: ChatSecretEntry[] = [];
    const unbackedPlaceholders: string[] = [];
    for (const row of survivingExisting) {
      if (vaultEligible) {
        try {
          carriedEntries.push({
            placeholder: row.placeholder,
            patternType: row.patternType,
            original: encryptionService.decrypt(row.originalEncrypted),
            occurrences: Math.max(
              1,
              nextContent.split(row.placeholder).length - 1,
            ),
          });
          continue;
        } catch {
          // Undecryptable row: fall through and redact the placeholder.
        }
      }
      unbackedPlaceholders.push(row.placeholder);
    }
    if (unbackedPlaceholders.length > 0) {
      nextContent = redactChatSecretPlaceholders(nextContent, unbackedPlaceholders);
    }
    const entries: ChatSecretEntry[] = vaultEligible
      ? [...carriedEntries, ...newEntries]
      : [];

    // WR-18: keep the per-message destination in sync with the replaced vault
    // rows. With entries the edit records the selection it used (preserving
    // other metadata keys); without entries any stale recorded selection is
    // removed together with the vault rows. WR-05: when rows are carried over,
    // keep the destination that originally backed them untouched.
    const existingMetadata = parseMetadata(message.metadata);
    let nextMetadata: Record<string, unknown> | undefined;
    if (carriedEntries.length > 0) {
      nextMetadata = undefined;
    } else if (newEntries.length > 0) {
      nextMetadata = {
        ...existingMetadata,
        [CHAT_SECRET_DESTINATION_METADATA_KEY]: editSelection,
      };
    } else if (
      Object.prototype.hasOwnProperty.call(
        existingMetadata,
        CHAT_SECRET_DESTINATION_METADATA_KEY,
      )
    ) {
      const remaining = { ...existingMetadata };
      delete remaining[CHAT_SECRET_DESTINATION_METADATA_KEY];
      nextMetadata = remaining;
    }

    const persistEdit = () =>
      prisma.$transaction(async (tx) => {
        const row = await tx.chatMessage.update({
          where: { id: messageId },
          data: {
            content: nextContent,
            ...(nextMetadata !== undefined
              ? {
                  metadata:
                    Object.keys(nextMetadata).length > 0
                      ? JSON.stringify(nextMetadata)
                      : null,
                }
              : {}),
            updatedAt: new Date(),
          },
        });
        await tx.chatSecret.deleteMany({ where: { messageId } });
        if (entries.length > 0) {
          await tx.chatSecret.createMany({
            data: entries.map((entry) => ({
              // WR-01: stamp the chat's owning org, matching every other vault
              // write site (tenantDataPurger deletes chat_secret by org).
              organizationId: chatOrganizationId,
              workspaceId,
              chatId,
              messageId,
              placeholder: entry.placeholder,
              patternType: entry.patternType,
              originalEncrypted: encryptionService.encrypt(entry.original),
              occurrences: entry.occurrences,
            })),
          });
        }
        return row;
      });

    let updated: Awaited<ReturnType<typeof persistEdit>>;
    try {
      // WR-02: only a transaction that writes vault rows is a dlp.vault
      // stage; a plain edit transaction failure stays an untagged internal
      // error (stage "agent", code internal_error).
      updated = entries.length > 0
        ? await withDlpStage("dlp.vault", persistEdit)
        : await persistEdit();
    } catch (err: unknown) {
      if (entries.length === 0) throw err;
      // Phase 291 (DLP-01, D-05): a vault write failure must never persist an
      // unrevealable [SECRET_N] placeholder without rows nor block the edit.
      // Degrade to a [REDACTED] canonical, clear stale vault rows, drop the
      // destination metadata and log metadata-only with stage dlp.vault.
      logger.warn("[chat-crud] DLP vault write failed — falling back to [REDACTED]", {
        requestId: req.requestId,
        boundary: describeBoundaryError("dlp.vault", err),
        stage: "dlp.vault",
      });
      const fallbackContent = redactChatSecretPlaceholders(
        nextContent,
        entries.map((entry) => entry.placeholder),
      );
      const fallbackMetadata = { ...existingMetadata };
      delete fallbackMetadata[CHAT_SECRET_DESTINATION_METADATA_KEY];
      updated = await withDlpStage("dlp.vault", () =>
        prisma.$transaction(async (tx) => {
          const row = await tx.chatMessage.update({
            where: { id: messageId },
            data: {
              content: fallbackContent,
              metadata:
                Object.keys(fallbackMetadata).length > 0
                  ? JSON.stringify(fallbackMetadata)
                  : null,
              updatedAt: new Date(),
            },
          });
          await tx.chatSecret.deleteMany({ where: { messageId } });
          return row;
        }),
      );
    }
    // Phase 276 (SEARCH-01, D-02): the only content-changing update reindexes.
    await indexChatMessageVector(updated.id);

    res.json({
      ...updated,
      // CSW-04: ternary preserves the "no metadata column → null" shape
      // (parseMetadata itself never returns null — it returns {} on bad/empty).
      metadata: updated.metadata ? parseMetadata(updated.metadata) : null,
    });
  } catch (err: unknown) {
    if (err instanceof z.ZodError) {
      res.status(400).json(
        withChatErrorDetail(
          { error: "Invalid request body", details: err.flatten().fieldErrors },
          classifyChatError(err, { code: "invalid_request" }),
          gate,
        ),
      );
      return;
    }
    const stage = stageOfError(err);
    const classified = classifyChatError(
      err,
      getDlpStage(err) ? { code: "dlp_blocked" } : { code: "internal_error" },
    );
    logger.error("[chat-crud] Edit error", {
      requestId: req.requestId,
      boundary: describeBoundaryError(classified.code, err),
      stage,
    });
    sendError(
      res,
      500,
      "internal_error",
      "Internal server error",
      undefined,
      withChatErrorDetail({}, classified, gate) as Record<string, unknown>,
    );
  }
});

// DELETE /api/workspaces/:workspaceId/chats/:chatId — delete a chat and its messages
router.delete("/:workspaceId/chats/:chatId", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    // Verify chat belongs to workspace, is not already deleted and is accessible
    const chat = await findAccessibleChat(req, chatId, workspaceId, { activeOnly: true });

    if (!chat) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    // Soft-delete chat (set deletedAt timestamp instead of hard delete)
    await prisma.chat.update({
      where: { id: chatId },
      data: { deletedAt: new Date() },
    });

    res.json({ id: chatId, status: "deleted" });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// PUT /api/workspaces/:workspaceId/chats/:chatId/move — move chat to a folder
router.put("/:workspaceId/chats/:chatId/move", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    const parsed = moveChatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid request body", details: parsed.error.flatten().fieldErrors });
      return;
    }
    const validated = parsed.data;

    // Verify chat belongs to workspace and the actor can access it
    const chat = await findAccessibleChat(req, chatId, workspaceId, { activeOnly: true });

    if (!chat) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    // If folderId is provided, verify folder belongs to same workspace
    if (validated.folderId) {
      const folder = await prisma.chatFolder.findFirst({
        where: withSoftDelete({ id: validated.folderId, workspaceId, deletedAt: null }),
      });
      if (!folder) {
        res.status(404).json({ error: "Folder not found" });
        return;
      }
    }

    const updated = await prisma.chat.update({
      where: { id: chatId },
      data: { folderId: validated.folderId },
    });

    res.json(updated);
  } catch (err: unknown) {
    res.status(400).json({ error: (err instanceof Error ? err.message : String(err)) });
  }
});

// POST /api/workspaces/:workspaceId/chats/:chatId/pin — pin a chat
router.post("/:workspaceId/chats/:chatId/pin", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    const chat = await findAccessibleChat(req, chatId, workspaceId);

    if (!chat) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    await prisma.chatPin.create({
      data: { userId: req.userId!, chatId },
    });

    res.json({ pinned: true });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

// DELETE /api/workspaces/:workspaceId/chats/:chatId/pin — unpin a chat
router.delete("/:workspaceId/chats/:chatId/pin", requireWorkspaceWriteAccess(), async (req: Request, res: Response) => {
  const chatId = req.params.chatId as string;
  const workspaceId = req.params.workspaceId as string;

  try {
    const chat = await findAccessibleChat(req, chatId, workspaceId);

    if (!chat) {
      res.status(404).json({ error: "Chat not found" });
      return;
    }

    await prisma.chatPin.delete({
      where: { userId_chatId: { userId: req.userId!, chatId } },
    });

    res.json({ pinned: false });
  } catch (err: unknown) {
    sendInternalServerError(res, err);
  }
});

export default router;
