// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * CR-02 (271.1 code review) — quota hold settlement contract.
 *
 * Both ReAct loops must settle the cost hold exactly once and the token-wall
 * hold exactly once per run, carrying the run's real prompt/completion token
 * counts and the resolved provider model. A token-settle failure must be
 * fail-open (warn + continue; the TTL reaper is the backstop).
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("../../__tests__/helpers/mockPrisma");
  const { prisma } = createMockPrisma();
  const defaultAgentConfig = {
    workspaceId: "ws-hold",
    enabledSkills: JSON.stringify([]),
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
  (prisma as any).chatMessage = {
    create: jest.fn().mockResolvedValue({ id: "msg-id" }),
  };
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
    COLLECTOR_URL: "http://localhost:3210",
    COLLECTOR_SECRET: "test-collector-secret-for-unit-tests",
    LLM_PROVIDER: "ollama",
    OLLAMA_BASE_URL: "http://localhost:11434",
    OLLAMA_MODEL: "unit-model",
    AGENT_WALLCLOCK_TIMEOUT_MS: 600000,
    AGENT_MAX_TOTAL_TOKENS: 200000,
    AGENT_MAX_CONTEXT_BYTES: 500000,
    AGENT_MAX_TOOL_OUTPUT_LENGTH: 5000,
    AGENT_MAX_SKILL_EXECUTION_MS: 60000,
    AGENT_LOOP_DETECTION_WINDOW: 3,
  })),
}));

jest.mock("../../utils/logger", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../../services/licenseService", () => {
  const actual = jest.requireActual("../../services/licenseService");
  return {
    ...actual,
    isFeatureEnabled: jest.fn().mockReturnValue(false),
  };
});

jest.mock("../../services/templateService", () => ({
  resolveSystemPrompt: jest.fn().mockResolvedValue("You are a helpful assistant."),
  resolveSkills: jest.fn().mockResolvedValue([]),
  getTemplateForWorkspace: jest.fn().mockResolvedValue(null),
  seedTemplates: jest.fn(),
}));

jest.mock("../../services/providerService", () => ({
  resolveProviderConfig: jest.fn().mockResolvedValue(null),
  resolveProviderConfigStrict: jest.fn().mockResolvedValue(null),
  deriveCapabilities: jest.fn().mockReturnValue([]),
}));

jest.mock("../../services/modelPricingService", () => ({
  __esModule: true,
  getModelPricingForUser: jest.fn().mockResolvedValue(null),
  calculateCost: jest.fn().mockReturnValue(null),
}));

jest.mock("../../services/costQuotaService", () => ({
  __esModule: true,
  estimateTurnCents: jest.fn().mockResolvedValue(12),
  reserveUsageHold: jest.fn().mockResolvedValue({
    costHoldId: "cost-hold-1",
    tokenHoldId: "token-hold-1",
    estimateCents: 12,
  }),
  settleCostHold: jest.fn().mockResolvedValue(undefined),
  costToCents: jest.fn((cents: number) => cents),
  reserveCostQuota: jest.fn(),
}));

type StreamResult = {
  content: string;
  toolCall: { toolName: string; toolInput: Record<string, unknown> } | null;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  doneReason?: "stop" | "length" | "unload" | "load" | "error";
};
const streamLLMQueue: StreamResult[] = [];
const streamLLMMock = jest.fn((_ctx: any, _cfg: any, onToken: ((t: string) => void) | undefined, _signal: any) => {
  const result = streamLLMQueue.shift();
  if (!result) throw new Error("streamLLMMock: queue exhausted");
  if (onToken && result.content) onToken(result.content);
  return Promise.resolve(result);
});
jest.mock("../llmStreaming", () => {
  const actual = jest.requireActual("../llmStreaming");
  return {
    ...actual,
    streamLLM: (...args: any[]) => (streamLLMMock as any)(...args),
    parseToolCall: jest.fn(() => null),
  };
});

jest.mock("../builtinSkills", () => ({}));

jest.mock("../skills", () => ({
  __esModule: true,
  resolveSkillsForChat: jest.fn().mockResolvedValue([]),
}));

import { runAgent, runAgentStreaming } from "../orchestrator";
import { settleCostHold } from "../../services/costQuotaService";
import { logger } from "../../utils/logger";

const settledMock = settleCostHold as unknown as jest.Mock;
const warnMock = logger.warn as unknown as jest.Mock;

const params = {
  workspaceId: "ws-hold",
  userId: "u-hold",
  message: "hi",
  chatId: "c-hold",
  model: "unit-model",
};

function queueDirectAnswer() {
  streamLLMQueue.length = 0;
  streamLLMQueue.push({
    content: "Direct answer.",
    toolCall: null,
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
  });
}

function assertSingleCostAndTokenSettle() {
  expect(settledMock).toHaveBeenCalledTimes(2);
  const costCalls = settledMock.mock.calls.filter((call) => call[2]?.holdKind === "cost");
  const tokenCalls = settledMock.mock.calls.filter((call) => call[2]?.holdKind === "tokens");
  expect(costCalls).toHaveLength(1);
  expect(tokenCalls).toHaveLength(1);

  expect(costCalls[0][0]).toBe("cost-hold-1");
  expect(costCalls[0][1]).toBeNull();

  expect(tokenCalls[0][0]).toBe("token-hold-1");
  expect(tokenCalls[0][1]).toBeNull();
  expect(tokenCalls[0][2]).toEqual({
    holdKind: "tokens",
    tokensFallback: {
      promptTokens: 10,
      completionTokens: 5,
      model: "unit-model",
    },
  });
}

describe("CR-02: quota hold settlement (cost + token wall)", () => {
  beforeEach(() => {
    streamLLMMock.mockClear();
    settledMock.mockReset().mockResolvedValue(undefined);
    warnMock.mockClear();
    queueDirectAnswer();
  });

  it("runAgent settles the cost hold once and the token hold once", async () => {
    await runAgent(params);
    assertSingleCostAndTokenSettle();
  });

  it("runAgentStreaming settles the cost hold once and the token hold once", async () => {
    await runAgentStreaming(params, jest.fn(), jest.fn());
    assertSingleCostAndTokenSettle();
  });

  it("runAgent token-settle rejection warns and does not fail the run", async () => {
    settledMock.mockImplementation((holdId: string) =>
      holdId === "token-hold-1"
        ? Promise.reject(new Error("token settle boom"))
        : Promise.resolve(undefined),
    );

    await expect(runAgent(params)).resolves.toBeDefined();
    expect(warnMock).toHaveBeenCalledWith(
      expect.stringContaining("token-hold-1"),
    );
  });

  it("runAgentStreaming token-settle rejection warns and does not fail the run", async () => {
    settledMock.mockImplementation((holdId: string) =>
      holdId === "token-hold-1"
        ? Promise.reject(new Error("token settle boom"))
        : Promise.resolve(undefined),
    );

    await expect(runAgentStreaming(params, jest.fn(), jest.fn())).resolves.toBeDefined();
    expect(warnMock).toHaveBeenCalledWith(
      expect.stringContaining("token-hold-1"),
    );
  });
});
