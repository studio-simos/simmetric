// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02/IMG-05, D-01/D-02) — the direct service-plus-job tracer
 * test.
 *
 * Drives `createImageRequest` then `processImageJob` without an HTTP route
 * and without a live engine: one masked prompt becomes one stored PNG, one
 * succeeded row, one `pipeline: "image"` ledger row and exactly one terminal
 * settle. A second worker pass over the succeeded row performs no engine call
 * and no settle (idempotence, T-263-11).
 */

import "./../helpers/setupEnv";

jest.mock("../../utils/prisma", () => {
  const delegates = {
    workspace: { findFirst: jest.fn() },
    providerModel: { findFirst: jest.fn() },
    provider: { findUnique: jest.fn() },
    generatedImage: {
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  return {
    __esModule: true,
    default: {
      ...delegates,
      $transaction: jest.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(delegates),
      ),
    },
    withSoftDelete: (where: unknown) => where,
  };
});
const mockPrisma = require("../../utils/prisma").default;
const mockGeneratedImage = mockPrisma.generatedImage;
const mockWorkspace = mockPrisma.workspace;
const mockProviderModel = mockPrisma.providerModel;
const mockProvider = mockPrisma.provider;

jest.mock("../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

jest.mock("../../filters/filterChain", () => ({
  __esModule: true,
  runInlet: jest.fn(async (ctx: { message: string }) => ({
    ...ctx,
    message: `MASKED:${ctx.message}`,
  })),
}));

jest.mock("../../services/privacyLedgerService", () => ({
  __esModule: true,
  recordProviderCall: jest.fn(),
  maskPayload: jest.fn((text: string) => `MASKED:${text}`),
}));

jest.mock("../../services/costQuotaService", () => ({
  __esModule: true,
  reserveCostQuota: jest.fn(),
  settleCostHold: jest.fn(),
}));

jest.mock("../../services/jobQueue", () => ({
  __esModule: true,
  send: jest.fn(),
  getBoss: jest.fn(),
  createQueue: jest.fn(),
}));

jest.mock("../../services/storageProvider", () => ({
  __esModule: true,
  getStorageProvider: jest.fn(),
}));

jest.mock("../../services/storage/userStorageKeys", () => ({
  __esModule: true,
  buildUserStorageKey: jest.fn(),
}));

jest.mock("../../services/encryptionService", () => ({
  __esModule: true,
  decrypt: jest.fn((value: string) => `decrypted:${value}`),
}));

jest.mock("../../services/images/a1111Adapter", () => ({
  __esModule: true,
  a1111Adapter: { generate: jest.fn() },
}));

jest.mock("../../services/images/imageNormalize", () => ({
  __esModule: true,
  normalizeImage: jest.fn(),
  removeNormalizedImage: jest.fn(async () => undefined),
}));

import { createImageRequest } from "../../services/images/imageService";
import { processImageJob } from "../../services/images/imageJob";
import { a1111Adapter } from "../../services/images/a1111Adapter";
import { normalizeImage } from "../../services/images/imageNormalize";
import { reserveCostQuota, settleCostHold } from "../../services/costQuotaService";
import { send } from "../../services/jobQueue";
import { getStorageProvider } from "../../services/storageProvider";
import { buildUserStorageKey } from "../../services/storage/userStorageKeys";
import { recordProviderCall } from "../../services/privacyLedgerService";

const mockGenerate = a1111Adapter.generate as jest.Mock;
const mockNormalize = normalizeImage as jest.Mock;
const mockReserve = reserveCostQuota as jest.Mock;
const mockSettle = settleCostHold as jest.Mock;
const mockSend = send as jest.Mock;
const mockGetStorageProvider = getStorageProvider as jest.Mock;
const mockBuildKey = buildUserStorageKey as jest.Mock;
const mockLedger = recordProviderCall as jest.Mock;

const PROVIDER = {
  id: "provider-1",
  organizationId: "org-1",
  kind: "image",
  imageEngine: "a1111",
  baseUrl: "http://127.0.0.1:7860",
  apiKey: null,
};

const MODEL = {
  id: "model-1",
  name: "sd15",
  isImage: true,
  pricePerImage: null,
  currency: "USD",
  provider: PROVIDER,
};

interface Row {
  id: string;
  organizationId: string;
  workspaceId: string;
  chatId: string;
  userId: string;
  requestId: string;
  costHoldId: string | null;
  providerId: string;
  model: string;
  engine: string;
  status: string;
  progress: number;
  prompt: string;
  negativePrompt: string | null;
  params: Record<string, unknown>;
  currency: string | null;
  storageKey: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  costCents: number;
  errorCode: string | null;
  cancelRequestedAt: Date | null;
  deletedAt: Date | null;
  createdAt: Date;
}

let dbRows: Row[] = [];
let nextId = 1;

beforeEach(() => {
  jest.clearAllMocks();
  dbRows = [];
  nextId = 1;

  mockWorkspace.findFirst.mockResolvedValue({ organizationId: "org-1" });
  mockProviderModel.findFirst.mockResolvedValue(MODEL);
  mockProvider.findUnique.mockResolvedValue(PROVIDER);
  mockReserve.mockResolvedValue({ holdId: "hold-1", estimateCents: 0 });
  mockSettle.mockResolvedValue(undefined);
  mockSend.mockResolvedValue("job-1");
  mockBuildKey.mockResolvedValue("org-1/users/alice-a1b2c3/images/row.png");
  mockGetStorageProvider.mockResolvedValue({
    put: jest.fn(async (_path: string, key: string) => ({ key, size: 120 })),
  });
  mockNormalize.mockResolvedValue({
    tempPath: "/tmp/simmetric-image-test.png",
    mimeType: "image/png",
    width: 512,
    height: 512,
    sizeBytes: 120,
  });
  mockGenerate.mockResolvedValue([
    { bytes: Buffer.from("fake-png"), mime: "image/png" },
  ]);

  mockGeneratedImage.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      const row = {
        ...(args.data as unknown as Omit<Row, "id" | "createdAt">),
        id: `row-${nextId++}`,
        createdAt: new Date(),
      } as Row;
      dbRows.push(row);
      return row;
    },
  );
  mockGeneratedImage.findMany.mockImplementation(
    async (args?: { where?: { requestId?: string; workspaceId?: string } }) => {
      const where = args?.where ?? {};
      return dbRows
        .filter(
          (row) =>
            (where.requestId === undefined || row.requestId === where.requestId) &&
            (where.workspaceId === undefined || row.workspaceId === where.workspaceId),
        )
        .map((row) => ({ ...row }));
    },
  );
  mockGeneratedImage.update.mockImplementation(
    async (args: { where: { id: string }; data: Record<string, unknown> }) => {
      const row = dbRows.find((r) => r.id === args.where.id);
      if (row) Object.assign(row, args.data);
      return row;
    },
  );
  mockGeneratedImage.updateMany.mockImplementation(
    async (args: {
      where?: { requestId?: string; status?: { in?: string[]; notIn?: string[] } };
      data: Record<string, unknown>;
    }) => {
      const where = args.where ?? {};
      let count = 0;
      for (const row of dbRows) {
        if (where.requestId !== undefined && row.requestId !== where.requestId) continue;
        if (where.status?.in && !where.status.in.includes(row.status)) continue;
        if (where.status?.notIn && where.status.notIn.includes(row.status)) continue;
        Object.assign(row, args.data);
        count += 1;
      }
      return { count };
    },
  );
});

