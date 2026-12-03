// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * quick 261015-ojr, quick 261026-ns6 (TB-03 part 3) — the CHAT-VISIBLE cost
 * equals the CHARGED cost.
 *
 * Pins the single-stamp contract (D-2): the orchestrator awaits the resolved
 * `billing-stamp` stamper ONCE in the finalizer and feeds the SAME frozen
 * billed value to BOTH the ledger row AND the run result (`cost.billedCost`)
 * — the chat UI displays exactly the number the ledger charged the acting
 * principal.
 *
 * Since TB-03 part 3 the stamping provider is the PLUGIN. Arms: flag ON with NO
 * registered stamper (no billedCost anywhere, the core config never read — the
 * deliberate licensed-without-plugin contract), flag OFF (unchanged), pricing
 * N/A (cost null → no badge server-side), a registered stamper winning on both
 * seams, and a throwing stamper degrading to NO stamp while the ledger write
 * still happens.
 *
 * The markup FORMULA itself is pinned in saasMarkup.test.ts (single source);
 * this suite pins the ORCHESTRATOR wiring only. Mock prisma per the
 * unit-suite discipline — NO live DB.
 */
// @ts-nocheck — test file; AGENTS.md permits @ts-nocheck in __tests__/.

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("../../__tests__/helpers/mockPrisma");
  const { prisma } = createMockPrisma();
  const defaultAgentConfig = {
    workspaceId: "ws-billed",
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
  (prisma as any).saasMarkupConfig = {
    findUnique: jest.fn().mockResolvedValue({
      id: "singleton",
      markupPercent: new (require("@prisma/client").Prisma.Decimal)("100"),
      fixedFeePerRequest: new (require("@prisma/client").Prisma.Decimal)("0.001"),
    }),
    upsert: jest.fn(),
  };
  prisma.user.findUnique = jest.fn().mockResolvedValue(null);
  return { __esModule: true, default: prisma };
});

jest.mock("../../services/licenseService", () => {
  const actual = jest.requireActual("../../services/licenseService");
  return {
    ...actual,
    // The saas_pricing_markup flag resolves true, but since TB-03 part 3 the
    // core no longer reads it to stamp: with no registered stamper the row is
    // simply left unstamped.
    isFeatureEnabled: jest.fn().mockImplementation((flag: string) => flag === "saas_pricing_markup"),
  };
});

jest.mock("../../services/modelPricingService", () => {
  const { Prisma } = jest.requireActual("@prisma/client");
  return {
    __esModule: true,
    // Only the exports orchestrator consumes; the real module's other exports
    // are irrelevant to this suite (no other consumer in the import chain).
    getModelPricingForUser: jest.fn().mockResolvedValue({ currency: "EUR" }),
    calculateCost: jest.fn().mockReturnValue({
      promptCost: new Prisma.Decimal("0.000010"),
      completionCost: new Prisma.Decimal("0.000005"),
      totalCost: new Prisma.Decimal("0.000015"),
      currency: "EUR",
    }),
  };
});

import prisma from "../../utils/prisma";
import { Prisma } from "@prisma/client";
import { runAgent, runAgentStreaming } from "../orchestrator";
import { setBilledCostStamper } from "../../services/billedCostStamperRegistry";
jest.mock("../../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../../services/templateService", () => ({
  resolveSystemPrompt: jest.fn().mockResolvedValue("You are a helpful assistant."),
  resolveSkills: jest.fn().mockResolvedValue([]),
  getTemplateForWorkspace: jest.fn().mockResolvedValue(null),
  seedTemplates: jest.fn(),
}));

jest.mock("../../services/providerService", () => ({
  resolveProviderConfig: jest.fn().mockResolvedValue(null),
  deriveCapabilities: jest.fn().mockReturnValue([]),
}));

// streamLLM mock with a queue (same shape as the characterization suite).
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
  resolveSkillsForChat: jest.fn().mockResolvedValue([]),
}));

