// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import prisma, { withSoftDelete } from "../utils/prisma";
import type { ChatExportData, ChatExportItem, ChatExportMessage } from "@simmetric-chat/shared";
import { parseMetadata } from "../utils/parseMetadata";
import {
  chatAccessWhere,
  canAccessChat,
  resolveChatWorkspaceRole,
  type AccessContext,
} from "./accessService";
import { logEvent } from "./eventLogService";

/**
 * Deterministic message include shared by both export paths (D-06):
 * soft-deleted messages are excluded at read time and `createdAt` ties break
 * on `id` so repeated exports of unchanged data keep a stable order.
 */
const exportMessagesInclude = {
  where: { deletedAt: null },
  orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
};

/**
 * Sanitize a string for use as a filename.
 * Replaces non-alphanumeric characters (except underscores and hyphens) with underscores,
 * then truncates to 50 characters.
 */
export function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_").substring(0, 50);
}

/**
 * Export all non-deleted chats from a workspace as D-09/D-10 compliant JSON.
 * Phase 274 (D-04, D-05): the chat set is filtered through `chatAccessWhere`
 * so accessibility mirrors `canAccessChat` (workspace role or creator scope).
 * WR-01: mirror `chatList`'s non-enumerating workspace gate — a caller with
 * no workspace role and no visible chats gets the same 404 "Workspace not
 * found" (never the workspace name), so the export is not an existence oracle.
 */
export async function exportWorkspaceChats(
  workspaceId: string,
  ctx: AccessContext,
): Promise<ChatExportData> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId, deletedAt: null },
    select: { name: true },
  });

  if (!workspace) {
    throw new Error("Workspace not found");
  }

  const role = await resolveChatWorkspaceRole(ctx, workspaceId);
  const accessWhere = await chatAccessWhere(ctx, workspaceId);
  if (role === null) {
    const visibleCount = await prisma.chat.count({ where: accessWhere });
    if (visibleCount === 0) {
      throw new Error("Workspace not found");
    }
  }

  const chats = await prisma.chat.findMany({
    where: accessWhere,
    include: {
      messages: exportMessagesInclude,
      folder: { select: { name: true } },
    },
    orderBy: { createdAt: "asc" as const },
  });

  const exportChats: ChatExportItem[] = chats.map((chat) => ({
    id: chat.id,
    title: chat.name,
    folderName: chat.folder?.name ?? null,
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
    messages: chat.messages.map((m) => {
      // CSW-04: parseMetadata returns {} on null/undefined/malformed JSON —
      // the `if (m.metadata)` guard and inline try/catch are no longer needed.
      // Assistant rows persist `modelUsed` (chat.ts); older rows / imported
      // chats carry `model` — read both so exports keep model attribution.
      const meta = parseMetadata(m.metadata);
      const model = ((meta.modelUsed ?? meta.model) as string | null | undefined) ?? null;
      return {
        role: m.role as "user" | "assistant" | "system",
        content: m.content,
        timestamp: m.createdAt.toISOString(),
        model,
      };
    }),
  }));

  // D-06: counts-only audit on success — never titles, content or DLP matches.
  await logEvent("chat", workspaceId, "chat.exported", ctx.actor.userId, {
    chatCount: exportChats.length,
    messageCount: exportChats.reduce((sum, chat) => sum + chat.messages.length, 0),
  });

  return {
    exportDate: new Date().toISOString(),
    version: "1.0",
    workspace: { name: workspace.name },
    chats: exportChats,
  };
}

/**
 * Export a single chat from a workspace as D-09/D-10 compliant JSON.
 * Returns a ChatExportData with a single chat in the chats array.
 * Phase 274 (D-04, D-05): absent and inaccessible chats answer the same
 * "Chat not found" error (mapped to a non-enumerating 404 by the route).
 * The lookup keeps the full row (no narrow `select`) so `canAccessChat` reads
 * real `createdBy` and `deletedAt` values.
 */
export async function exportSingleChat(
  workspaceId: string,
  chatId: string,
  ctx: AccessContext,
): Promise<ChatExportData> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId, deletedAt: null },
    select: { name: true },
  });

  if (!workspace) {
    throw new Error("Workspace not found");
  }

  const chat = await prisma.chat.findFirst({
    where: withSoftDelete({ id: chatId, workspaceId, deletedAt: null }),
    include: {
      messages: exportMessagesInclude,
      folder: { select: { name: true } },
    },
  });

  if (!chat || !(await canAccessChat(ctx, chat, workspaceId))) {
    throw new Error("Chat not found");
  }

  // D-08: `chat.messages` is the Prisma `ChatMessage[]` relation (included
  // above). The previous `as any[]` cast is dropped — the Prisma relation
  // type already carries `role`, `content`, `createdAt`, `metadata` (String?).
  const messages = chat.messages;

  const exportMessages: ChatExportMessage[] = messages.map((m) => {
    // CSW-04: parseMetadata returns {} on null/undefined/malformed JSON,
    // so the `if (m.metadata)` guard and the inline try/catch are no
    // longer needed — `model` resolves to `undefined ?? null` => null.
    // Assistant rows persist `modelUsed` (chat.ts); older rows / imported
    // chats carry `model` — read both so exports keep model attribution.
    const meta = parseMetadata(m.metadata);
    const model = ((meta.modelUsed ?? meta.model) as string | null | undefined) ?? null;
    return {
      role: m.role as "user" | "assistant" | "system",
      content: m.content,
      timestamp: m.createdAt.toISOString(),
      model,
    };
  });

  const exportChat: ChatExportItem = {
    id: chat.id,
    title: chat.name,
    folderName: chat.folder?.name ?? null,
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
    messages: exportMessages,
  };

  // D-06: counts-only audit on success — never titles, content or DLP matches.
  await logEvent("chat", chat.id, "chat.exported", ctx.actor.userId, {
    chatCount: 1,
    messageCount: exportMessages.length,
  });

  return {
    exportDate: new Date().toISOString(),
    version: "1.0",
    workspace: { name: workspace.name },
    chats: [exportChat],
  };
}