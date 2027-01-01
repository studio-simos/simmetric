// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Turn model-chain tests — Phase 272 (FIX-02, D-04/D-05).
 *
 * Covers the shared `resolveTurnProviderConfig` chain (explicit request →
 * workspace default → global default → env fallback), sentinel
 * normalization (`""` / `"default"`), strict vs lenient explicit selections,
 * and that both `runAgent` and `runAgentStreaming` delegate to the chain.
 */
import "./helpers/setupEnv";

jest.mock("../services/runtimeSettingsService", () =>
  require("./helpers/runtimeSettingsMock").runtimeSettingsMock({
    LLM_TIMEOUT: 5000,
    CHAT_MAX_CONCURRENT_PER_USER: 5,
    OPENROUTER_BASE_URL: "https://openrouter.test/api",
    OPENROUTER_MODEL: "openrouter-runtime-model",
  }),
);

jest.mock("../utils/prisma", () => {
  return {
    __esModule: true,
    default: {
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      workspaceAgentConfig: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "test-config-id",
          workspaceId: "test-ws-id",
          systemPrompt: "You are a helpful assistant.",
          enabledSkills: JSON.stringify([]),
          model: "",
          temperature: 0.7,
        }),
      },
      chatMessage: {
        create: jest.fn().mockResolvedValue({ id: "msg-id" }),
      },
      workspaceTokenUsage: {
        create: jest.fn().mockResolvedValue({}),
      },
    },
  };
});

jest.mock("../services/templateService", () => ({
  resolveSystemPrompt: jest.fn().mockResolvedValue("You are a helpful assistant."),
  resolveSkills: jest.fn().mockImplementation((_workspaceId: string, names: string[]) => Promise.resolve(names)),
  getTemplateForWorkspace: jest.fn().mockResolvedValue(null),
}));

jest.mock("../agent/skills", () => ({
  getSkillsForWorkspace: jest.fn().mockReturnValue([]),
  resolveSkillsForChat: jest.fn().mockResolvedValue([]),
  AgentSkillDefinition: undefined,
  SkillResult: undefined,
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn().mockReturnValue({
    LLM_PROVIDER: "ollama",
    LLM_MODEL: "env-model:latest",
    OLLAMA_BASE_URL: "http://ollama:11434",
    OPENAI_API_KEY: "",
    ANTHROPIC_API_KEY: "",
    LLM_API_KEY: "",
    LLM_TIMEOUT: 5000,
    AGENT_WALLCLOCK_TIMEOUT_MS: 5000,
    AGENT_MAX_TOTAL_TOKENS: 1000,
    AGENT_MAX_CONTEXT_BYTES: 500000,
    AGENT_MAX_TOOL_OUTPUT_LENGTH: 5000,
    AGENT_MAX_SKILL_EXECUTION_MS: 1000,
    AGENT_LOOP_DETECTION_WINDOW: 3,
    CHAT_MAX_CONCURRENT_PER_USER: 5,
  }),
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    error: jest.fn(),
    warn: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/providerService", () => ({
  resolveProviderConfig: jest.fn(),
  resolveProviderConfigStrict: jest.fn(),
  deriveCapabilities: jest.fn().mockReturnValue([]),
}));

jest.mock("../agent/llmStreaming", () => ({
  parseToolCall: jest.fn().mockReturnValue(null),
  streamLLM: jest.fn().mockResolvedValue({
    content: "ok",
    toolCall: null,
    usage: { promptTokens: 1, completionTokens: 2 },
  }),
  buildOllamaTools: jest.fn(() => []),
  buildProviderTools: jest.fn(() => []),
}));

jest.mock("axios", () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));

import type { ProviderConfig } from "@simmetric-chat/shared";
import type { getEnv } from "../config/env";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { streamLLM } from "../agent/llmStreaming";
import {
  normalizeModelSelection,
  resolveTurnProviderConfig,
} from "../agent/modelChain";
import { buildFallbackConfig } from "../agent/modelFallback";
import { runAgent, runAgentStreaming } from "../agent/orchestrator";
import {
  resolveProviderConfig,
  resolveProviderConfigStrict,
} from "../services/providerService";

const resolveMock = resolveProviderConfig as jest.Mock;
const strictMock = resolveProviderConfigStrict as jest.Mock;
const streamLLMMock = streamLLM as jest.Mock;
const loggerWarn = logger.warn as jest.Mock;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const prismaMock = prisma as any;

type Env = ReturnType<typeof getEnv>;

