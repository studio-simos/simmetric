// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck
/**
 * Phase 273 (PROV-02, D-03/D-06/D-07) — best-effort Ollama catalogue sync
 * unit battery: air-gap skip, tenant-scoped query shape, ~30 s throttle,
 * in-process single-flight, silent warn-only failure, empty/partial
 * discovery no-op and silent-vs-explicit error semantics.
 */

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../services/encryptionService", () => ({
  encrypt: (t: string) => `enc:${t}`,
  decrypt: (t: string) => String(t).replace("enc:", ""),
}));

jest.mock("../services/images/egressGuard", () => ({
  isImageEgressBlocked: jest.fn(),
  assertImageEgressAllowed: jest.fn(),
}));

// Mock the Ollama client factory: every call returns an object whose list()
// is the shared mock so we can count outbound discovery calls.
jest.mock("../services/ollamaClient", () => {
  const list = jest.fn();
  return {
    __esModule: true,
    getOllamaClient: jest.fn(() => ({ list })),
    __mockList: list,
  };
});

jest.mock("../services/privacyLedgerService", () => ({
  __esModule: true,
  recordProviderCall: jest.fn(),
  recordPrivacyLedgerEntry: jest.fn(),
  maskPayload: (text: string) => text,
  truncateHead: (text: string) => text,
}));

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { isImageEgressBlocked } from "../services/images/egressGuard";
import { getOllamaClient } from "../services/ollamaClient";

const mockOllamaList = (require("../services/ollamaClient") as { __mockList: jest.Mock })
  .__mockList;

const {
  refreshModels,
  refreshOllamaModelsBestEffort,
  resetOllamaCatalogSyncForTests,
} = jest.requireActual("../services/providerService");

const mockedProviderFindMany = prisma.provider.findMany as jest.Mock;
const mockedProviderFindUnique = prisma.provider.findUnique as jest.Mock;
const mockedProviderUpdate = prisma.provider.update as jest.Mock;
const mockedModelUpsert = prisma.providerModel.upsert as jest.Mock;
const mockedModelUpdate = prisma.providerModel.update as jest.Mock;
const mockedIsBlocked = isImageEgressBlocked as jest.Mock;
const mockedGetOllamaClient = getOllamaClient as jest.Mock;

function providerFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: "p-ollama",
    name: "Local Ollama",
    type: "ollama",
    baseUrl: "http://127.0.0.1:11434",
    apiKey: null,
    kind: "text",
    isEnabled: true,
    organizationId: "org-1",
    lastSyncAt: null,
    models: [
      { id: "m-gemma", name: "gemma", isEnabled: true, isAvailable: true, isLocal: true },
      { id: "m-cloud", name: "foo:cloud", isEnabled: true, isAvailable: true, isLocal: false },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  resetOllamaCatalogSyncForTests();
  mockedIsBlocked.mockReturnValue(false);
});

describe("refreshOllamaModelsBestEffort — air-gap and throttle (D-03/D-07)", () => {
  it("returns before any provider query or Ollama discovery when egress is blocked", async () => {
    mockedIsBlocked.mockReturnValue(true);
    mockedProviderFindMany.mockResolvedValue([{ id: "p-ollama", lastSyncAt: null }]);

    await refreshOllamaModelsBestEffort();

    expect(mockedProviderFindMany).not.toHaveBeenCalled();
    expect(mockedGetOllamaClient).not.toHaveBeenCalled();
    expect(mockOllamaList).not.toHaveBeenCalled();
  });

  it("queries enabled text Ollama providers and refreshes only throttled-out ones", async () => {
    const now = 1_700_000_000_000;
    mockedProviderFindMany.mockResolvedValue([
      { id: "p-null", lastSyncAt: null },
      { id: "p-old", lastSyncAt: new Date(now - 31_000) },
      { id: "p-fresh", lastSyncAt: new Date(now - 10_000) },
    ]);
    mockedProviderFindUnique.mockImplementation(async ({ where }) => ({
      ...providerFixture({ id: where.id }),
      models: [{ id: "m-gemma", name: "gemma", isEnabled: true, isAvailable: true }],
    }));
    mockOllamaList.mockResolvedValue({ models: [{ name: "gemma" }, { name: "foo:cloud" }] });

    await refreshOllamaModelsBestEffort(now);

    expect(mockedProviderFindMany).toHaveBeenCalledWith({
      where: { type: "ollama", isEnabled: true, kind: "text" },
      select: { id: true, lastSyncAt: true },
    });
    const refreshedIds = mockedProviderFindUnique.mock.calls.map(
      (call) => call[0].where.id,
    );
    expect(refreshedIds).toEqual(expect.arrayContaining(["p-null", "p-old"]));
    expect(refreshedIds).not.toContain("p-fresh");
    expect(refreshedIds).toHaveLength(2);
    expect(mockOllamaList).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight refresh for concurrent calls for the same provider", async () => {
    let resolveList: (value: unknown) => void = () => {};
    mockedProviderFindMany.mockResolvedValue([{ id: "p-ollama", lastSyncAt: null }]);
    mockedProviderFindUnique.mockResolvedValue(providerFixture());
    mockOllamaList.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );

    const first = refreshOllamaModelsBestEffort();
    const second = refreshOllamaModelsBestEffort();

    // Let both calls pass the findMany await and enter the single-flight map.
    await new Promise((resolve) => setImmediate(resolve));

    expect(mockOllamaList).toHaveBeenCalledTimes(1);
    resolveList({ models: [{ name: "gemma" }, { name: "foo:cloud" }] });
    await Promise.all([first, second]);

    expect(mockOllamaList).toHaveBeenCalledTimes(1);
    expect(mockedGetOllamaClient).toHaveBeenCalledTimes(1);
  });
});

