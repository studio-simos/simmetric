// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-06/D-07) — on-demand reveal of local-chat vaulted
 * secrets.
 *
 * POST /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal
 *
 * Gate ladder (fail-closed, no oracle):
 *   1. strict Zod body `{ placeholders: string[] }` (unknown keys rejected);
 *   2. `dlp:unmask` permission via the single role resolver (checked inside
 *      the handler so every denial collapses to ONE generic 403 body);
 *   3. workspace-scoped chat lookup + shared `canAccessChat` → 404;
 *   4. explicit owner/author check (`chat.createdBy === req.userId`, NULL
 *      fails closed, no admin bypass) → generic 403;
 *   5. DLP_ENABLED → generic 403;
 *   6. message exists in this chat/org and is not soft-deleted → 404;
 *   7. reveal-time local non-`:cloud` destination (effective turn selection
 *      recorded on the message, fallback chat saved selection) → generic 403;
 *   8. all-or-nothing vault resolution for every requested placeholder → 404;
 *   9. primitive-only `chat_reveal` audit row (fail-open);
 *  10. `Cache-Control: no-store` + only the requested `{ placeholder, value }`.
 *
 * Auth/tenant live in the ROUTE chain, not router-level (this router is
 * mounted at "/api/workspaces" alongside chatList/chatPrivacyLedger — a
 * router-level auth chain would 401-end every later mount on that prefix).
 *
 * Never log the request body, resolved values, ciphertext or error text.
 */
import { Router, type Request, type Response } from "express";
import { chatSecretRevealRequestSchema } from "@simmetric-chat/shared";
import { authMiddleware } from "../middleware/auth";
import { tenantContextMiddleware } from "../middleware/tenantContext";
import { resolveAccessContext, canAccessChat } from "../services/accessService";
import {
  hasDlpUnmaskPermission,
  isChatSecretOwner,
  isDlpEnabledForChatSecrets,
} from "../services/chatSecretAccessService";
import {
  isChatDestinationLocal,
  readSecretDestinationFromMetadata,
} from "../services/chatDestinationService";
import { resolveChatSecretValues } from "../services/chatSecretService";
import { recordUnmaskEvent } from "../services/dlpUnmaskEventService";
import prisma from "../utils/prisma";
import { sendError } from "../utils/httpError";
import { logger } from "../utils/logger";

const router = Router();

/** Single generic 403 body for permission/ownership/DLP/destination denials. */
function sendSecretRevealForbidden(res: Response): void {
  sendError(res, 403, "secret_reveal_forbidden", "Forbidden");
}

/** Single byte-identical 404 body for every not-found outcome. */
function sendChatSecretNotFound(res: Response): void {
  sendError(res, 404, "chat_secret_not_found", "Not found");
}

router.post(
  "/:workspaceId/chats/:chatId/messages/:messageId/reveal",
  authMiddleware,
  tenantContextMiddleware,
  async (req: Request, res: Response) => {
    const workspaceId = req.params.workspaceId as string;
    const chatId = req.params.chatId as string;
    const messageId = req.params.messageId as string;

    try {
      // 1. Strict body validation — placeholders only.
      const parsed = chatSecretRevealRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(
          res,
          400,
          "invalid_body",
          "Invalid request body",
          parsed.error.flatten().fieldErrors,
        );
        return;
      }

      // 2. Permission — checked in-handler so no middleware body leaks reason.
      if (!(await hasDlpUnmaskPermission(req.userId!, workspaceId, req.user))) {
        sendSecretRevealForbidden(res);
        return;
      }

      // 3. Shared access context + workspace-scoped chat lookup.
      const ctx = await resolveAccessContext({
        userId: req.userId!,
        user: req.user,
        organizationId: req.organizationId,
      });
      const chat = await prisma.chat.findFirst({
        where: { id: chatId, workspaceId },
      });
      if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
        sendChatSecretNotFound(res);
        return;
      }

      // 4. Explicit owner/author — NULL fails closed, no admin bypass.
      if (!isChatSecretOwner(chat, req.userId!)) {
        sendSecretRevealForbidden(res);
        return;
      }

      // 5. DLP toggle.
      if (!(await isDlpEnabledForChatSecrets())) {
        sendSecretRevealForbidden(res);
        return;
      }

      // 6. Exact message in this chat/org, not soft-deleted. Loaded before the
      // destination gate so WR-12 can evaluate the effective selection the
      // turn recorded alongside its vault rows (fallback: chat saved selection).
      const message = await prisma.chatMessage.findFirst({
        where: {
          id: messageId,
          chatId,
          organizationId: chat.organizationId,
          deletedAt: null,
        },
      });
      if (!message) {
        sendChatSecretNotFound(res);
        return;
      }

      // 7. Reveal-time destination (local, non-:cloud) using the recorded
      // turn selection when present.
      const recordedSelection = readSecretDestinationFromMetadata(
        (message as { metadata?: unknown }).metadata,
      );
      if (!(await isChatDestinationLocal(chat, req.userId!, recordedSelection))) {
        sendSecretRevealForbidden(res);
        return;
      }

      // 8. All-or-nothing vault resolution for the requested placeholders.
      const values = await resolveChatSecretValues(
        messageId,
        parsed.data.placeholders,
        {
          organizationId: chat.organizationId || req.organizationId!,
          workspaceId,
          chatId,
        },
      );
      if (!values) {
        sendChatSecretNotFound(res);
        return;
      }

      // 9. Primitive-only audit row (D-07). The seam is fail-open; an audit
      // rejection must never turn a successful reveal into an error.
      try {
        await recordUnmaskEvent({
          organizationId: chat.organizationId || req.organizationId!,
          workspaceId,
          actorUserId: req.userId!,
          chatId: chat.id,
          surface: "chat_reveal",
          outcome: "full",
          documentIds: [],
          placeholders: values.map((v) => v.placeholder).sort(),
          entityClasses: [...new Set(values.map((v) => v.patternType))],
          distinctCount: values.length,
          occurrences: values.reduce((sum, v) => sum + v.occurrences, 0),
        });
      } catch {
        logger.error(
          "[chat-secret] AUDIT WRITE FAILED — reveal succeeded, event NOT recorded",
          {
            workspaceId,
            chatId: chat.id,
            distinctCount: values.length,
          },
        );
      }

      // 10. Only the requested values, never cacheable.
      res.setHeader("Cache-Control", "no-store");
      res.json({
        values: values.map(({ placeholder, value }) => ({ placeholder, value })),
      });
    } catch {
      // Never log the request body, resolved values, ciphertext or error text.
      logger.error("[chat-secret] reveal request failed", {
        requestId: res.req?.requestId ?? null,
        chatId,
        messageId,
      });
      sendError(res, 500, "internal_error", "Internal server error");
    }
  },
);

export default router;
