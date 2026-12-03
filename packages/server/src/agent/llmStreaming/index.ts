// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Facade entry for the LLM streaming layer (Phase 158 / CSW-13).
// Extracted from the original llmStreaming.ts god-file. This is the
// dispatcher + re-export barrel — `llmStreaming.ts` at the original path
// re-exports everything from here so existing imports continue to work.
//
// Adding a new LLM provider = create one parser module file + add one case
// to the streamLLM dispatcher below — no god-file edit.

import type { Tool } from "ollama";
import type { ProviderConfig } from "@simmetric-chat/shared";

import type {
  ChatMessageEntry,
  OnThinkingCallback,
  OnTokenCallback,
  StreamingLLMResult,
} from "./types";

import { streamOllama } from "./ollamaParser";
import { streamOpenAI } from "./openaiParser";
import { streamAnthropic } from "./anthropicParser";
import { streamGemini } from "./geminiParser";

// Phase 221 (D-03/D-06): the privacy ledger — one row per provider call.
import { maskPayload, recordProviderCall, truncateHead } from "../../services/privacyLedgerService";

// Re-export the full public surface of the split modules. The order matches
// the original file's declaration order so the facade's export map is stable.
export * from "./types";
export * from "./reasoningParsers";
export * from "./toolCallParser";
export * from "./toolBuilders";

/**
 * Stream a response from the configured LLM provider.
 * Tokens are delivered via onToken callback as they arrive.
 * Returns the full result when the stream completes.
 */
export async function streamLLM(
  context: ChatMessageEntry[],
  providerConfig: ProviderConfig,
  onToken: OnTokenCallback,
  signal?: AbortSignal,
  // Plan 03: widened to unknown[] to accept both ollama-js Tool[] (Ollama/
  // OpenAI shape) and AnthropicTool[] (Anthropic shape) from
  // buildProviderTools. Cast to Tool[] at the streamOllama/streamOpenAI call
  // sites (per-provider cast, never `as any`).
  tools?: unknown[],
  onThinking?: OnThinkingCallback,
  // Phase 221 (D-04): the caller-declared pipeline tag + provenance — the
  // caller (orchestrator: chat) knows chatId/userId; unknown callers pass
  // nothing and the row keeps pipeline "other".
  ledgerCtx?: { pipeline?: string; chatId?: string; userId?: string; providerId?: string },
): Promise<StreamingLLMResult> {
  const messages = context.map((m) => ({
    role: m.role as string,
    content: m.content,
  }));

  // Phase 221 (D-03): the OLLAMA arm records via the client-method wrapper
  // (getOllamaClient — one row per call incl. streaming); this dispatch
  // wrapper records ONLY the non-ollama cases (never two rows for one call:
  // prohibition P3).
  if (providerConfig.type !== "ollama") {
    const outbound = JSON.stringify(messages.map((m) => ({ role: m.role, content: m.content })));
    try {
      const result = await ((): Promise<StreamingLLMResult> => {
        switch (providerConfig.type) {
          case "openai":
          case "openrouter":
            return streamOpenAI(messages, providerConfig, onToken, signal, tools as Tool[] | undefined, onThinking);
          case "anthropic":
            return streamAnthropic(messages, providerConfig, onToken, signal, tools, onThinking);
          case "gemini":
            return streamGemini(context, providerConfig, onToken, signal);
          default:
            throw new Error(
              providerConfig.type === "xiaomi" || providerConfig.type === "minimax"
                ? `Native handler for ${providerConfig.type} not yet implemented — install the OpenAI-compatible variant or wait for the handler follow-up task`
                : `Unsupported LLM provider: ${providerConfig.type}`,
            );
        }
      })();
      void recordProviderCall({
        destinationUrl: providerConfig.baseUrl,
        isCloudModel: false,
        ctx: ledgerCtx,
        model: providerConfig.model,
        statusCode: 200,
        // The transmitted prompt/context — masked + capped by the service.
        payload: truncateHead(maskPayload(outbound)),
      });
      return result;
    } catch (err: unknown) {
      void recordProviderCall({
        destinationUrl: providerConfig.baseUrl,
        ctx: ledgerCtx,
        model: providerConfig.model,
        payload: truncateHead(maskPayload(outbound)),
      });
      throw err;
    }
  }

  // Only the ollama case remains — the non-ollama cases returned inside the
  // dispatch wrapper above (one ledger row per call, prohibition P3).
  return streamOllama(messages, providerConfig, onToken, signal, tools as Tool[] | undefined, onThinking, ledgerCtx);
}