// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ModelSelection } from "@/lib/available-models";
import type { AgentPlan, ChatCostData, SourceCitation, TokenUsage } from "@/lib/chat-types";

/** One raw SSE message as delivered by `@microsoft/fetch-event-source`. */
export interface StreamEvent {
  event: string;
  data: string;
}

/** Final payload of the `done` event. Fields are optional: a stop can cut it short. */
interface DonePayload {
  chatId: string;
  messageId: string | null;
  tokenUsage?: TokenUsage;
  cost?: ChatCostData | null;
  model?: string;
  providerType?: string;
  mcpSources?: string[];
  resolvedWikilinks?: unknown[];
  dlp_matches?: Array<{ type: string; count: number }>;
  privacy?: { online: boolean; counted: number };
  content?: string;
  pipeline?: {
    toolsCalled: string[];
    sourcesFound: number;
    ragSearched: boolean;
    ragResults: number;
  };
  /** Phase 281 (D-05/D-10): masked persisted user row, absent on regeneration. */
  userMessage?: { id: string; content: string };
  doneReason?: string;
}

/** Everything the UI needs from one streaming answer. */
export interface StreamState {
  chatId: string | null;
  content: string;
  thinking: string;
  statusMessage: string | null;
  plan: AgentPlan | null;
  sources: SourceCitation[];
  error: string | null;
  /** Phase 290 (D-06): additive classified error code; null when absent. */
  errorCode: string | null;
  /** Phase 290 (D-06): additive sanitized error detail; null when absent. */
  errorDetail: string | null;
  done: DonePayload | null;
}

export function createStreamState(chatId: string | null): StreamState {
  return {
    chatId,
    content: "",
    thinking: "",
    statusMessage: null,
    plan: null,
    sources: [],
    error: null,
    errorCode: null,
    errorDetail: null,
    done: null,
  };
}

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asPlan(value: unknown): AgentPlan | null {
  if (!isRecord(value)) return null;
  if (typeof value["goal"] !== "string") return null;
  if (!Array.isArray(value["steps"])) return null;
  return value as unknown as AgentPlan;
}

function asSources(value: unknown): SourceCitation[] | null {
  if (!isRecord(value)) return null;
  const sources = value["sources"];
  return Array.isArray(sources) ? (sources as SourceCitation[]) : null;
}

/**
 * Pure translation of one SSE event into the next state. Unknown events and
 * malformed payloads leave the state untouched — a bad frame must never break
 * a generation that is otherwise fine.
 */
export function reduceStreamEvent(state: StreamState, event: StreamEvent): StreamState {
  const payload = parseJson(event.data);

  switch (event.event) {
    case "token": {
      // Tokens arrive either JSON-encoded (`"Ciao"`) or as raw text.
      const chunk = typeof payload === "string" ? payload : event.data;
      return { ...state, content: state.content + chunk };
    }

    case "chat": {
      const chatId = isRecord(payload) ? asString(payload["chatId"]) : null;
      return chatId ? { ...state, chatId } : state;
    }

    case "thinking": {
      const chunk = isRecord(payload) ? asString(payload["content"]) : null;
      return chunk ? { ...state, thinking: state.thinking + chunk } : state;
    }

    case "status": {
      const message = isRecord(payload) ? asString(payload["message"]) : null;
      return message ? { ...state, statusMessage: message } : state;
    }

    case "plan": {
      const plan = asPlan(payload);
      return plan ? { ...state, plan } : state;
    }

    case "citations": {
      const sources = asSources(payload);
      return sources ? { ...state, sources } : state;
    }

    case "done": {
      if (!isRecord(payload)) return state;
      const done = payload as unknown as DonePayload;
      // An empty final content means "nothing more to say", not "erase the
      // tokens already streamed".
      const finalContent = asString(payload["content"]);
      const content = finalContent ? finalContent : state.content;
      const chatId = asString(payload["chatId"]) ?? state.chatId;
      return { ...state, done, content, chatId };
    }

    case "error": {
      const message = isRecord(payload) ? asString(payload["error"]) : null;
      // Phase 290 (D-06): additive classified fields; absent/unknown → null.
      const errorCode = isRecord(payload) ? asString(payload["code"]) : null;
      const errorDetail = isRecord(payload) ? asString(payload["detail"]) : null;
      return {
        ...state,
        error: message ?? "Streaming failed",
        errorCode,
        errorDetail,
      };
    }

    default:
      return state;
  }
}

export interface StreamBodyInput {
  content: string;
  chatId?: string | null;
  isRegeneration?: boolean;
  /** Ready attachments; only their ids travel on the wire (D-03). */
  attachments?: Array<{ id: string; name: string }>;
  selection?: ModelSelection | null;
  /** Structured `/slug` invocation; the server re-resolves and re-validates. */
  skillCall?: { slug: string; params: Record<string, string> };
  /**
   * Archive ids riding as question context — never part of the message.
   * Absent (`undefined`) leaves the server mirror untouched; a present empty
   * array is an explicit detach and must reach the wire as `[]`.
   */
  attachedArchiveIds?: string[];
}

/**
 * The request body for one chat turn. Pure on purpose: which fields travel —
 * the model above all — is a decision worth testing without a transport.
 */
export function buildStreamBody(input: StreamBodyInput): Record<string, unknown> {
  const {
    content,
    chatId,
    isRegeneration = false,
    attachments,
    selection,
    skillCall,
    attachedArchiveIds,
  } = input;
  return {
    message: content,
    ...(chatId ? { chatId } : {}),
    include_thinking: true,
    // 261205-hp8 (D-03): the server treats this array as authoritative; the
    // legacy single field is no longer emitted from the new path.
    ...(attachments && attachments.length > 0
      ? { attachedDocumentIds: attachments.map((attachment) => attachment.id) }
      : {}),
    ...(isRegeneration ? { isRegeneration: true } : {}),
    ...(selection ? { providerId: selection.providerId, model: selection.model } : {}),
    ...(skillCall ? { skillCall } : {}),
    // Distinguish ABSENT (keep the server mirror) from EMPTY (explicit detach).
    ...(attachedArchiveIds !== undefined ? { attachedArchiveIds } : {}),
  };
}
