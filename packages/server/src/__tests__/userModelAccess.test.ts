// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 209 (CLOUD-02, Plan 02 Task 1 / VALIDATION W0) — per-user model
 * enablement battery: mode flag semantics (all = legacy byte-identical /
 * custom = allowlist only), local-model exemption (D-02), fail-closed on
 * unresolvable coordinates, picker scoping parity with the resolver gate
 * (server-side single truth), and the post-resolution gate seam in the
 * orchestrator (grep-pinned at both turn entry points).
 */

jest.mock("../utils/prisma", () => {
  const makePrisma = () => ({
    user: { findUnique: jest.fn() },
    userModelAccess: { findMany: jest.fn(), findFirst: jest.fn() },
    provider: { findMany: jest.fn() },
  });
  const instance = makePrisma();
  return { __esModule: true, default: instance };
});
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import prisma from "../utils/prisma";
import { getModelAccessContext, isModelEnabledForUser } from "../services/userModelService";
import { listAvailableProviders } from "../services/providerService";
import { readFileSync } from "node:fs";
import path from "node:path";

const mockedUserFindUnique = prisma.user.findUnique as jest.Mock;
const mockedAccessFindMany = prisma.userModelAccess.findMany as jest.Mock;
const mockedProviderFindMany = prisma.provider.findMany as jest.Mock;

const USER = "f47ac10b-58cc-4372-a567-0e02b2c3d479";

beforeEach(() => {
  jest.clearAllMocks();
});

describe("isModelEnabledForUser — mode flag semantics (D-01, D-02)", () => {
  test("mode 'all' (default) enables EVERY cloud model — legacy byte-identical", async () => {
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "all" });
    expect(await isModelEnabledForUser(USER, "p1", "gpt-x", false)).toBe(true);
    expect(mockedAccessFindMany).not.toHaveBeenCalled(); // allowlist never read
  });

  test("mode 'custom' enables ONLY allowlisted (providerId, modelName) rows", async () => {
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "custom" });
    mockedAccessFindMany.mockResolvedValue([{ providerId: "p1", modelName: "gpt-x" }]);
    expect(await isModelEnabledForUser(USER, "p1", "gpt-x", false)).toBe(true);
    expect(await isModelEnabledForUser(USER, "p1", "claude-y", false)).toBe(false);
    expect(await isModelEnabledForUser(USER, "p2", "gpt-x", false)).toBe(false);
  });

  test("isLocal models are NEVER gated regardless of mode (D-02)", async () => {
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "custom" });
    mockedAccessFindMany.mockResolvedValue([]); // zero rows
    expect(await isModelEnabledForUser(USER, "p1", "gemma-local", true)).toBe(true);
  });

  test("custom mode with unresolvable coordinates fails CLOSED (D-01)", async () => {
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "custom" });
    mockedAccessFindMany.mockResolvedValue([]);
    expect(await isModelEnabledForUser(USER, undefined, "gpt-x", false)).toBe(false);
    expect(await isModelEnabledForUser(USER, "p1", undefined, false)).toBe(false);
  });

  test("absent user row degrades to legacy 'all' behavior", async () => {
    mockedUserFindUnique.mockResolvedValue(null);
    expect(await isModelEnabledForUser("ghost", "p1", "gpt-x", false)).toBe(true);
  });
});

describe("getModelAccessContext — picker context", () => {
  test("custom users expose the allowlist set as providerId:modelName keys", async () => {
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "custom" });
    mockedAccessFindMany.mockResolvedValue([
      { providerId: "p1", modelName: "gpt-x" },
      { providerId: "p2", modelName: "claude-y" },
    ]);
    const ctx = await getModelAccessContext(USER);
    expect(ctx.mode).toBe("custom");
    expect(ctx.allowed.has("p1:gpt-x")).toBe(true);
    expect(ctx.allowed.has("p2:claude-y")).toBe(true);
    expect(ctx.allowed.size).toBe(2);
  });
});

