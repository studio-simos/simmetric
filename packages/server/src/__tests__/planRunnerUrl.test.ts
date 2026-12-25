// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 258 (PROV-05, D-04) — the two plan-mode outbound URLs.
 *
 * `planRunner.generatePlan` is the only path that reaches `callLLM` with a
 * non-streaming provider call. Before this plan the OpenAI arm appended
 * `/v1/chat/completions` to the stored base without stripping an existing
 * `/v1`, so the real OpenCode preset (`…/inference/openai/v1`) asked for
 * `/v1/v1/chat/completions` (404) and plan mode silently degraded to direct
 * execution. These cases pin the URL through `buildProviderUrl`.
 *
 * axios is mocked (air-gap safe, RESEARCH Pitfall 8): no DNS, no outbound
 * request. `parseToolCall` is mocked because `planRunner` re-imports the
 * streaming facade; the assertion here is on the URL only.
 */
import "./helpers/setupEnv";

jest.mock("../services/runtimeSettingsService", () =>
  require("./helpers/runtimeSettingsMock").runtimeSettingsMock({
    LLM_TIMEOUT: 30000,
  }),
);

jest.mock("../config/env", () => ({
  __esModule: true,
  getEnv: jest.fn(() => ({
    LLM_TIMEOUT: 30000,
    OLLAMA_KEEP_ALIVE: "10m",
  })),
}));

jest.mock("../utils/logger", () => ({
  __esModule: true,
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../services/ollamaClient", () => ({
  __esModule: true,
  getOllamaClient: jest.fn(),
}));

// planRunner imports `parseToolCall` from the streaming facade; mocking it
// keeps this suite to the URL contract (no parser/provider-service graph).
jest.mock("../agent/llmStreaming", () => ({
  __esModule: true,
  parseToolCall: jest.fn(() => null),
}));

const mockAxiosPost = jest.fn();
jest.mock("axios", () => ({
  __esModule: true,
  default: { post: mockAxiosPost },
  AxiosError: jest.requireActual("axios").AxiosError,
}));

import type { ProviderConfig } from "@simmetric-chat/shared";

const { generatePlan } = jest.requireActual("../agent/planRunner") as {
  generatePlan: (
    message: string,
    history: never[],
    skills: never[],
    providerConfig: ProviderConfig,
  ) => Promise<{ goal: string; steps: unknown[] } | null>;
};

const SAMPLE_PLAN = {
  goal: "Find the retention policy",
  steps: [{ step: 1, action: "Search the knowledge base", tool: "rag_search" }],
};

function baseConfig(overrides: Partial<ProviderConfig>): ProviderConfig {
  return {
    type: "openai",
    baseUrl: "https://api.openai.com",
    apiKey: "sk-test",
    model: "test-model",
    temperature: 0.2,
    ...overrides,
  };
}

describe("planRunner outbound URLs (PROV-05, D-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("OpenCode base ending in /v1 → a single /v1/chat/completions", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        choices: [{ message: { content: JSON.stringify(SAMPLE_PLAN) } }],
        usage: {},
      },
    });

    const plan = await generatePlan(
      "Plan my task",
      [],
      [],
      baseConfig({ type: "openai", baseUrl: "https://opencode.ai/inference/openai/v1" }),
    );

    expect(plan).toEqual(SAMPLE_PLAN);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(mockAxiosPost.mock.calls[0]![0]).toBe(
      "https://opencode.ai/inference/openai/v1/chat/completions",
    );
  });

  it("Anthropic base ending in /v1 → a single /v1/messages", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { content: [{ text: JSON.stringify(SAMPLE_PLAN) }], usage: {} },
    });

    const plan = await generatePlan(
      "Plan my task",
      [],
      [],
      baseConfig({ type: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: "an-key" }),
    );

    expect(plan).toEqual(SAMPLE_PLAN);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(mockAxiosPost.mock.calls[0]![0]).toBe("https://api.anthropic.com/v1/messages");
  });

  it("base without a version → the protocol default is added once", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        choices: [{ message: { content: JSON.stringify(SAMPLE_PLAN) } }],
        usage: {},
      },
    });

    await generatePlan(
      "Plan my task",
      [],
      [],
      baseConfig({ type: "openai", baseUrl: "https://api.example.com" }),
    );

    expect(mockAxiosPost.mock.calls[0]![0]).toBe(
      "https://api.example.com/v1/chat/completions",
    );
  });

  // todo 2026-11-29 (258 WR-05): a generic provider on the Gemini protocol —
  // or a native Gemini row — reaches plan mode with `type: "gemini"` and used
  // to fall into the default arm ("Unsupported LLM provider"), so planning
  // failed twice and degraded to direct execution in silence.
  it("Gemini → /v1beta/models/<model>:generateContent with the x-goog-api-key header", async () => {
    mockAxiosPost.mockResolvedValue({
      data: {
        candidates: [{ content: { parts: [{ text: JSON.stringify(SAMPLE_PLAN) }] } }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 5 },
      },
    });

    const plan = await generatePlan(
      "Plan my task",
      [],
      [],
      baseConfig({
        type: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "goog-key",
        model: "gemini-2.0-flash",
      }),
    );

    expect(plan).toEqual(SAMPLE_PLAN);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    expect(mockAxiosPost.mock.calls[0]![0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent",
    );
    const opts = mockAxiosPost.mock.calls[0]![2] as {
      headers: Record<string, string>;
    };
    expect(opts.headers["x-goog-api-key"]).toBe("goog-key");
    expect(opts.headers.Authorization).toBeUndefined();
  });
});
