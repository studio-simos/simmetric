// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Gemini native-protocol request helpers — ONE definition shared by every
 * transport that speaks Google's Generative Language API: the non-streaming
 * call in `providerService`, the streaming parser, and the plan runner.
 *
 * Kept in a dependency-light module (shared types only) so the planning phase
 * can reuse it without pulling the provider service graph into `planRunner`
 * (todo 2026-11-29 — 258 WR-05).
 */
import type { ProviderConfig } from "@simmetric-chat/shared";

/** The unified chat message shape the planner and provider service pass in. */
export interface LLMMessage {
  role: string;
  content: string;
}

/**
 * Build the Gemini REST request body from the unified `LLMMessage[]` array.
 * Gemini diverges from OpenAI/Anthropic: the system prompt lives in a separate
 * `systemInstruction` field (not as the first message), and the assistant role
 * is named `"model"`. Multi-part text parts are merged at extraction time.
 */
export function buildGeminiRequestBody(
  messages: LLMMessage[],
  providerConfig: Pick<ProviderConfig, "maxTokens" | "temperature">,
): Record<string, unknown> {
  const systemMessage = messages.find((m) => m.role === "system")?.content;
  const contents = messages
    .filter((m) => m.role !== "system")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts: [{ text: m.content }],
    }));

  const body: Record<string, unknown> = { contents };
  if (systemMessage) {
    body.systemInstruction = { parts: [{ text: systemMessage }] };
  }
  const generationConfig: Record<string, unknown> = {};
  if (providerConfig.maxTokens) {
    generationConfig.maxOutputTokens = providerConfig.maxTokens;
  }
  if (typeof providerConfig.temperature === "number") {
    generationConfig.temperature = providerConfig.temperature;
  }
  if (Object.keys(generationConfig).length > 0) {
    body.generationConfig = generationConfig;
  }
  return body;
}

/**
 * Extract the concatenated text from a Gemini `generateContent` /
 * `streamGenerateContent` response object. Gemini may split the answer across
 * multiple `parts` within `candidates[0].content`.
 */
export function extractGeminiText(data: unknown): string {
  const candidate = (data as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> })
    ?.candidates?.[0];
  const parts = candidate?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts
    .map((p) => (typeof p?.text === "string" ? p.text : ""))
    .join("");
}
