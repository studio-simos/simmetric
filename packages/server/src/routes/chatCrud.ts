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
import { sendInternalServerError } from "../utils/httpError";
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

  try {
    const parsed = editMessageSchema.safeParse(req.body);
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

    const message = await prisma.chatMessage.findUnique({
      where: { id: messageId },
    });
    // T-185-10 org assertion (Pitfall-2 grep-gate, option b): cross-org
    // message hides as 404 — fail-closed. Compare against the chat's owning
    // org (the resolved, accessible chat) so a platform admin acting
    // cross-org edits the chat's own tenant and never an unrelated message.
    const chatOrganizationId = chat.organizationId || req.organizationId!;
    if (!message || message.chatId !== chatId || message.organizationId !== chatOrganizationId) {
      res.status(404).json({ error: "Message not found" });
      return;
    }
    if (message.role !== "user") {
      res.status(400).json({ error: "Only user messages can be edited" });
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
    let entries: ChatSecretEntry[] = [];
    if (dlpScanEnabled) {
      const patterns = await resolveActiveScanPatterns();
      const allocator = createSecretAllocator({
        patterns,
        reservedText: validated.content,
      });
      const masked = maskChatSecrets(validated.content, patterns, allocator, {
        allowVault: vaultEligible,
      });
      nextContent = masked.maskedText;
      entries = vaultEligible ? masked.entries : [];
    } else {
      nextContent = validated.content;
      entries = [];
    }

    // WR-18: keep the per-message destination in sync with the replaced vault
    // rows. With entries the edit records the selection it used (preserving
    // other metadata keys); without entries any stale recorded selection is
    // removed together with the vault rows.
    const existingMetadata = parseMetadata(message.metadata);
    let nextMetadata: Record<string, unknown> | undefined;
    if (entries.length > 0) {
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

    const updated = await prisma.$transaction(async (tx) => {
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
      res.status(400).json({ error: "Invalid request body", details: err.flatten().fieldErrors });
      return;
    }
    sendInternalServerError(res, err);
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
