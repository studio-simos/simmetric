// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 207 (Plan 03 Task 3 / VALIDATION W0) — consumption-gate battery:
 * widget org-owner principal resolution (D-05/P2), connector owner gate,
 * ingest gate contract, and the fail-loud unresolvable arms (P2 — never the
 * service account).
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    tx: null as unknown as never,
    $transaction: jest.fn((cb: (c: unknown) => unknown) => cb((makePrisma as unknown as { tx: unknown }).tx)),
    user: { findUnique: jest.fn(), findFirst: jest.fn() },
    // Visibility scope: connector chat resolves the owner principal's scope
    // (loadVisibilityScope → getVisibilityScope), which queries sponsorships.
    userSponsorship: { findMany: jest.fn(async () => []) },
    workspace: { findUnique: jest.fn() },
    organizationMember: { findFirst: jest.fn() },
    chatConnector: { findUnique: jest.fn() },
    provider: { findFirst: jest.fn() },
    quotaReset: { findFirst: jest.fn(), create: jest.fn() },
    // Phase 216 (D-03): hold-and-settle state tables — the gate tx consumes
    // these four arms (ensure/refresh/conditional-update/hold-insert).
    quotaBalance: {
      findUnique: jest.fn(async () => ({ id: "bal-1", userId: "u", kind: "cost", limitCents: 500, spentCents: 0 })),
      create: jest.fn(async () => ({ id: "bal-2" })),
      update: jest.fn(async () => ({ id: "bal-1" })),
      updateMany: jest.fn(async () => ({ count: 1 })),
      deleteMany: jest.fn(async () => ({ count: 0 })),
    },
    quotaHold: {
      findUnique: jest.fn(async () => null),
      findMany: jest.fn(async () => []),
      create: jest.fn(async () => ({ id: "hold-new" })),
      update: jest.fn(async () => ({})),
      updateMany: jest.fn(async () => ({ count: 1 })),
      aggregate: jest.fn(async () => ({ _sum: { estimateCents: 0 } })),
    },
    chatMessage: { findMany: jest.fn(), create: jest.fn(), findFirst: jest.fn() },
    uploadDraft: { aggregate: jest.fn(), findMany: jest.fn() },
    document: { aggregate: jest.fn() },
    workspaceTokenUsage: { aggregate: jest.fn(), findMany: jest.fn(async () => []) },
  });
  const client = makePrisma();
  (makePrisma as unknown as { tx: unknown }).tx = client;
  return { __esModule: true, default: client };
});

jest.mock("../services/systemConfigService", () => ({
  getSetting: jest.fn(async (key: string) => ({ key, value: "0", readOnly: false })),
}));

jest.mock("../utils/logger", () => ({
  logger: { debug: jest.fn(), warn: jest.fn(), info: jest.fn(), error: jest.fn() },
}));

jest.mock("../services/modelPricingService", () => ({
  getModelPricingForUser: jest.fn(async () => null),
  calculateCost: jest.requireActual("../services/modelPricingService").calculateCost,
}));

// Connector-turn collaborators — the gate must run BEFORE runAgent.
jest.mock("../agent/orchestrator", () => ({
  runAgent: jest.fn(async () => ({ response: "ok-reply", sources: [], toolCalls: [], iterations: 1 })),
}));
jest.mock("../filters/filterChain", () => ({
  runInlet: jest.fn(async (ctx: unknown) => ctx),
  runOutlet: jest.fn(async (ctx: unknown) => ctx),
}));
jest.mock("../filters/plugins/dlp", () => ({
  getDlpBypassRoles: jest.fn(async () => []),
}));
jest.mock("../services/widgetChatPrompt", () => ({
  resolveWidgetSystemPrompt: jest.fn(() => "grounding floor"),
}));

import prisma from "../utils/prisma";
import { QuotaError, resolveWidgetQuotaPrincipal } from "../services/quotaService";
import { reserveIngestHold } from "../services/costQuotaService";
import { runConnectorChatTurn } from "../services/connectors/connectorChatService";
import { getSetting } from "../services/systemConfigService";
import { runAgent } from "../agent/orchestrator";
import { setBillingProvider } from "../services/billingProviderRegistry";
import { resetCostEnforcementStateForTests } from "../services/costEnforcementSeam";
import type { BillingProvider, ConnectorPipelineRow } from "@simmetric-chat/shared";

