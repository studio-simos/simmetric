// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

export type ChatRole = "user" | "assistant" | "system";

/**
 * Phase 290 (DIAG-01, D-04): the closed chat error taxonomy mirrored from the
 * server classifier. Only these codes may ever drive a translation key — an
 * unknown code falls back to the generic `chat.error` copy.
 */
export const CHAT_ERROR_CODES = [
  "provider_unreachable",
  "provider_auth_failed",
  "model_not_found",
  "quota",
  "timeout",
  "tool_loop",
  "dlp_blocked",
  "attachment_not_ready",
  "skill_not_found",
  "invalid_request",
  "internal_error",
] as const;

export type ChatErrorCode = (typeof CHAT_ERROR_CODES)[number];

export function isChatErrorCode(value: unknown): value is ChatErrorCode {
  return typeof value === "string" && (CHAT_ERROR_CODES as readonly string[]).includes(value);
}
export type MessageStatus = "done" | "streaming" | "stopped" | "error";
export type Feedback = "up" | "down" | null;
export type Theme = "dark" | "light" | "hacker" | "system";

/* ------------------------------------------------------------------ */
/*  Server chat model                                                  */
/* ------------------------------------------------------------------ */

export interface SourceCitation {
  documentId: string;
  documentName: string;
  pageNumber?: number;
  lineStart?: number;
  lineEnd?: number;
  paragraph?: number;
  chunkText?: string;
  score?: number;
  source?: "rag" | "archive" | "tool" | "web" | "memory" | "workspace";
  pageSlug?: string;
  sourceDocumentIds?: string[];
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  model?: string;
}

export interface ChatCostData {
  promptCost?: number | null;
  completionCost?: number | null;
  totalCost?: number | null;
  currency?: string | null;
  billedCost?: number | null;
}

export interface AgentPlan {
  goal: string;
  steps: Array<{ step: number; action: string; tool?: string | null }>;
}

export interface ResolvedWikilink {
  slug: string;
  title: string;
  exists: boolean;
  category?: string;
}

export interface MessageMetadata {
  sources?: SourceCitation[];
  toolCalls?: unknown[];
  modelUsed?: string;
  modelProvider?: string;
  mcpSources?: string[];
  resolvedWikilinks?: ResolvedWikilink[];
  /** Legacy single attachment (first id) — kept for older messages/consumers. */
  attachedDocumentId?: string;
  attachedDocumentName?: string;
  /** 261205-hp8 (D-05): every document attached to the turn. */
  attachedDocumentIds?: string[];
  /** Aligned names; `null` for a missing or soft-deleted document. */
  attachedDocumentNames?: Array<string | null>;
  tokenUsage?: TokenUsage | null;
  cost?: ChatCostData | null;
  plan?: AgentPlan;
  tags?: string[];
  followUps?: string[];
  dlpMatches?: Array<{ type: string; count: number }>;
  /** Phase 281 (D-10): response-only revealability signal (never persisted). */
  revealableSecrets?: Array<{ placeholder: string; patternType: string }>;
  privacy?: { online: boolean; counted: number };
  pipeline?: {
    toolsCalled: string[];
    sourcesFound: number;
    ragSearched: boolean;
    ragResults: number;
  };
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  metadata?: MessageMetadata;
  createdAt: string;
  /** Client-only while streaming; absent on server messages. */
  status?: MessageStatus;
  /**
   * Phase 290 (D-05/D-06): live-only classified error detail, client-only from
   * the stream or pre-SSE response. Never added to MessageMetadata, persisted
   * content, exports, search or request bodies; reload/refetch drops it.
   */
  errorDetail?: { code: string; detail: string | null };
}

/**
 * One page of `GET /chats/:chatId/messages` in cursor mode. The server always
 * returns `items` ASCENDING (oldest → newest) and `nextCursor` pointing at the
 * history OLDER than the page, or null when the beginning was reached.
 */
export interface ChatMessagesPage {
  items: ChatMessage[];
  nextCursor: string | null;
}

export interface ChatSummary {
  id: string;
  name: string;
  workspaceId: string;
  updatedAt: string;
  createdAt: string;
  folderId?: string | null;
  isPinned?: boolean;
  archiveId?: string | null;
  attachedArchiveIds?: string[] | null;
  connectorPlatform?: string | null;
  /** The model the conversation last used; absent on older payloads. */
  model?: string | null;
  providerId?: string | null;
}

export interface ChatFolder {
  id: string;
  workspaceId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Re-exported from `workspace-types` so the codebase has a single shape: the
 * legacy `{ id, name }` view was a structural subset, never a second model.
 */
export type { WorkspaceSummary } from "./workspace-types";

/* ------------------------------------------------------------------ */
/*  UI preferences                                                     */
/* ------------------------------------------------------------------ */

export type SortOrder = "updated-desc" | "updated-asc" | "created-desc" | "created-asc";

export type FontSize = "small" | "medium" | "large";
export type ReplySpeed = "slow" | "normal" | "fast";

export interface Profile {
  name: string;
}

export interface Preferences {
  fontSize: FontSize;
  enterToSend: boolean;
  replySpeed: ReplySpeed;
}

/* ------------------------------------------------------------------ */
/*  Legacy local model (mock engine + settings export)                 */
/*  Removed by the cleanup plan once nothing reads it.                 */
/* ------------------------------------------------------------------ */

export interface LocalChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  status: MessageStatus;
  feedback: Feedback;
  createdAt: number;
}

export interface LocalChatThread {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: LocalChatMessage[];
  folderId?: string | null;
}

export interface LocalChatFolder {
  id: string;
  name: string;
  createdAt: number;
}