describe("quick 261015-ojr — billed-at-sale on the run result (chat-visible cost)", () => {
  beforeEach(() => {
    streamLLMQueue.length = 0;
    streamLLMMock.mockClear();
    // The plugin is the stamping provider: no registered stamper in this
    // describe, and a clean read counter for the not-called assertions.
    setBilledCostStamper(null);
    (prisma.saasMarkupConfig.findUnique as jest.Mock).mockClear();
  });

  test("runAgent: flag ON with NO registered stamper → no billedCost anywhere (the plugin is the provider)", async () => {
    streamLLMQueue.push({
      content: "Direct charged answer.",
      toolCall: null,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });

    const result = await runAgent({
      workspaceId: "ws-billed",
      userId: "u-billed",
      message: "hi",
      chatId: "c-billed",
    });

    expect(result.cost).not.toBeNull();
    expect(result.cost?.totalCost).toBe(0.000015);
    expect(result.cost?.currency).toBe("EUR");
    // Licensed without the plugin: the deliberate TB-03 part 3 contract.
    expect(result.cost?.billedCost).toBeNull();

    // The ledger write still happens, WITHOUT a billedCost key ({} spread).
    const createMock = prisma.workspaceTokenUsage.create as jest.Mock;
    expect(createMock).toHaveBeenCalledTimes(1);
    const ledgerRow = createMock.mock.calls[0][0].data;
    expect(ledgerRow.billedCost).toBeUndefined();
    expect(ledgerRow.userId).toBe("u-billed");
    expect(Number(ledgerRow.totalCost)).toBe(0.000015);
    // quick 261015-p1d (D-2): the CHAT dimension rides the same row — the
    // per-chat ledger aggregation keys on it (chatCost.ts contract).
    expect(ledgerRow.chatId).toBe("c-billed");
    // A no-op, not a hidden core formula: the markup config is never read.
    expect(prisma.saasMarkupConfig.findUnique as jest.Mock).not.toHaveBeenCalled();
  });

  test("runAgent: markup flag OFF → billedCost null on the result, ledger row original-only", async () => {
    const licenseMod = jest.requireMock("../../services/licenseService");
    licenseMod.isFeatureEnabled.mockImplementationOnce(() => false);
    streamLLMQueue.push({
      content: "Unmarked answer.",
      toolCall: null,
      usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
    });

    const result = await runAgent({
      workspaceId: "ws-billed",
      userId: "u-billed",
      message: "hi again",
      chatId: "c-billed",
    });

    expect(result.cost?.totalCost).toBe(0.000015);
    expect(result.cost?.billedCost).toBeNull();
    const ledgerRow = (prisma.workspaceTokenUsage.create as jest.Mock).mock.calls.at(-1)?.[0].data;
    expect(ledgerRow).toBeDefined();
    expect(ledgerRow.billedCost).toBeUndefined(); // original-only row (gou D-3)
  });

  test("runAgent: pricing N/A → result.cost null entirely (never 'free')", async () => {
    const pricingMod = jest.requireMock("../../services/modelPricingService");
    pricingMod.getModelPricingForUser.mockResolvedValueOnce(null);
    streamLLMQueue.push({
      content: "Unpriced answer.",
      toolCall: null,
      usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
    });

    const result = await runAgent({
      workspaceId: "ws-billed",
      userId: "u-billed",
      message: "third turn",
      chatId: "c-billed",
    });

    expect(result.cost).toBeNull();
    // Ledger row exists WITHOUT cost columns; no badge data → the UI shows no chip.
    const ledgerRow = (prisma.workspaceTokenUsage.create as jest.Mock).mock.calls.at(-1)?.[0].data;
    expect(ledgerRow).toBeDefined();
    expect(ledgerRow.totalCost).toBeUndefined();
  });

  test("runAgentStreaming: flag ON with NO registered stamper → neither the streamed result nor the ledger row carries billedCost", async () => {
    streamLLMQueue.push({
      content: "Streamed charged answer.",
      toolCall: null,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });

    const streamed: string[] = [];
    const result = await runAgentStreaming(
      {
        workspaceId: "ws-billed",
        userId: "u-billed",
        message: "hi streamed",
        chatId: "c-billed",
      },
      (token: string) => streamed.push(token),
      () => {},
    );

    expect(streamed.join("")).toContain("Streamed charged answer.");
    expect(result.cost).not.toBeNull();
    expect(result.cost?.totalCost).toBe(0.000015);
    // WR-1: the streaming twin return must say the same thing as the ledger.
    expect(result.cost?.billedCost).toBeNull();
    const ledgerRow = (prisma.workspaceTokenUsage.create as jest.Mock).mock.calls.at(-1)?.[0].data;
    expect(ledgerRow).toBeDefined();
    expect(ledgerRow.billedCost).toBeUndefined();
    expect(ledgerRow.chatId).toBe("c-billed");
    // No hidden core formula: the markup config is never read.
    expect(prisma.saasMarkupConfig.findUnique as jest.Mock).not.toHaveBeenCalled();
  });
});