const mockedGetSetting = getSetting as jest.Mock;
const mockedPrisma = jest.mocked(prisma);
const userTable = mockedPrisma.user as unknown as { findUnique: jest.Mock };
const quotaHold = mockedPrisma.quotaHold as unknown as { aggregate: jest.Mock; findUnique: jest.Mock };
const quotaBalance = mockedPrisma.quotaBalance as unknown as { updateMany: jest.Mock };
const provider = mockedPrisma.provider as unknown as { findFirst: jest.Mock };

/**
 * The facade now DELEGATES to the seam. These gates assert
 * the facade's 409 mapping, so a complete provider double is registered and
 * the real seam resolves it. The reserve arms decide on the core-supplied
 * estimate — the breach threshold mirrors the fixture's 500-cent limit.
 */
const providerDouble = {
  getCostTierCatalog: jest.fn(async () => ({})),
  resolveCostQuota: jest.fn(async () => ({ limitCents: null, source: "unset" })),
  reserveUsageHold: jest.fn(
    async (_userId: string, input: { estimateCents: number; estimateTokens: number }) =>
      input.estimateCents > 500
        ? {
            allowed: false,
            breach: {
              kind: "cost",
              message: "Cost quota reached",
              limitCents: 500,
              usedCents: 0,
            },
          }
        : {
            allowed: true,
            costHoldId: "",
            tokenHoldId: "",
            estimateCents: input.estimateCents,
          },
  ),
  reserveCostQuota: jest.fn(async () => ({ allowed: true, holdId: "", estimateCents: 0 })),
  settleCostHold: jest.fn(async () => undefined),
  resetCostQuota: jest.fn(async () => ({
    inserted: false,
    at: "2026-12-12T00:00:00.000Z",
  })),
  voidExpiredHolds: jest.fn(async () => 0),
  buildCostBalance: jest.fn(async (input: { usedCents: number; holdsCents: number }) => ({
    limitCents: null,
    spentCents: input.usedCents + input.holdsCents,
    holdsCents: input.holdsCents,
  })),
  attachHoldToDocument: jest.fn(async () => undefined),
  findPendingHoldByDocumentId: jest.fn(async () => null),
};


beforeEach(() => {
  jest.clearAllMocks();
  // Preset sentinel: unset → unlimited unless an override/limit is mocked.
  setBillingProvider(providerDouble as unknown as BillingProvider);
  resetCostEnforcementStateForTests();
});

afterEach(() => {
  setBillingProvider(null);
  resetCostEnforcementStateForTests();
});

