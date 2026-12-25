// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * ollama-tools-400 (2026-10-13) — the chat path's tools gate + 400 recovery.
 *
 * REPRODUCED ROOT CAUSE: the orchestrator (5e291f06f) spreads native `tools`
 * for EVERY model when activeSkills > 0; Ollama rejects the WHOLE request
 * with HTTP 400 "registry.../qwen2.5vl:3b does not support tools" for models
 * without the `tools` capability (empirically: qwen2.5vl:3b capabilities =
 * ["completion","vision"]; chat WITH tools → 400, WITHOUT → 200). The old
 * 400 wrapper hid the real API error behind a (wrong) context-window hint.
 *
 * Contract under test (streamOllama):
 *   1. CAPABILITY GATE: tools reach the wire ONLY for models whose
 *      /api/show capabilities include "tools" (cached per baseUrl+model);
 *   2. DEGRADATION RETRY: an HTTP 400 "does not support tools" (the metadata
 *      gate missed / permissive default path) retries ONCE without tools —
 *      the prompt-prepend ReAct + parseToolCall L3 path covers skill calls;
 *   3. TRANSPARENCY: any other 400 keeps the message + the REAL API error.
 * Permissive default: a sick/unreachable /api/show never blocks the chat.
 */

import "./helpers/setupEnv";

jest.mock("../services/runtimeSettingsService", () =>
  require("./helpers/runtimeSettingsMock").runtimeSettingsMock({
    LLM_TIMEOUT: 5000,
  }),
);

jest.mock("../config/env", () => ({
  getEnv: jest.fn().mockReturnValue({
    LLM_PROVIDER: "ollama",
    LLM_MODEL: "gemma:latest",
    OLLAMA_BASE_URL: "http://ollama:11434",
    LLM_TIMEOUT: 5000,
    OLLAMA_KEEP_ALIVE: "10m",
  }),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

// getOllamaClient mocked at the service seam (NO wrapper binds — the wrapper
// itself is exercised by the baseline suites; this file tests the parser's
// gate/retry arms).
jest.mock("../services/ollamaClient", () => {
  const chat = jest.fn();
  return {
    __esModule: true,
    getOllamaClient: jest.fn(() => ({ chat })),
    __mockChat: chat,
  };
});
import { getOllamaClient } from "../services/ollamaClient";
import { streamOllama, resetToolCapabilityCacheForTests } from "../agent/llmStreaming/ollamaParser";
import type { ProviderConfig } from "@simmetric-chat/shared";

// chat mock lives inside the module factory — retrieve via require (TDZ-safe
// idiom from ollamaToolCalls.test.ts).
const chatMock = (require("../services/ollamaClient") as { __mockChat: jest.Mock })
  .__mockChat;

const providerConfig: ProviderConfig = {
  type: "ollama",
  baseUrl: "http://ollama:11434",
  model: "qwen2.5vl:3b",
  apiKey: null,
  temperature: 0.7,
  maxTokens: 8192,
  isLocal: true,
} as unknown as ProviderConfig;

const NO_TOKEN = (): void => undefined;

/** Fake streaming chat surface: yields chunks, supports stream.abort(). */
function fakeStream(parts: unknown[]) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const p of parts) yield p;
    },
    abort: jest.fn(),
  };
}

const doneChunk = {
  done: true,
  prompt_eval_count: 7,
  eval_count: 9,
  done_reason: "stop",
};

