// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { z } from "zod";
import { WIDGET_LOCALES } from "./widget.schema";
import { skillCallSchema } from "./skill.schema";

// ===== Chat Schemas =====

export const createChatSchema = z.object({
  workspaceId: z.string().uuid("Invalid workspace ID"),
  name: z.string().min(1).max(200).optional(),
});

export const sendMessageSchema = z.object({
  content: z.string().min(1, "Message content is required").max(50000),
});

/** Schema for the primary chat endpoints (POST /chat and POST /chat/stream).
 *  Uses `message` field to match the actual API contract and frontend payload. */
export const chatRequestSchema = z.object({
  message: z.string().min(1, "Message is required").max(50000),
  chatId: z.string().uuid().nullable().optional(),
  ragContext: z.string().max(50000).optional(),
  providerId: z.string().uuid().nullable().optional(),
  model: z.string().nullable().optional(),
  attachedDocumentId: z.string().uuid().nullable().optional(),
  // 261205-hp8 (D-01/D-03): multi-document attachment — additive-optional uuid
  // array riding the same seam `attachedArchiveIds` uses. The array is
  // AUTHORITATIVE when present (the server falls back to the legacy single
  // `attachedDocumentId` only when it is absent), so old clients keep working.
  // The 5-cap is the same bound as `attachedArchiveIds`: each attached document
  // injects its full chunk set into the turn's ragContext, and a client must
  // not be able to inflate that injection.
  attachedDocumentIds: z.array(z.string().uuid("Invalid document ID")).max(5).optional(),
  isRegeneration: z.boolean().optional(),
  disableRagSearch: z.boolean().optional(),
  // 131-07 (G-131-19): the visitor locale (widget-only field — the frontend
  // never sends it). Additive-optional enum: the JWT route is byte-identical
  // without it, and the WIDGET_LOCALES whitelist is the prompt-injection
  // defense (T-131-15) — no free-form string ever reaches the system prompt.
  locale: z.enum(WIDGET_LOCALES).optional(),
  // D-03 (Phase 94): opt-in flag for the SSE `thinking` event. When `true`,
  // the server emits `event: thinking` for each reasoning chunk (mirror of
  // `token`). When `false`/absent, reasoning is parsed and silently discarded
  // (the onThinking callback still fires upstream, but chat.ts checks the flag
  // before emitting). The widget proxy NEVER sets this flag AND strips
  // `event: thinking` blocks defense-in-depth (Pitfall 4 HIGHEST RISK).
  include_thinking: z.boolean().optional(),
  // 260815-k5s (D-01): the workspace archive the new chat should be scoped
  // to from the very first message. Additive-nullable-optional — mirrors
  // `linkArchiveSchema.archiveId`. The JWT route threads `req.body.archiveId`
  // as the 4th arg to `handleChatStream`, which writes it on chat.create
  // (same path the widget uses). Existing callers that omit it are byte-
  // identical (undefined normalizes to null at the route boundary).
  archiveId: z.string().uuid("Invalid archive ID").nullable().optional(),
  // Phase 190 (SKIL-02 D-11): explicit /slug-skill invocation transport.
  // Additive-optional — existing callers are byte-identical (undefined =
  // absent; the server only resolves a skill when the field is present).
  // The widget path STRUCTURALLY cannot invoke skills: the widget proxy
  // composes its upstream body from widgetChatRequestSchema, which strips
  // unknown keys, so a client-sent skillCall never survives the proxy
  // re-parse (Pitfall 6). Phase 191 adds attachedArchiveIds to this same seam.
  skillCall: skillCallSchema.optional(),
  // Phase 191 (KNOW-01 D-01/D-07): chat-attached wiki-archive knowledge —
  // additive-optional uuid array riding the same seam Phase 190 extended
  // with skillCall (lands AFTER it per D-07 sequencing). Wire-invisible for
  // existing callers (undefined = absent). The 5-cap (D-01) bounds the
  // rag_search fan-out: each attached archive adds one parallel hybridSearch
  // leg. The widget path STRUCTURALLY cannot attach archives — the D-08
  // invariant holds at BOTH hops: the widget proxy composes its upstream
  // body from widgetChatRequestSchema, which strips unknown keys (so a
  // client-sent attachedArchiveIds never survives the proxy re-parse,
  // Pitfall 6), AND the internal widget route deletes it from the raw body
  // it forwards (its core re-parse via THIS schema would otherwise accept
  // it — CR-01 review fix, defense-in-depth against a leaked API key).
  attachedArchiveIds: z.array(z.string().uuid("Invalid archive ID")).max(5).optional(),
});

export const updateChatSchema = z.object({
  name: z.string().min(1).max(200).optional(),
});

export const renameChatSchema = updateChatSchema;

export const updateChatModelSchema = z.object({
  providerId: z.string().uuid().nullable().optional(),
  model: z.string().nullable().optional(),
});
type UpdateChatModelInput = z.infer<typeof updateChatModelSchema>;

/**
 * Schema for `PATCH /:workspaceId/chats/:chatId/archive` (D-09).
 * `archiveId` is a UUID or explicit `null` (unlink). NOT `.optional()` — the
 * endpoint always receives an explicit value (null for unlink).
 */
export const linkArchiveSchema = z.object({
  archiveId: z.string().uuid("Invalid archive ID").nullable(),
});
type LinkArchiveInput = z.infer<typeof linkArchiveSchema>;