describe("resolveWidgetQuotaPrincipal (D-05 org-owner attribution + community arm)", () => {
  it("resolves the org's first admin member (joinedAt asc) as the principal", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: "org-1",
      project: { createdBy: "fallback-creator" },
    } as never);
    mockedPrisma.organizationMember.findFirst.mockResolvedValue({ userId: "owner-1" } as never);
    const principal = await resolveWidgetQuotaPrincipal("ws-1");
    expect(principal).toBe("owner-1");
    expect(mockedPrisma.organizationMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ roleInOrg: "admin", deletedAt: null }),
        orderBy: { joinedAt: "asc" },
      }),
    );
  });

  it("COMMUNITY arm: workspace on the zero-org default sentinel (schema @default) resolves to the project creator", async () => {
    // widget-quota-principal: "workspace without org" is the NORMAL community
    // state (organizationId @default = zero-UUID sentinel) — NOT data
    // corruption. The principal is the workspace's PROJECT CREATOR.
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: "00000000-0000-0000-0000-000000000000",
      project: { createdBy: "project-creator-1" },
    } as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1")).resolves.toBe("project-creator-1");
    // The SaaS admin lookup never fires on the sentinel.
    expect(mockedPrisma.organizationMember.findFirst).not.toHaveBeenCalled();
  });

  it("COMMUNITY arm: organizationId null (legacy rows) resolves to the project creator", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: null,
      project: { createdBy: "project-creator-2" },
    } as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1")).resolves.toBe("project-creator-2");
  });

  it("SaaS arm takes priority: a real org with an admin beats the project creator", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: "org-1",
      project: { createdBy: "project-creator-x" },
    } as never);
    mockedPrisma.organizationMember.findFirst.mockResolvedValue({ userId: "owner-1" } as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1")).resolves.toBe("owner-1");
  });

  // ── Quick 261020-gf5: the per-widget cost-attribution override ────────
  it("261020-gf5: a LIVE override user wins over both default arms (no admin lookup)", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: "org-1",
      project: { createdBy: "project-creator-x" },
    } as never);
    userTable.findUnique.mockResolvedValue({
      id: "attributed-1",
      organizationMemberships: [{ userId: "attributed-1" }],
    } as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1", "attributed-1")).resolves.toBe("attributed-1");
    // The default arm never fires (the override short-circuits).
    expect(mockedPrisma.organizationMember.findFirst).not.toHaveBeenCalled();
  });

  it("261020-gf5: a STALE override (user gone/orgless) warns + falls back to the default arm", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: "org-1",
      project: { createdBy: "project-creator-x" },
    } as never);
    userTable.findUnique.mockResolvedValue(null as never);
    mockedPrisma.organizationMember.findFirst.mockResolvedValue({ userId: "owner-1" } as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1", "ghost")).resolves.toBe("owner-1");
  });

  it("fails loud when the workspace does not exist", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue(null as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1")).rejects.toThrow(/workspace ws-1 not found/);
  });

  it("fails loud when the workspace is org-less AND the project has no creator", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: "00000000-0000-0000-0000-000000000000",
      project: { createdBy: null },
    } as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1")).rejects.toThrow(
      /no organization and its project has no creator/,
    );
  });

  it("fails loud when the org has no admin member (real org — corruption, no community repair)", async () => {
    mockedPrisma.workspace.findUnique.mockResolvedValue({
      organizationId: "org-1",
      project: { createdBy: "project-creator-y" },
    } as never);
    mockedPrisma.organizationMember.findFirst.mockResolvedValue(null as never);
    await expect(resolveWidgetQuotaPrincipal("ws-1")).rejects.toThrow(/no admin member/);
  });
});