describe("image service + job (direct tracer, A1111 path)", () => {
  it("turns one masked prompt into one stored PNG, one succeeded row, one ledger row and one settle", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a red fox",
      count: 1,
    });

    expect(result.requestId).toEqual(expect.any(String));
    expect(result.images).toHaveLength(1);
    expect(mockReserve).toHaveBeenCalledWith("user-1", 0);
    expect(mockSend).toHaveBeenCalledWith("image_generation", {
      requestId: result.requestId,
    });

    await processImageJob({ requestId: result.requestId });

    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockGenerate.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ prompt: "MASKED:a red fox", count: 1 }),
    );
    expect(mockGetStorageProvider).toHaveBeenCalledWith("org-1");
    const storage = await mockGetStorageProvider.mock.results[0]!.value;
    expect(storage.put).toHaveBeenCalledTimes(1);

    const succeeded = dbRows.filter((row) => row.status === "succeeded");
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]!.storageKey).toBe(
      "org-1/users/alice-a1b2c3/images/row.png",
    );

    expect(mockLedger).toHaveBeenCalledTimes(1);
    expect(mockLedger.mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        ctx: expect.objectContaining({ pipeline: "image" }),
      }),
    );

    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledWith("hold-1", 0);
  });

  it("a second worker pass over the succeeded row performs no engine call and no settle", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a blue whale",
      count: 1,
    });

    await processImageJob({ requestId: result.requestId });
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledTimes(1);

    await processImageJob({ requestId: result.requestId });

    expect(mockGenerate).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });
});