describe("listAvailableProviders — server-side picker scoping (D-03)", () => {
  const PROVIDERS = [
    {
      id: "p1",
      name: "OpenAI",
      type: "openai",
      isDefault: false,
      apiKey: "enc",
      models: [
        { id: "m1", name: "gpt-x", displayName: "GPT X", isLocal: false, isDefault: false, isOcr: false, isEmbedding: false },
        { id: "m2", name: "gpt-local", displayName: "Local", isLocal: true, isDefault: false, isOcr: false, isEmbedding: false },
      ],
    },
    {
      id: "p2",
      name: "Anthropic",
      type: "anthropic",
      isDefault: false,
      apiKey: null,
      models: [
        { id: "m3", name: "claude-y", displayName: "Claude Y", isLocal: false, isDefault: false, isOcr: false, isEmbedding: false },
      ],
    },
  ];

  test("mode 'all' user sees ALL models (byte-identical legacy surface)", async () => {
    mockedProviderFindMany.mockResolvedValue(PROVIDERS);
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "all" });
    const result = await listAvailableProviders(USER);
    const names = result.flatMap((p: { models: { name: string }[] }) => p.models.map((m) => m.name));
    expect(names).toEqual(["gpt-x", "gpt-local", "claude-y"]);
  });

  test("custom user sees ONLY allowlisted cloud models + ALL local models", async () => {
    mockedProviderFindMany.mockResolvedValue(PROVIDERS);
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "custom" });
    mockedAccessFindMany.mockResolvedValue([{ providerId: "p1", modelName: "gpt-x" }]);
    const result = await listAvailableProviders(USER);
    const byProvider = Object.fromEntries(
      result.map((p: { id: string; models: { name: string }[] }) => [p.id, p.models.map((m) => m.name)]),
    );
    expect(byProvider.p1).toEqual(["gpt-x", "gpt-local"]); // allowed + local
    // Quick 7 (CLOUD-02 provider-level visibility): p2 has zero visible
    // models (nothing allowlisted, no locals) — the provider is HIDDEN from
    // the sub-user's list, not served as an empty chip.
    expect(byProvider.p2).toBeUndefined();
    expect(result.map((p: { id: string }) => p.id)).toEqual(["p1"]);
  });

  test("custom user: provider with ONLY LOCAL models stays visible (locals never gated, D-02)", async () => {
    mockedProviderFindMany.mockResolvedValue(PROVIDERS);
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "custom" });
    mockedAccessFindMany.mockResolvedValue([]); // zero allowlist rows
    const result = await listAvailableProviders(USER);
    const byProvider = Object.fromEntries(
      result.map((p: { id: string; models: { name: string }[] }) => [p.id, p.models.map((m) => m.name)]),
    );
    // p1 keeps its local model (locals are never gated); p2 (cloud-only,
    // nothing allowed) is hidden provider-level.
    expect(byProvider.p1).toEqual(["gpt-local"]);
    expect(byProvider.p2).toBeUndefined();
  });

  test("mode 'all': provider rows always kept — legacy byte-identical (even zero-model providers)", async () => {
    mockedProviderFindMany.mockResolvedValue([...PROVIDERS, { id: "p3", name: "Empty", type: "openai", isDefault: false, apiKey: null, models: [] }]);
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "all" });
    const result = await listAvailableProviders(USER);
    expect(result.map((p: { id: string }) => p.id)).toEqual(["p1", "p2", "p3"]); // nothing hidden in mode 'all'
    expect(mockedAccessFindMany).not.toHaveBeenCalled();
  });

  test("absent userId = legacy behavior (no user/allowlist reads)", async () => {
    mockedProviderFindMany.mockResolvedValue(PROVIDERS);
    const result = await listAvailableProviders();
    expect(result.flatMap((p: { models: unknown[] }) => p.models)).toHaveLength(3);
    expect(mockedUserFindUnique).not.toHaveBeenCalled();
  });

  // Phase 273 (PROV-02, T-273-07/D-07): a refresh that adds a new :cloud model
  // with isLocal: false must not bypass the custom-mode allowlist; locals stay
  // visible regardless.
  test("custom user: newly refreshed :cloud model stays hidden unless allowlisted; locals always show", async () => {
    const REFRESHED = [
      {
        id: "p-ollama",
        name: "Ollama",
        type: "ollama",
        kind: "text",
        baseUrl: "http://127.0.0.1:11434",
        isDefault: false,
        apiKey: null,
        models: [
          { id: "m-local", name: "gemma", displayName: null, isLocal: true, isDefault: false, isOcr: false, isEmbedding: false },
          { id: "m-cloud", name: "foo:cloud", displayName: null, isLocal: false, isDefault: false, isOcr: false, isEmbedding: false },
        ],
      },
    ];
    mockedProviderFindMany.mockResolvedValue(REFRESHED);
    mockedUserFindUnique.mockResolvedValue({ cloudModelMode: "custom" });

    // Not allowlisted: the new cloud model is hidden, the local one stays.
    mockedAccessFindMany.mockResolvedValue([]);
    const hidden = await listAvailableProviders(USER);
    expect(hidden.map((p: { id: string }) => p.id)).toEqual(["p-ollama"]);
    expect(hidden[0]?.models.map((m: { name: string }) => m.name)).toEqual(["gemma"]);

    // Allowlisted: the cloud model becomes visible with server isLocal: false.
    mockedAccessFindMany.mockResolvedValue([{ providerId: "p-ollama", modelName: "foo:cloud" }]);
    const visible = await listAvailableProviders(USER);
    const names = visible[0]?.models.map((m: { name: string }) => m.name);
    expect(names).toEqual(expect.arrayContaining(["gemma", "foo:cloud"]));
    const cloud = visible[0]?.models.find((m: { name: string }) => m.name === "foo:cloud");
    expect(cloud?.isLocal).toBe(false);
  });
});

describe("refresh paths never write UserModelAccess (T-273-07, D-07)", () => {
  test("providerService source has no userModelAccess upsert/create", () => {
    const src = readFileSync(
      path.resolve(__dirname, "../services/providerService.ts"),
      "utf8",
    );
    expect(src).not.toMatch(/userModelAccess\.(upsert|create)/);
  });
});

describe("orchestrator gate seam (D-03/D-04) — source pinned", () => {
  const ORCH = readFileSync(
    path.resolve(__dirname, "../agent/orchestrator.ts"),
    "utf8",
  );

  test("the gate is wired post-resolution at BOTH turn entry points, keyed on the ledger principal", () => {
    expect(ORCH).toContain("isModelEnabledForUser");
    expect(ORCH).toContain("modelAccessPrincipal = params.quotaPrincipal ?? params.userId");
    // one gate per turn entry point (runAgent + runAgentStreaming)
    expect(ORCH.split("modelAccessPrincipal = params.quotaPrincipal").length - 1).toBe(2);
    // gate placement is post-resolution — the degrade arm cannot bypass it
    expect(ORCH.indexOf("modelAccessPrincipal")).toBeGreaterThan(ORCH.indexOf("buildFallbackConfig"));
  });

  test("local models exempt inside the gate call (D-02)", () => {
    expect(ORCH).toContain("providerConfig.isLocal ?? true");
  });
});