describe("refreshOllamaModelsBestEffort — silent failure and empty/partial discovery (D-06)", () => {
  it("catches a discovery error, logs a warn and resolves without writing lastError", async () => {
    mockedProviderFindMany.mockResolvedValue([{ id: "p-ollama", lastSyncAt: null }]);
    mockedProviderFindUnique.mockResolvedValue(providerFixture());
    mockOllamaList.mockRejectedValue(new Error("connect ECONNREFUSED"));

    await expect(refreshOllamaModelsBestEffort()).resolves.toBeUndefined();

    expect(logger.warn).toHaveBeenCalledWith(
      "[provider] Ollama auto-refresh failed (using saved rows)",
      { providerId: "p-ollama", error: "connect ECONNREFUSED" },
    );
    const data = mockedProviderUpdate.mock.calls[0][0].data;
    expect(data).toHaveProperty("lastSyncAt");
    expect(data).not.toHaveProperty("lastError");
  });

  it("keeps saved models available when a silent discovery returns zero models", async () => {
    mockedProviderFindMany.mockResolvedValue([{ id: "p-ollama", lastSyncAt: null }]);
    mockedProviderFindUnique.mockResolvedValue(providerFixture());
    mockOllamaList.mockResolvedValue({ models: [] });

    await refreshOllamaModelsBestEffort();

    expect(mockedModelUpdate).not.toHaveBeenCalled();
    expect(mockedModelUpsert).not.toHaveBeenCalled();
  });

  it("skips absent-marking when a silent discovery returns fewer models than saved", async () => {
    mockedProviderFindMany.mockResolvedValue([{ id: "p-ollama", lastSyncAt: null }]);
    mockedProviderFindUnique.mockResolvedValue(providerFixture());
    mockOllamaList.mockResolvedValue({ models: [{ name: "gemma" }] });

    await refreshOllamaModelsBestEffort();

    expect(mockedModelUpdate).not.toHaveBeenCalled();
    expect(mockedModelUpsert).toHaveBeenCalledTimes(1);
    expect(mockedModelUpsert.mock.calls[0][0].create.name).toBe("gemma");
  });

  it("silent failure updates lastSyncAt only, while explicit refresh writes lastError and rejects", async () => {
    mockedProviderFindMany.mockResolvedValue([{ id: "p-ollama", lastSyncAt: null }]);
    mockedProviderFindUnique.mockResolvedValue(providerFixture());
    mockOllamaList.mockRejectedValue(new Error("boom"));

    await refreshOllamaModelsBestEffort();
    const silentData = mockedProviderUpdate.mock.calls[0][0].data;
    expect(silentData).not.toHaveProperty("lastError");

    jest.clearAllMocks();
    mockedProviderFindUnique.mockResolvedValue(providerFixture());
    mockOllamaList.mockRejectedValue(new Error("boom"));

    await expect(refreshModels("p-ollama")).rejects.toThrow("boom");
    expect(mockedProviderUpdate).toHaveBeenCalledWith({
      where: { id: "p-ollama" },
      data: expect.objectContaining({ lastError: "boom", lastSyncAt: expect.any(Date) }),
    });
  });

  it("maps :cloud names to isLocal false and local names to true through refresh", async () => {
    mockedProviderFindUnique.mockResolvedValue(providerFixture({ models: [] }));
    mockOllamaList.mockResolvedValue({
      models: [{ name: "foo:cloud" }, { name: "gemma" }],
    });

    await refreshModels("p-ollama");

    const upserts = mockedModelUpsert.mock.calls.map((call) => call[0]);
    const cloud = upserts.find((u) => u.create.name === "foo:cloud");
    const local = upserts.find((u) => u.create.name === "gemma");
    expect(cloud?.create.isLocal).toBe(false);
    expect(cloud?.update.isLocal).toBe(false);
    expect(local?.create.isLocal).toBe(true);
    expect(local?.update.isLocal).toBe(true);
  });
});