const TEST_ENV = {
  LLM_PROVIDER: "openai",
  LLM_MODEL: "env-model:latest",
  OLLAMA_BASE_URL: "http://ollama:11434",
} as unknown as Env;

function makeConfig(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    providerId: "prov-default",
    type: "ollama",
    baseUrl: "http://ollama:11434",
    apiKey: null,
    model: "global-model",
    displayName: null,
    temperature: 0.7,
    isLocal: true,
    nativeToolsReliable: false,
    ...overrides,
  };
}

describe("normalizeModelSelection", () => {
  it("treats null, undefined, empty and 'default' (trimmed) as absent", () => {
    expect(normalizeModelSelection(undefined)).toBeUndefined();
    expect(normalizeModelSelection(null)).toBeUndefined();
    expect(normalizeModelSelection("")).toBeUndefined();
    expect(normalizeModelSelection("   ")).toBeUndefined();
    expect(normalizeModelSelection("default")).toBeUndefined();
    expect(normalizeModelSelection("  default  ")).toBeUndefined();
  });

  it("trims and returns concrete selections", () => {
    expect(normalizeModelSelection("  gpt-4  ")).toBe("gpt-4");
    expect(normalizeModelSelection("gemma4:latest")).toBe("gemma4:latest");
  });
});

describe("resolveTurnProviderConfig — chain order", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resolveMock.mockReset();
    strictMock.mockReset();
    resolveMock.mockResolvedValue(null);
    strictMock.mockResolvedValue({ config: null });
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.workspaceAgentConfig.findUnique.mockResolvedValue(null);
    prismaMock.workspaceAgentConfig.create.mockResolvedValue({
      id: "cfg",
      workspaceId: "ws",
      systemPrompt: "sys",
      enabledSkills: "[]",
      model: "",
      temperature: 0.7,
    });
    streamLLMMock.mockResolvedValue({
      content: "ok",
      toolCall: null,
      usage: { promptTokens: 1, completionTokens: 2 },
    });
  });

  it("applies the workspace default under strict resolution when the request carries no selection", async () => {
    resolveMock.mockResolvedValueOnce(
      makeConfig({ providerId: "ws-prov", model: "workspace-model" }),
    );

    const result = await resolveTurnProviderConfig({
      providerId: "",
      model: "",
      agentConfig: { providerId: "ws-prov", model: "workspace-model" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
      temperature: 0.5,
    });

    expect(result.missingExplicitModel).toBeUndefined();
    expect(result.config?.model).toBe("workspace-model");
    expect(result.config?.temperature).toBe(0.5);
    expect(strictMock).not.toHaveBeenCalled();
    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(resolveMock).toHaveBeenCalledWith("ws-prov", "workspace-model", "user-1");
  });

  it("passes workspace providerId and model separately to the resolver", async () => {
    resolveMock.mockResolvedValueOnce(
      makeConfig({ providerId: "ws-prov", model: "ws-model" }),
    );

    await resolveTurnProviderConfig({
      agentConfig: { providerId: "  ws-prov  ", model: " ws-model " },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(resolveMock).toHaveBeenCalledWith("ws-prov", "ws-model", "user-1");
  });

  it("resolves a workspace default pinned only by model across providers (WR-06)", async () => {
    resolveMock.mockResolvedValueOnce(
      makeConfig({ providerId: "other-prov", model: "ws-model" }),
    );

    const result = await resolveTurnProviderConfig({
      agentConfig: { model: "ws-model" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("ws-model");
    expect(result.config?.providerId).toBe("other-prov");
    expect(resolveMock).toHaveBeenCalledWith(undefined, "ws-model", "user-1");
  });

  it("explicit request wins over the workspace default", async () => {
    strictMock.mockResolvedValueOnce({
      config: makeConfig({ providerId: "explicit-prov", model: "explicit-model" }),
    });

    const result = await resolveTurnProviderConfig({
      providerId: "explicit-prov",
      model: "explicit-model",
      agentConfig: { providerId: "ws-prov", model: "ws-model" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("explicit-model");
    expect(strictMock).toHaveBeenCalledWith("explicit-prov", "explicit-model", "user-1");
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("strict explicit missing model returns missingExplicitModel without falling back", async () => {
    strictMock.mockResolvedValueOnce({ config: null });

    const result = await resolveTurnProviderConfig({
      model: "ghost-model",
      agentConfig: { model: "ws-model" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config).toBeNull();
    expect(result.missingExplicitModel).toBe("ghost-model");
    expect(resolveMock).not.toHaveBeenCalled();
  });

  it("lenient explicit selection keeps the degrade chain (no missingExplicitModel)", async () => {
    resolveMock.mockResolvedValueOnce(
      makeConfig({ model: "degraded-model", degradedFrom: "ghost-model" }),
    );

    const result = await resolveTurnProviderConfig({
      model: "ghost-model",
      principalUserId: "user-1",
      strictModelResolution: false,
      env: TEST_ENV,
    });

    expect(result.missingExplicitModel).toBeUndefined();
    expect(result.config?.model).toBe("degraded-model");
    expect(resolveMock).toHaveBeenCalledWith(undefined, "ghost-model", "user-1");
    expect(strictMock).not.toHaveBeenCalled();
  });

  it("a providerId-only request resolves that provider's default model", async () => {
    resolveMock.mockResolvedValueOnce(
      makeConfig({ providerId: "prov-2", model: "prov-default-model" }),
    );

    const result = await resolveTurnProviderConfig({
      providerId: "prov-2",
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("prov-default-model");
    expect(resolveMock).toHaveBeenCalledWith("prov-2", undefined, "user-1");
    expect(strictMock).not.toHaveBeenCalled();
  });

  it("no request or workspace selection falls to the global default", async () => {
    resolveMock.mockResolvedValueOnce(
      makeConfig({ providerId: "global-prov", model: "global-model" }),
    );

    const result = await resolveTurnProviderConfig({
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("global-model");
    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(resolveMock).toHaveBeenCalledWith(undefined, undefined, "user-1");
  });

  it("a broken (null) workspace default logs a warning and falls to the global default", async () => {
    resolveMock
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeConfig({ model: "global-model" }));

    const result = await resolveTurnProviderConfig({
      agentConfig: { providerId: "dead-prov", model: "dead-model" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("global-model");
    expect(result.missingExplicitModel).toBeUndefined();
    expect(resolveMock).toHaveBeenNthCalledWith(1, "dead-prov", "dead-model", "user-1");
    expect(resolveMock).toHaveBeenNthCalledWith(2, undefined, undefined, "user-1");
    expect(loggerWarn).toHaveBeenCalledWith(
      expect.stringContaining("Workspace default"),
    );
  });

  it("a degraded workspace default is treated as unavailable and falls to the global default", async () => {
    resolveMock
      .mockResolvedValueOnce(
        makeConfig({ model: "substituted-model", degradedFrom: "ws-model" }),
      )
      .mockResolvedValueOnce(makeConfig({ model: "global-model" }));

    const result = await resolveTurnProviderConfig({
      agentConfig: { providerId: "ws-prov", model: "ws-model" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("global-model");
    expect(loggerWarn).toHaveBeenCalled();
  });

  it("no DB provider falls to env with env.LLM_MODEL (not gemma4:latest)", async () => {
    resolveMock.mockResolvedValue(null);

    const result = await resolveTurnProviderConfig({
      model: "",
      agentConfig: { providerId: null, model: "" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("env-model:latest");
    expect(result.config?.model).not.toBe("gemma4:latest");
    expect(result.config?.type).toBe("openai");
  });

  it("env fallback threads runtimeSettingsService OpenRouter overrides with the real env defaults in place (Phase 282 CFG-03)", async () => {
    resolveMock.mockResolvedValue(null);
    // Real schema defaults, NOT blanked out: OLLAMA_BASE_URL and LLM_MODEL are
    // always truthy in production and used to shadow the OpenRouter branch.
    const openrouterEnv = {
      LLM_PROVIDER: "openrouter",
      LLM_MODEL: "gemma4:latest",
      OLLAMA_BASE_URL: "http://ollama:11434",
      OPENROUTER_BASE_URL: "https://openrouter.ai/api",
      OPENROUTER_API_KEY: "sk-or-test",
    } as unknown as Env;

    const result = await resolveTurnProviderConfig({
      model: "",
      agentConfig: { providerId: null, model: "" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: openrouterEnv,
    });

    expect(result.config?.type).toBe("openrouter");
    expect(result.config?.baseUrl).toBe("https://openrouter.test/api");
    expect(result.config?.model).toBe("openrouter-runtime-model");
    expect(result.config?.model).not.toBe("gemma4:latest");
    expect(result.config?.baseUrl).not.toBe("http://ollama:11434");
    expect(result.config?.apiKey).toBe("sk-or-test");
  });

  it("env fallback never receives an unresolved workspace model", async () => {
    resolveMock.mockResolvedValue(null);

    const result = await resolveTurnProviderConfig({
      agentConfig: { providerId: "ws-prov", model: "ws-model" },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("env-model:latest");
    expect(result.config?.model).not.toBe("ws-model");
  });

  it("empty-string and 'default' sentinels are ignored for request and workspace selections", async () => {
    resolveMock.mockResolvedValueOnce(makeConfig({ model: "global-model" }));

    const result = await resolveTurnProviderConfig({
      providerId: "default",
      model: "",
      agentConfig: { providerId: " default ", model: "   " },
      principalUserId: "user-1",
      strictModelResolution: true,
      env: TEST_ENV,
    });

    expect(result.config?.model).toBe("global-model");
    expect(strictMock).not.toHaveBeenCalled();
    expect(resolveMock).toHaveBeenCalledTimes(1);
    expect(resolveMock).toHaveBeenCalledWith(undefined, undefined, "user-1");
  });
});

describe("buildFallbackConfig — provider-first resolution (CR-02)", () => {
  const baseEnv = {
    LLM_PROVIDER: "ollama",
    LLM_MODEL: "gemma4:latest",
    OLLAMA_BASE_URL: "http://ollama:11434",
    OPENROUTER_BASE_URL: "https://openrouter.ai/api",
    OPENROUTER_API_KEY: "sk-or",
    OPENAI_API_KEY: "sk-openai",
    ANTHROPIC_API_KEY: "sk-ant",
    OLLAMA_API_KEY: "sk-ollama",
  } as unknown as Env;

  it("openrouter uses override/env URL and model even with the always-truthy Ollama/LLM defaults set", () => {
    const openrouterEnv = {
      ...baseEnv,
      LLM_PROVIDER: "openrouter",
      OPENROUTER_MODEL: "env/or-model",
    } as unknown as Env;

    const withOverride = buildFallbackConfig(openrouterEnv, "", 0.7, {
      openrouterBaseUrl: "https://override.example/api",
      openrouterModel: "override/model",
    });
    expect(withOverride.type).toBe("openrouter");
    expect(withOverride.baseUrl).toBe("https://override.example/api");
    expect(withOverride.model).toBe("override/model");
    expect(withOverride.apiKey).toBe("sk-or");

    const envOnly = buildFallbackConfig(openrouterEnv, "", 0.7);
    expect(envOnly.baseUrl).toBe("https://openrouter.ai/api");
    expect(envOnly.model).toBe("env/or-model");
    expect(envOnly.apiKey).toBe("sk-or");
  });

  it("openai/anthropic keep their own baseUrl and API key (never the Ollama URL)", () => {
    const openai = buildFallbackConfig(
      { ...baseEnv, LLM_PROVIDER: "openai" } as unknown as Env,
      "",
      0.7,
    );
    expect(openai.baseUrl).toBe("https://api.openai.com");
    expect(openai.apiKey).toBe("sk-openai");

    const anthropic = buildFallbackConfig(
      { ...baseEnv, LLM_PROVIDER: "anthropic" } as unknown as Env,
      "",
      0.7,
    );
    expect(anthropic.baseUrl).toBe("https://api.anthropic.com");
    expect(anthropic.apiKey).toBe("sk-ant");
  });

  it("ollama keeps OLLAMA_BASE_URL and falls back to the Ollama default when empty", () => {
    const withUrl = buildFallbackConfig(
      { ...baseEnv, LLM_PROVIDER: "ollama" } as unknown as Env,
      "",
      0.7,
    );
    expect(withUrl.baseUrl).toBe("http://ollama:11434");

    const empty = buildFallbackConfig(
      { ...baseEnv, LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: "" } as unknown as Env,
      "",
      0.7,
    );
    expect(empty.baseUrl).toBe("http://ollama:11434");
  });

  it("marks -cloud tag models as cloud (isLocal false) and plain local models as local", () => {
    const cloud = buildFallbackConfig(
      { ...baseEnv, LLM_PROVIDER: "ollama" } as unknown as Env,
      "deepseek-v4.1-flash:1017-cloud",
      0.7,
    );
    expect(cloud.isLocal).toBe(false);

    const local = buildFallbackConfig(
      { ...baseEnv, LLM_PROVIDER: "ollama" } as unknown as Env,
      "qwen2.5:7b",
      0.7,
    );
    expect(local.isLocal).toBe(true);
  });
});

describe("orchestrator delegates to the shared model chain", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resolveMock.mockReset();
    strictMock.mockReset();
    resolveMock.mockResolvedValue(null);
    strictMock.mockResolvedValue({ config: null });
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.workspaceAgentConfig.findUnique.mockResolvedValue({
      id: "cfg",
      workspaceId: "test-ws-id",
      systemPrompt: "sys",
      enabledSkills: "[]",
      constraints: "{}",
      model: "workspace-model",
      providerId: "ws-prov",
      temperature: 0.4,
    });
    prismaMock.workspaceTokenUsage.create.mockResolvedValue({});
    prismaMock.chatMessage.create.mockResolvedValue({ id: "msg" });
    streamLLMMock.mockResolvedValue({
      content: "ok",
      toolCall: null,
      usage: { promptTokens: 1, completionTokens: 2 },
    });
  });

  it("runAgent throws ModelNotAvailableError for an explicit missing model under strict resolution", async () => {
    strictMock.mockResolvedValue({ config: null });

    await expect(
      runAgent({
        workspaceId: "test-ws-id",
        userId: "test-user-id",
        message: "hi",
        chatId: "test-chat-id",
        model: "ghost-model",
        strictModelResolution: true,
      }),
    ).rejects.toThrow(/ghost-model/);

    expect(strictMock).toHaveBeenCalledWith(undefined, "ghost-model", "test-user-id");
    expect(streamLLMMock).not.toHaveBeenCalled();
  });

  it("runAgentStreaming throws ModelNotAvailableError for an explicit missing model under strict resolution", async () => {
    strictMock.mockResolvedValue({ config: null });

    await expect(
      runAgentStreaming(
        {
          workspaceId: "test-ws-id",
          userId: "test-user-id",
          message: "hi",
          chatId: "test-chat-id",
          model: "ghost-model",
          strictModelResolution: true,
        },
        jest.fn(),
        jest.fn(),
        undefined,
      ),
    ).rejects.toThrow(/ghost-model/);

    expect(strictMock).toHaveBeenCalledWith(undefined, "ghost-model", "test-user-id");
    expect(streamLLMMock).not.toHaveBeenCalled();
  });

  it("runAgent applies the workspace default under strict resolution", async () => {
    resolveMock.mockResolvedValue(
      makeConfig({ providerId: "ws-prov", model: "workspace-model" }),
    );

    await runAgent({
      workspaceId: "test-ws-id",
      userId: "test-user-id",
      message: "hi",
      chatId: "test-chat-id",
      strictModelResolution: true,
    });

    expect(resolveMock).toHaveBeenCalledWith("ws-prov", "workspace-model", "test-user-id");
    expect(streamLLMMock).toHaveBeenCalled();
    const passedConfig = streamLLMMock.mock.calls[0]![1] as ProviderConfig;
    expect(passedConfig.model).toBe("workspace-model");
    expect(passedConfig.temperature).toBe(0.4);
  });

  it("runAgentStreaming applies the workspace default under strict resolution", async () => {
    resolveMock.mockResolvedValue(
      makeConfig({ providerId: "ws-prov", model: "workspace-model" }),
    );

    await runAgentStreaming(
      {
        workspaceId: "test-ws-id",
        userId: "test-user-id",
        message: "hi",
        chatId: "test-chat-id",
        strictModelResolution: true,
      },
      jest.fn(),
      jest.fn(),
      undefined,
    );

    expect(resolveMock).toHaveBeenCalledWith("ws-prov", "workspace-model", "test-user-id");
    expect(streamLLMMock).toHaveBeenCalled();
    const passedConfig = streamLLMMock.mock.calls[0]![1] as ProviderConfig;
    expect(passedConfig.model).toBe("workspace-model");
    expect(passedConfig.temperature).toBe(0.4);
  });

  it("runAgent falls to env.LLM_MODEL when no provider resolves", async () => {
    prismaMock.workspaceAgentConfig.findUnique.mockResolvedValue({
      id: "cfg",
      workspaceId: "test-ws-id",
      systemPrompt: "sys",
      enabledSkills: "[]",
      constraints: "{}",
      model: "",
      providerId: null,
      temperature: 0.7,
    });
    resolveMock.mockResolvedValue(null);

    await runAgent({
      workspaceId: "test-ws-id",
      userId: "test-user-id",
      message: "hi",
      chatId: "test-chat-id",
      strictModelResolution: true,
    });

    const passedConfig = streamLLMMock.mock.calls[0]![1] as ProviderConfig;
    expect(passedConfig.model).toBe("env-model:latest");
  });
});