describe("connector turn gate (D-03 site 3 / D-05) — real service seam", () => {
  const connectorRow = {
    id: "conn-1",
    platform: "telegram",
    organizationId: "00000000-0000-0000-0000-000000000000",
    workspaceId: "ws-1",
    archiveId: null,
    responseProviderId: null,
    responseModel: null,
    welcomeMessage: null,
    fallbackMessage: null,
    fallbackLocale: "en",
    rateLimitPerMinute: null,
    sessionLimitPerDay: null,
    healthStatus: "healthy",
    lastError: null,
  } as unknown as ConnectorPipelineRow;

  function mockTurnPrisma({ owner, limit, unlimited, usage }: { owner: string | null; limit: number | null; unlimited: boolean; usage: number }) {
    mockedPrisma.chatConnector.findUnique.mockResolvedValue((owner ? { createdBy: owner } : null) as never);
    mockedPrisma.user.findUnique.mockResolvedValue({
      tokenQuotaLimit: limit,
      tokenQuotaUnlimited: unlimited,
    } as never);
    mockedPrisma.quotaReset.findFirst.mockResolvedValue(null as never);
    mockedPrisma.workspaceTokenUsage.aggregate.mockResolvedValue({ _sum: { totalTokens: usage } } as never);
    // Turn collaborators riding prisma: service-account lookup + history read + rows.
    mockedPrisma.user.findFirst.mockResolvedValue({ id: "svc-account" } as never);
    jest.mocked(mockedPrisma.chatMessage.findMany).mockResolvedValue([] as never);
    jest.mocked(mockedPrisma.chatMessage.create).mockResolvedValue({ id: "m1" } as never);
  }

  beforeEach(() => {
    jest.mocked(runAgent).mockClear();
  });

  it("Phase 216: the pre-gate is RETIRED — the COST reservation keys on the orchestrator seam (this principal)", async () => {
    // The connector's own breach arm moved INTO the orchestrator (runAgent's
    // reserveCostQuota on this principal — D-05 attribution carried); with the
    // agent MOCKED here, the turn proceeds and the ledger contract is the pin.
    mockTurnPrisma({ owner: "owner-2", limit: null, unlimited: false, usage: 0 });
    const result = await runConnectorChatTurn(connectorRow, { chatId: "chat-1" }, "hello");
    expect(result.replyText).toBe("ok-reply");
    expect(jest.mocked(runAgent)).toHaveBeenCalledWith(
      expect.objectContaining({ quotaPrincipal: "owner-2" }),
    );
    expect(mockedPrisma.chatConnector.findUnique).toHaveBeenCalledWith({
      where: { id: "conn-1" },
      select: { createdBy: true },
    });
  });

  it("allowed turn runs with quotaPrincipal = connector owner (D-05 ledger consistency)", async () => {
    mockTurnPrisma({ owner: "owner-2", limit: null, unlimited: true, usage: 0 });
    const result = await runConnectorChatTurn(connectorRow, { chatId: "chat-1" }, "hello");
    expect(result.replyText).toBe("ok-reply");
    expect(jest.mocked(runAgent)).toHaveBeenCalledWith(
      expect.objectContaining({ quotaPrincipal: "owner-2" }),
    );
  });

  it("unresolvable owner → fail loud BEFORE the agent seam (P2 — never the service account)", async () => {
    mockTurnPrisma({ owner: null, limit: null, unlimited: false, usage: 0 });
    await expect(runConnectorChatTurn(connectorRow, { chatId: "chat-1" }, "hello"))
      .rejects.toThrow(/quota principal unresolvable/);
    expect(jest.mocked(runAgent)).not.toHaveBeenCalled();
  });
});

describe("ingest gate contract (D-03 site 4 / D-02)", () => {
  it("cost reservation breach blocks ingestion with the SAME 409 family (SC-1)", async () => {
    // The resolved embedding is CLOUD-unpriced (fallback floor 500c/1M):
    // 4 MB → (4e6/4)×2 = 2M tokens → 1000c estimate vs a 500c limit → 409.
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: 500, costQuotaUnlimited: false } as never);
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === "EMBEDDING_PROVIDER" ? "openai" : "0", readOnly: false }));
    provider.findFirst.mockResolvedValue({ id: "prov-emb-1" } as never);
    quotaHold.findUnique.mockResolvedValue({ id: "hold-x", userId: "ingest-user", estimateCents: 100, status: "pending" } as never);
    // THE arm: the conditional updateMany returns count 0 → 409 (SC-1). A
    // MOCK cannot evaluate the where-predicate — the true serialization is
    // integration-proven (costQuotaAntiRace.integration.test.ts); here the
    // contract pins the 0-count → 409 mapping.
    quotaBalance.updateMany.mockResolvedValueOnce({ count: 0 } as never);
    quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 0 } } as never);
    const err = await reserveIngestHold("ingest-user", 4_000_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(QuotaError);
    expect((err as QuotaError).payload.quota).toBe("cost");
  });

  it("local embedding config estimates zero and gates only at spent==limit", async () => {
    userTable.findUnique.mockResolvedValue({ costQuotaLimitCents: 500, costQuotaUnlimited: false } as never);
    mockedGetSetting.mockImplementation(async (key: string) => ({ key, value: key === "EMBEDDING_PROVIDER" ? "local" : "0", readOnly: false }));
    quotaHoldAggZero();
    const res = await reserveIngestHold("ingest-user", 4_000_000);
    // local = $0 → estimate 0 (a hold still opens — it gates when the window
    // is ALREADY exhausted) but reserves nothing (D-02 local-first).
    expect(res.estimateCents).toBe(0);
  });
});

function quotaHoldAggZero() {
  quotaHold.aggregate.mockResolvedValue({ _sum: { estimateCents: 0 } } as never);
}