/**
 * Phase 252 (S-251-14): widget-side body for
 * `PATCH /session/:token/chat/archive`. The session token occupies the path,
 * so chatId travels in the body; `archiveId` is INHERITED from
 * linkArchiveSchema (uuid|null), never re-declared.
 */
export const widgetLinkArchiveBodySchema = linkArchiveSchema.extend({
  chatId: z.string().uuid("Invalid chat ID"),
});

/**
 * Workspace agent config update schema (PUT /workspaces/:id/agent-config).
 * All fields optional — the route upserts and only touches provided keys.
 * `planMode` enables the two-phase (plan → execute) orchestrator flow.
 */
const updateWorkspaceAgentConfigSchema = z.object({
  systemPrompt: z.string().max(20000).optional(),
  enabledSkills: z.array(z.string()).optional(),
  model: z.string().optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxIterations: z.number().int().min(1).max(50).optional(),
  providerId: z.string().uuid().nullable().optional(),
  planMode: z.boolean().optional(),
});
type UpdateWorkspaceAgentConfigInput = z.infer<typeof updateWorkspaceAgentConfigSchema>;

/**
 * Structured plan emitted by the orchestrator planning phase and forwarded
 * to the frontend as an SSE `plan` event. Stored verbatim in the assistant
 * message metadata so the banner survives chat reloads.
 */
const agentPlanStepSchema = z.object({
  step: z.number().int().min(1),
  action: z.string().min(1).max(1000),
  tool: z.string().nullable().optional(),
});
type AgentPlanStep = z.infer<typeof agentPlanStepSchema>;

const agentPlanSchema = z.object({
  goal: z.string().min(1).max(1000),
  steps: z.array(agentPlanStepSchema).max(5),
});
export type AgentPlan = z.infer<typeof agentPlanSchema>;

type CreateChatInput = z.infer<typeof createChatSchema>;
type SendMessageInput = z.infer<typeof sendMessageSchema>;
type ChatRequestInput = z.infer<typeof chatRequestSchema>;
type UpdateChatInput = z.infer<typeof updateChatSchema>;

export const createFolderSchema = z.object({
  name: z.string().min(1).max(200),
});
type CreateFolderInput = z.infer<typeof createFolderSchema>;

export const updateFolderSchema = z.object({
  name: z.string().min(1).max(200),
});
type UpdateFolderInput = z.infer<typeof updateFolderSchema>;

export const moveChatSchema = z.object({
  folderId: z.string().uuid().nullable(),
});
type MoveChatInput = z.infer<typeof moveChatSchema>;

const chatExportQuerySchema = z.object({
  format: z.enum(["json"]).default("json"),
});

export const chatImportPreviewSchema = z.object({
  format: z.enum(["simmetric", "chatgpt", "claude", "openwebui", "generic"]).optional(),
});

export const editMessageSchema = z.object({
  content: z.string().min(1, "Message content is required").max(50000),
});
type EditMessageInput = z.infer<typeof editMessageSchema>;

type ChatExportQueryInput = z.infer<typeof chatExportQuerySchema>;
type ChatImportPreviewInput = z.infer<typeof chatImportPreviewSchema>;
// api-design sweep (2026-09-24) — opt-in keyset pagination for
// GET /api/workspaces/:workspaceId/chats. Cursor mode activates when
// `cursor` OR `limit` is present (absent query = legacy bare-array response,
// byte-identical). Cursor is opaque (base64url of `v1|<updatedAt ISO>|<id>`
// — utils/httpError.ts encodeCursor); limit hard-capped at 100.
export const chatListQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  // NOTE: no .default() — see documentListQuerySchema (legacy array response
  // must stay byte-identical for paramless requests).
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
type ChatListQuery = z.infer<typeof chatListQuerySchema>;

// Cursor pagination for GET /api/workspaces/:workspaceId/chats/:chatId/messages.
// Envelope mode activates when `before` OR `limit` is present (absent query =
// legacy bare array, byte-identical). `before` is the opaque keyset cursor
// (base64url of `v1|<createdAt ISO>|<id>` — utils/httpError.ts encodeCursor);
// the page is the NEWEST `limit` messages at or before that cursor, returned
// ascending. Limit capped at 200; the frontend asks for 50.
export const messagesQuerySchema = z.object({
  before: z.string().min(1).optional(),
  // NOTE: no .default() — see chatListQuerySchema (legacy array response must
  // stay byte-identical for paramless requests).
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

// Phase 276 (SEARCH-02, D-05/D-06) — workspace-scoped full-text chat search
// contract. `q` is trimmed and bounded 2..500; `limit` is capped at 50 and its
// default (20) is applied in the route handler (no `.default()` here, matching
// chatListQuerySchema).
export const chatSearchQuerySchema = z.object({
  q: z.string().trim().min(2).max(500),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export const chatSearchResultSchema = z.object({
  chatId: z.string(),
  chatTitle: z.string(),
  messageId: z.string().nullable(),
  role: z.enum(["user", "assistant", "system"]).nullable(),
  snippet: z.string().nullable(),
  createdAt: z.string(),
  match: z.enum(["content", "title"]),
});

export const chatSearchResponseSchema = z.object({
  results: z.array(chatSearchResultSchema),
});

export type ChatSearchResult = z.infer<typeof chatSearchResultSchema>;
export type ChatSearchResponse = z.infer<typeof chatSearchResponseSchema>;
