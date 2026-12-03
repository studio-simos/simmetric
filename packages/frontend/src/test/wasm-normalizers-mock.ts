// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Shared `vi.mock` factory for `@/lib/wasm-normalizers` in hook/component
 * suites. Those suites stub global `fetch` to answer API calls, so the real
 * loader cannot fetch the .wasm bytes there; this mock resolves `ok: true`
 * with normalizers that delegate to the real TS reference functions (the
 * production code path itself has no fallback — tests only need the wrapper
 * to succeed so the query wiring can be observed).
 *
 * Usage in a test file:
 *   vi.mock("@/lib/wasm-normalizers", () => wasmNormalizersMockModule());
 * (imported dynamically so the hoisted vi.mock can reference it)
 */
export async function wasmNormalizersMockModule() {
  const chat = await import("@/lib/chat-normalize");
  const tokens = await import("@/lib/chat-tokens-normalize");
  const dlpEval = await import("@/lib/dlp-eval-normalize");
  const dlpPattern = await import("@/lib/dlp-pattern-normalize");

  const normalizers = {
    normalizeChatList: chat.normalizeChatList,
    normalizeChatMessage: chat.normalizeChatMessage,
    normalizeChatMessages: chat.normalizeChatMessages,
    chatTimestamp: chat.chatTimestamp,
    normalizeChatTokens: tokens.normalizeChatTokens,
    normalizeTodayTokens: tokens.normalizeTodayTokens,
    normalizeDlpBackfill: dlpEval.normalizeDlpBackfill,
    normalizeDlpEvalResult: dlpEval.normalizeDlpEvalResult,
    normalizeDlpPattern: dlpPattern.normalizeDlpPattern,
    normalizeDlpPatterns: dlpPattern.normalizeDlpPatterns,
    normalizeDlpPatternEnvelope: dlpPattern.normalizeDlpPatternEnvelope,
    free() {},
  };

  return {
    WASM_LOAD_FAILED: "wasm-load-failed",
    isWasmLoadError: (error: unknown) =>
      error instanceof Error && error.message === "wasm-load-failed",
    getWasmNormalizers: async () => ({ ok: true as const, normalizers }),
  };
}
