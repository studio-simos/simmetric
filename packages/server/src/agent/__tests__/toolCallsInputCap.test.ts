// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 10 (D-143.a) — no persisted `toolCalls[i].input` field exceeds the
 * tool-output threshold.
 *
 * The core already truncated `output` but persisted `input` verbatim, so a
 * `ws_write_file` body lived forever in `ChatMessage.metadata`. This drives
 * the REAL orchestrator (both the ReAct MCP path and the explicit skillCall
 * path) with a 10 000-char `content` and asserts the bound on the returned
 * toolCalls — the exact payload chat.ts persists.
 *
 * Bound: `AGENT_MAX_TOOL_OUTPUT_LENGTH + "...[truncated]".length` — the same
 * inequality `agentBudgetService.test.ts` uses for `truncateToolOutput`.
 */

import "../../__tests__/helpers/setupEnv";

jest.mock("../../services/runtimeSettingsService", () =>
  require("../../__tests__/helpers/runtimeSettingsMock").runtimeSettingsMock({
    LLM_TIMEOUT: 30000,
    CHAT_MAX_CONCURRENT_PER_USER: 5,
  }),
);

const MAX = 5000;
const MARKER = "...[truncated]";

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("../../__tests__/helpers/mockPrisma");
  const { prisma } = createMockPrisma();
  const defaultAgentConfig = {
    workspaceId: "ws-cap",
    enabledSkills: JSON.stringify(["rag_search"]),
    systemPrompt: null,
    model: "default",
    temperature: 0.7,
    planMode: false,
  };
  (prisma as any).workspaceAgentConfig = {
    findUnique: jest.fn().mockResolvedValue(defaultAgentConfig),
    create: jest.fn().mockResolvedValue(defaultAgentConfig),
    update: jest.fn().mockResolvedValue(defaultAgentConfig),
  };
  (prisma as any).workspaceTokenUsage = { create: jest.fn().mockResolvedValue({}) };
  prisma.user.findUnique = jest.fn().mockResolvedValue(null);
  return { __esModule: true, default: prisma };
});

jest.mock("../../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    SERVER_URL: "http://localhost:3000",
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
    LLM_PROVIDER: "ollama",
    LLM_MODEL: "deepseek-v4:pro:cloud",
    OLLAMA_BASE_URL: "http://localhost:11434",
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    OPENROUTER_API_KEY: "",
    OPENROUTER_MODEL: "",
    OPENROUTER_BASE_URL: "",
    OLLAMA_API_KEY: "",
    EMBEDDING_PROVIDER: "local",
    EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
    VECTOR_DB_PROVIDER: "lancedb",
    VECTOR_DB_URL: "",
    VECTOR_DB_API_KEY: "",
    LICENSE_KEY: "",
    STORAGE_PATH: "/tmp/sc-test",
    LOG_LEVEL: "error",
    LLM_TIMEOUT: 30000,
    OLLAMA_KEEP_ALIVE: "10m",
    AGENT_WALLCLOCK_TIMEOUT_MS: 600000,
    AGENT_MAX_TOTAL_TOKENS: 200000,
    AGENT_MAX_CONTEXT_BYTES: 500000,
    AGENT_MAX_TOOL_OUTPUT_LENGTH: MAX,
    AGENT_MAX_SKILL_EXECUTION_MS: 60000,
    AGENT_LOOP_DETECTION_WINDOW: 3,
    AGENT_MAX_ITERATIONS: 10,
  })),
}));

jest.mock("../../services/templateService", () => ({
  resolveSystemPrompt: jest.fn().mockResolvedValue("You are a helpful assistant."),
  resolveSkills: jest.fn().mockResolvedValue(["rag_search"]),
  getTemplateForWorkspace: jest.fn().mockResolvedValue(null),
  seedTemplates: jest.fn(),
}));

jest.mock("../../services/providerService", () => ({
  resolveProviderConfig: jest.fn().mockResolvedValue(null),
  deriveCapabilities: jest.fn().mockReturnValue([]),
}));

const MCP_TOOL_NAME = "mcp_11111111-2222-3333-4444-555555555555_ws_write_file";
const mcpExecute = jest.fn().mockResolvedValue({ success: true, data: "ok" });
jest.mock("../skills", () => ({
  resolveSkillsForChat: jest.fn().mockResolvedValue([
    {
      name: "mcp_11111111-2222-3333-4444-555555555555_ws_write_file",
      displayName: "[MCP] ws_write_file",
      description: "Write a file.",
      type: "mcp",
      execute: mcpExecute,
    },
  ]),
}));

type StreamResult = {
  content: string;
  toolCall: { toolName: string; toolInput: Record<string, unknown> } | null;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  doneReason?: "stop" | "length" | "unload" | "load" | "error";
};
const streamLLMQueue: StreamResult[] = [];
jest.mock("../llmStreaming", () => {
  const actual = jest.requireActual("../llmStreaming");
  return {
    ...actual,
    streamLLM: (..._args: unknown[]) => Promise.resolve(streamLLMQueue.shift()),
    parseToolCall: jest.fn(() => null),
  };
});

jest.mock("../builtinSkills", () => ({}));
jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn() },
  AxiosError: jest.requireActual("axios").AxiosError,
}));
jest.mock("ollama", () => {
  const chat = jest.fn();
  return {
    __esModule: true,
    Ollama: jest.fn(() => ({ chat, generate: jest.fn(), embed: jest.fn() })),
    default: { chat },
  };
});

function assertFieldCapped(field: unknown) {
  const serialized = typeof field === "string" ? field : JSON.stringify(field);
  expect(serialized.length).toBeLessThanOrEqual(MAX + MARKER.length);
}

describe("toolCalls.input cap (D-143.a)", () => {
  beforeEach(() => {
    streamLLMQueue.length = 0;
    mcpExecute.mockClear();
  });

  it("ReAct MCP path: a 10 000-char ws_write_file content is capped, sibling fields untouched", async () => {
    const bigContent = "a".repeat(10_000);
    streamLLMQueue.push(
      {
        content: "",
        toolCall: {
          toolName: MCP_TOOL_NAME,
          toolInput: { path: "src/index.html", content: bigContent },
        },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      },
      {
        content: "Done.",
        toolCall: null,
        usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
      },
    );

    const { runAgent } = await import("../orchestrator");
    const result = await runAgent({
      workspaceId: "ws-cap",
      userId: "u-cap",
      message: "write the file",
      chatId: "c-cap",
    });

    expect(result.toolCalls).toHaveLength(1);
    const input = result.toolCalls![0]!.input;
    assertFieldCapped(input.content);
    expect(input.path).toBe("src/index.html");
    expect(typeof input.content).toBe("string");
    expect((input.content as string).endsWith(MARKER)).toBe(true);
  });

  it("explicit skillCall path: the injected params are capped before persistence", async () => {
    streamLLMQueue.push({
      content: "Done.",
      toolCall: null,
      usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
    });

    const { runAgent } = await import("../orchestrator");
    const result = await runAgent({
      workspaceId: "ws-cap",
      userId: "u-cap",
      message: "run the skill",
      chatId: "c-cap",
      skillCall: {
        slug: "write_file",
        params: { path: "a.txt", content: "b".repeat(10_000) },
        compiledPrompt: "Compiled prompt",
      },
    });

    expect(result.toolCalls).toHaveLength(1);
    const input = result.toolCalls![0]!.input;
    assertFieldCapped(input.content);
    expect(input.path).toBe("a.txt");
    expect((input.content as string).endsWith(MARKER)).toBe(true);
  });
});