describe("quick 261026-l47 (TB-02) — a registered billing-stamp is the stamping provider", () => {
  // The suite keeps the saas_pricing_markup flag ON, but the core has no
  // formula of its own any more (TB-03 part 3). The registered stamper answers
  // a deliberate value, so the assertions below can only pass if the plugin's
  // answer is what the ledger and the run result carry.
  const pluginBilled = new Prisma.Decimal("0.5");

  beforeEach(() => {
    setBilledCostStamper(async () => ({ billedCost: pluginBilled }));
  });

  afterEach(() => {
    // No state leaks into a sibling suite/file (the slot is module-level).
    setBilledCostStamper(null);
  });

  test("runAgent: the stamper's value is written to the ledger row AND to result.cost.billedCost", async () => {
    const configReadsBefore = (prisma.saasMarkupConfig.findUnique as jest.Mock).mock.calls.length;
    streamLLMQueue.push({
      content: "Plugin-billed answer.",
      toolCall: null,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });

    const result = await runAgent({
      workspaceId: "ws-billed",
      userId: "u-billed",
      message: "hi plugin",
      chatId: "c-billed",
    });

    expect(result.cost?.totalCost).toBe(0.000015); // original untouched
    expect(result.cost?.billedCost).toBe(0.5);

    const ledgerRow = (prisma.workspaceTokenUsage.create as jest.Mock).mock.calls.at(-1)?.[0].data;
    expect(ledgerRow).toBeDefined();
    expect(ledgerRow.billedCost).toBeInstanceOf(Prisma.Decimal);
    expect(Number(ledgerRow.billedCost)).toBe(0.5);
    // The core formula was BYPASSED — not merely overshadowed.
    expect((prisma.saasMarkupConfig.findUnique as jest.Mock).mock.calls.length).toBe(configReadsBefore);
  });

  test("runAgent: a THROWING stamper degrades to NO stamp and the ledger write still happens", async () => {
    // T-quick-261026-ns6-01: the stamp call sits in an unguarded finally — a
    // plugin throw must not skip the settle/usage write.
    setBilledCostStamper(async () => {
      throw new Error("plugin stamper exploded");
    });
    streamLLMQueue.push({
      content: "Answer with a broken plugin.",
      toolCall: null,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });

    const result = await runAgent({
      workspaceId: "ws-billed",
      userId: "u-billed",
      message: "hi broken plugin",
      chatId: "c-billed",
    });

    // Degraded to NO stamp: the answer is discarded, no formula takes over.
    expect(result.cost?.billedCost).toBeNull();
    const ledgerRow = (prisma.workspaceTokenUsage.create as jest.Mock).mock.calls.at(-1)?.[0].data;
    expect(ledgerRow).toBeDefined();
    expect(ledgerRow.billedCost).toBeUndefined(); // never Number(undefined) === NaN
    expect(Number(ledgerRow.totalCost)).toBe(0.000015);

    const { logger } = jest.requireMock("../../utils/logger");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("billing-stamp"));
  });

  test("runAgentStreaming: the streaming twin carries the same registered value on both seams", async () => {
    setBilledCostStamper(async () => ({ billedCost: pluginBilled }));
    const configReadsBefore = (prisma.saasMarkupConfig.findUnique as jest.Mock).mock.calls.length;
    streamLLMQueue.push({
      content: "Plugin-billed streamed answer.",
      toolCall: null,
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    });

    const streamed: string[] = [];
    const result = await runAgentStreaming(
      { workspaceId: "ws-billed", userId: "u-billed", message: "hi plugin streamed", chatId: "c-billed" },
      (token: string) => streamed.push(token),
      () => {},
    );

    expect(streamed.join("")).toContain("Plugin-billed streamed answer.");
    expect(result.cost?.billedCost).toBe(0.5);

    const ledgerRow = (prisma.workspaceTokenUsage.create as jest.Mock).mock.calls.at(-1)?.[0].data;
    expect(ledgerRow).toBeDefined();
    expect(Number(ledgerRow.billedCost)).toBe(0.5);
    expect(Number(ledgerRow.billedCost)).toBe(result.cost?.billedCost);
    expect((prisma.saasMarkupConfig.findUnique as jest.Mock).mock.calls.length).toBe(configReadsBefore);
  });
});