/** /api/show mock router over global.fetch. */
function mockShow(capabilities: string[] | null) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  global.fetch = jest.fn(async (_url: any, init?: any) => {
    const url = String(_url);
    if (url.endsWith("/api/show")) {
      if (capabilities === null) throw new Error("show unreachable");
      return {
        ok: true,
        json: async () => ({ model: "x", capabilities }),
      } as unknown as Response;
    }
    throw new Error("unexpected fetch in test: " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  jest.clearAllMocks();
  resetToolCapabilityCacheForTests();
});

describe("streamOllama tool-capability gate (ollama-tools-400)", () => {
  it("1a. drops the tools key for models WITHOUT the 'tools' capability (qwen2.5vl shape)", async () => {
    mockShow(["completion", "vision"]);
    chatMock.mockResolvedValueOnce(
      fakeStream([
        { message: { content: "Hello" } },
        doneChunk,
      ]),
    );
    const result = await streamOllama(
      [{ role: "user", content: "hi" }],
      providerConfig,
      NO_TOKEN,
      undefined,
      [{ type: "function", function: { name: "rag_search", description: "search", parameters: {} } }] as never,
    );
    expect(result.content).toBe("Hello");
    const request = chatMock.mock.calls[0][0] as { tools?: unknown };
    // The request must carry NO tools key at all (absent ≠ empty — edge pin).
    expect("tools" in request).toBe(false);
    // The gate queried /api/show exactly once.
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it("1b. KEEPS the tools key for models WITH the 'tools' capability", async () => {
    mockShow(["completion", "tools"]);
    chatMock.mockResolvedValueOnce(
      fakeStream([
        { message: { content: "ok" } },
        doneChunk,
      ]),
    );
    await streamOllama(
      [{ role: "user", content: "hi" }],
      providerConfig,
      NO_TOKEN,
      undefined,
      [{ type: "function", function: { name: "rag_search", description: "search", parameters: {} } }] as never,
    );
    const request = chatMock.mock.calls[0][0] as { tools?: unknown };
    expect(Array.isArray(request.tools)).toBe(true);
    expect((request.tools as unknown[]).length).toBe(1);
  });

  it("1c. permissive default: an unreachable /api/show does NOT block the tools path (chat still called)", async () => {
    mockShow(null); // /api/show throws
    chatMock.mockResolvedValueOnce(
      fakeStream([{ message: { content: "still-alive" } }, doneChunk]),
    );
    const result = await streamOllama(
      [{ role: "user", content: "hi" }],
      providerConfig,
      NO_TOKEN,
      undefined,
      [{ type: "function", function: { name: "rag_search", description: "search", parameters: {} } }] as never,
    );
    expect(result.content).toBe("still-alive");
    const request = chatMock.mock.calls[0][0] as { tools?: unknown };
    expect(Array.isArray(request.tools)).toBe(true);
  });

  it("2. HTTP 400 'does not support tools' retries ONCE without tools (degradation to ReAct L3)", async () => {
    // No /api/show mock: the permissive default passes tools through; the
    // wire-level 400 is the backstop being tested here.
    global.fetch = jest.fn() as unknown as typeof fetch;
    chatMock
      .mockRejectedValueOnce({
        name: "ResponseError",
        status_code: 400,
        message: 'registry.ollama.ai/library/qwen2.5vl:3b does not support tools',
      })
      .mockResolvedValueOnce(
        fakeStream([{ message: { content: "react-reply" } }, doneChunk]),
      );
    const result = await streamOllama(
      [{ role: "user", content: "hi" }],
      providerConfig,
      NO_TOKEN,
      undefined,
      [{ type: "function", function: { name: "rag_search", description: "search", parameters: {} } }] as never,
    );
    expect(result.content).toBe("react-reply");
    expect(chatMock).toHaveBeenCalledTimes(2);
    const firstRequest = chatMock.mock.calls[0][0] as { tools?: unknown };
    const retryRequest = chatMock.mock.calls[1][0] as { tools?: unknown };
    expect(Array.isArray(firstRequest.tools)).toBe(true);
    expect("tools" in retryRequest).toBe(false);
  });

  it("3. other HTTP 400s surface the REAL api error (no retry) — message keeps the num_ctx hint", async () => {
    global.fetch = jest.fn() as unknown as typeof fetch;
    chatMock.mockRejectedValueOnce({
      name: "ResponseError",
      status_code: 400,
      message: 'input length exceeds context window',
    });
    await expect(
      streamOllama(
        [{ role: "user", content: "hi" }],
        providerConfig,
        NO_TOKEN,
        undefined,
        [{ type: "function", function: { name: "rag_search", description: "search", parameters: {} } }] as never,
      ),
    ).rejects.toThrow(
      /rejected the request \(HTTP 400\).*API error: input length exceeds context window/,
    );
    expect(chatMock).toHaveBeenCalledTimes(1); // no retry on non-tools 400s
  });

  it("4. capability cache: the second turn for the same (baseUrl, model) skips /api/show", async () => {
    mockShow(["completion", "vision"]);
    chatMock.mockResolvedValue(fakeStream([{ message: { content: "x" } }, doneChunk]));
    const toolsArg = [{ type: "function", function: { name: "rag_search", description: "search", parameters: {} } }] as never;
    await streamOllama([{ role: "user", content: "a" }], providerConfig, NO_TOKEN, undefined, toolsArg);
    await streamOllama([{ role: "user", content: "b" }], providerConfig, NO_TOKEN, undefined, toolsArg);
    expect(chatMock).toHaveBeenCalledTimes(2);
    // Only the FIRST turn pays the /api/show round-trip; the gated model
    // drops the tools key on BOTH turns.
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const r1 = chatMock.mock.calls[0][0] as { tools?: unknown };
    const r2 = chatMock.mock.calls[1][0] as { tools?: unknown };
    expect("tools" in r1).toBe(false);
    expect("tools" in r2).toBe(false);
  });
});