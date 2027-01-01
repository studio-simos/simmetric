// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 10 (D-135.a / AGNT-05) — stopping generation aborts an in-flight tool.
 *
 * Calls the REAL `runAgentStreaming(params, onToken, onStatus, signal, …)` with
 * the positional AbortSignal (the one `chat.ts` passes 4th), against a REAL MCP
 * skill produced by `connectMCPServer` — only the MCP client's `callTool` is
 * faked. It records `{ headers, signal }` and stays pending until aborted.
 *
 * A test that merely asserts `params.signal` is set would not prove the chain;
 * this one observes the signal the transport actually received.
 */

import "../../__tests__/helpers/setupEnv";

jest.mock("../../services/runtimeSettingsService", () =>
  require("../../__tests__/helpers/runtimeSettingsMock").runtimeSettingsMock({
    LLM_TIMEOUT: 30000,
    CHAT_MAX_CONCURRENT_PER_USER: 5,
  }),
);

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("../../__tests__/helpers/mockPrisma");
  const { prisma } = createMockPrisma();
  const defaultAgentConfig = {
    workspaceId: "ws-abort",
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
  (prisma as any).mCPConnection.findUnique = jest.fn();
  prisma.user.findUnique = jest.fn().mockResolvedValue(null);
  return { __esModule: true, default: prisma };
});

jest.mock("@modelcontextprotocol/client", () => ({
  Client: jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    listTools: jest.fn().mockResolvedValue({
      tools: [
        { name: "ws_write_file", description: "Write a file", inputSchema: {} },
      ],
    }),
    close: jest.fn().mockResolvedValue(undefined),
    callTool: jest.fn(),
  })),
  SSEClientTransport: jest.fn().mockImplementation(() => ({ __kind: "sse" })),
  StreamableHTTPClientTransport: jest.fn().mockImplementation(() => ({ __kind: "streamable-http" })),
}));

const mockSkills: Array<{
  name: string;
  displayName: string;
  description: string;
  type: string;
  execute: (params: unknown) => Promise<unknown>;
}> = [];
jest.mock("../skills", () => ({
  registerSkill: jest.fn((def: (typeof mockSkills)[number]) => {
    mockSkills.push(def);
  }),
  unregisterSkillsForConnection: jest.fn(),
  resolveSkillsForChat: jest.fn(async () => mockSkills),
}));

const mockGetEnv = jest.fn();
jest.mock("../../config/env", () => ({
  getEnv: (...args: unknown[]) => mockGetEnv(...args),
}));

jest.mock("../../services/licenseService", () => ({
  initLicense: jest.fn(),
  getLicenseInfo: jest.fn(() => ({ tier: "community" })),
  isFeatureEnabled: jest.fn(() => false),
  getFeatureLimit: jest.fn(() => 1),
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
jest.mock("../../services/systemConfigService", () => ({ seedConfigDefaults: jest.fn() }));
jest.mock("../../services/ftsService", () => ({ initPostgreSQLFTS: jest.fn() }));
jest.mock("../../agent/mcpServer", () => ({ mountMCPServer: jest.fn() }));
jest.mock("../../services/oauthTokenLifecycle", () => ({
  decryptTokenBlob: jest.fn(),
  encryptTokenBlob: jest.fn(),
  refreshAccessToken: jest.fn(),
}));
jest.mock("../../services/oauthProviderRegistry", () => ({
  resolveProvider: jest.fn(),
  hasClientConfigured: jest.fn(),
  hasRowOAuthClientCredentials: jest.fn(() => false),
  resolveMcpClientCredentials: jest.fn(),
  resolveScopes: jest.fn(),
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

import { Client } from "@modelcontextprotocol/client";
import prisma from "../../utils/prisma";
import { connectMCPServer } from "../mcpClient";

const CONN_ID = "11111111-2222-3333-4444-555555555555";
const SECRET = "c".repeat(40);

function envFixture() {
  return {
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
    AGENT_MAX_TOOL_OUTPUT_LENGTH: 5000,
    AGENT_MAX_SKILL_EXECUTION_MS: 60000,
    AGENT_LOOP_DETECTION_WINDOW: 3,
    AGENT_MAX_ITERATIONS: 10,
    WEBSTUDIO_AGENT_CLAIM_SECRET: SECRET,
  };
}

describe("runAgentStreaming abort reaches callTool (AGNT-05)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSkills.length = 0;
    streamLLMQueue.length = 0;
    mockGetEnv.mockReturnValue(envFixture());
  });

  it("the positional signal is the one recorded by callTool, and it is aborted", async () => {
    (prisma.mCPConnection.findUnique as jest.Mock).mockResolvedValue({
      id: CONN_ID,
      name: "webstudio",
      url: "http://127.0.0.1:3000/api/webstudio/agent/mcp",
      transportType: "sse",
      authType: "static",
      enabled: true,
      headers: "{}",
      projectId: null,
      workspaceId: "ws-abort",
      organizationId: "org-abort",
      source: "plugin",
    });

    await connectMCPServer(CONN_ID);
    expect(mockSkills).toHaveLength(1);

    // The only fake: the transport call. It records the options and stays
    // pending until the abort signal fires (mirrors the SDK aborting the POST).
    let recordedOptions: {
      headers?: Record<string, string>;
      signal?: AbortSignal;
    } | null = null;
    let notifyCalled: (() => void) | null = null;
    const called = new Promise<void>((resolve) => {
      notifyCalled = resolve;
    });

    const clientInstance = (Client as jest.Mock).mock.results[0]!.value;
    (clientInstance.callTool as jest.Mock).mockImplementation(
      (_args: unknown, options: { headers?: Record<string, string>; signal?: AbortSignal }) => {
        // Phase 10: a stopped run sends a SECOND callTool carrying
        // `X-WS-Abort: 1` (no signal) so the plugin discards its task. It must
        // neither overwrite the tool call's recorded options nor stay pending.
        if (options?.headers?.["X-WS-Abort"] === "1") {
          return Promise.resolve({ content: [], isError: true });
        }
        recordedOptions = options;
        notifyCalled!();
        return new Promise((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        });
      },
    );

    streamLLMQueue.push(
      {
        content: "",
        toolCall: {
          toolName: `mcp_${CONN_ID}_ws_write_file`,
          toolInput: { path: "a.txt", content: "x" },
        },
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      },
      {
        content: "Stopped.",
        toolCall: null,
        usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
      },
    );

    const controller = new AbortController();
    const { runAgentStreaming } = await import("../orchestrator");
    const pending = runAgentStreaming(
      {
        workspaceId: "ws-abort",
        userId: "u-abort",
        message: "write the file",
        chatId: "c-abort",
      },
      () => {},
      () => {},
      controller.signal,
    );

    await called;
    expect(recordedOptions).not.toBeNull();

    controller.abort();
    await pending;

    // The transport saw exactly the positional signal, already aborted.
    expect(recordedOptions!.signal).toBe(controller.signal);
    expect(recordedOptions!.signal!.aborted).toBe(true);
    // And the per-call actor claim rode along for the plugin connection.
    expect(recordedOptions!.headers!["X-WS-Actor"]).toEqual(expect.any(String));
  });
});
