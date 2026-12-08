// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02, D-01/D-02/D-11) — worker engine dispatch.
 *
 * Drives `createImageRequest` + `processImageJob` directly with the three
 * adapters mocked at the module boundary. Pins the count-to-call multiplicity
 * per engine (openai/a1111: one batch call; gemini: one call per image), the
 * bounded retry rules (retryable-only, pre-production-only, at most twice),
 * and the single-charge invariant (one reserve, one terminal settle).
 */

import "../helpers/setupEnv";

jest.mock("../../utils/prisma", () => {
  const delegates = {
    workspace: { findFirst: jest.fn() },
    providerModel: { findFirst: jest.fn() },
    provider: { findUnique: jest.fn() },
    generatedImage: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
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
  schedule: jest.fn(),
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
jest.mock("../../services/images/openaiImagesAdapter", () => ({
  __esModule: true,
  openaiImagesAdapter: { generate: jest.fn() },
}));
jest.mock("../../services/images/geminiImagesAdapter", () => ({
  __esModule: true,
  geminiImagesAdapter: { generate: jest.fn() },
}));

jest.mock("../../services/images/imageNormalize", () => ({
  __esModule: true,
  normalizeImage: jest.fn(),
  removeNormalizedImage: jest.fn(async () => undefined),
}));

// Phase 264 (IMG-03, D-14): the byte-quota gates are a sibling service and not
// the subject of this dispatch suite — pass through so usage never refuses.
jest.mock("../../services/images/imageQuotaService", () => ({
  __esModule: true,
  resolveImageQuota: jest.fn(async () => ({ usedBytes: 0, capBytes: null })),
  assertImageQuotaAtSubmit: jest.fn(async () => undefined),
  imageBytesFit: jest.fn(async () => true),
}));

import { createImageRequest } from "../../services/images/imageService";
import { processImageJob } from "../../services/images/imageJob";
import { a1111Adapter } from "../../services/images/a1111Adapter";
import { openaiImagesAdapter } from "../../services/images/openaiImagesAdapter";
import { geminiImagesAdapter } from "../../services/images/geminiImagesAdapter";
import { ImageEngineError } from "../../services/images/types";
import { normalizeImage } from "../../services/images/imageNormalize";
import { reserveCostQuota, settleCostHold } from "../../services/costQuotaService";
import { send } from "../../services/jobQueue";
import { getStorageProvider } from "../../services/storageProvider";
import { buildUserStorageKey } from "../../services/storage/userStorageKeys";

const mockA1111 = a1111Adapter.generate as jest.Mock;
const mockOpenai = openaiImagesAdapter.generate as jest.Mock;
const mockGemini = geminiImagesAdapter.generate as jest.Mock;
const mockNormalize = normalizeImage as jest.Mock;
const mockReserve = reserveCostQuota as jest.Mock;
const mockSettle = settleCostHold as jest.Mock;
const mockSend = send as jest.Mock;
const mockGetStorageProvider = getStorageProvider as jest.Mock;
const mockBuildKey = buildUserStorageKey as jest.Mock;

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
  costCents: number;
  errorCode: string | null;
  cancelRequestedAt: Date | null;
  createdAt: Date;
}

let dbRows: Row[] = [];
let nextId = 1;

function providerFor(engine: string) {
  return {
    id: "provider-1",
    organizationId: "org-1",
    kind: "image",
    imageEngine: engine,
    isEnabled: true,
    baseUrl: "http://127.0.0.1:9000",
    apiKey: null,
  };
}

function modelFor(engine: string) {
  const name =
    engine === "openai"
      ? "gpt-image-1"
      : engine === "gemini"
        ? "gemini-2.5-flash-image"
        : "sd15";
  return {
    id: "model-1",
    name,
    isImage: true,
    isEnabled: true,
    pricePerImage: null,
    currency: "USD",
    provider: providerFor(engine),
  };
}

function image(label: string) {
  return { bytes: Buffer.from(label), mime: "image/png" };
}

beforeEach(() => {
  jest.clearAllMocks();
  dbRows = [];
  nextId = 1;

  mockWorkspace.findFirst.mockResolvedValue({ organizationId: "org-1" });
  mockReserve.mockResolvedValue({ holdId: "hold-1", estimateCents: 0 });
  mockSettle.mockResolvedValue(undefined);
  mockSend.mockResolvedValue("job-1");
  mockBuildKey.mockImplementation(
    async (args: { filename: string }) =>
      `org-1/users/u/images/${args.filename}`,
  );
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
  mockA1111.mockResolvedValue([image("a1111")]);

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
    async (args?: { where?: { requestId?: string } }) => {
      const where = args?.where ?? {};
      return dbRows
        .filter(
          (row) => where.requestId === undefined || row.requestId === where.requestId,
        )
        .map((row) => ({ ...row }));
    },
  );
  mockGeneratedImage.findFirst.mockImplementation(
    async (args?: { where?: { requestId?: string; cancelRequestedAt?: object } }) => {
      const where = args?.where ?? {};
      if (where.cancelRequestedAt !== undefined) {
        return (
          dbRows.find(
            (row) =>
              (where.requestId === undefined || row.requestId === where.requestId) &&
              row.cancelRequestedAt !== null,
          ) ?? null
        );
      }
      return null;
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
      where?: {
        id?: string | { in?: string[] };
        requestId?: string;
        organizationId?: string;
        status?: { in?: string[]; notIn?: string[] };
      };
      data: Record<string, unknown>;
    }) => {
      const where = args.where ?? {};
      let count = 0;
      for (const row of dbRows) {
        if (typeof where.id === "string" && row.id !== where.id) continue;
        if (
          where.id &&
          typeof where.id === "object" &&
          where.id.in !== undefined &&
          !where.id.in.includes(row.id)
        )
          continue;
        if (where.requestId !== undefined && row.requestId !== where.requestId) continue;
        if (where.organizationId !== undefined && row.organizationId !== where.organizationId)
          continue;
        if (where.status?.in && !where.status.in.includes(row.status)) continue;
        if (where.status?.notIn && where.status.notIn.includes(row.status)) continue;
        Object.assign(row, args.data);
        count += 1;
      }
      return { count };
    },
  );
});

function setupEngine(engine: "openai" | "gemini" | "a1111") {
  const model = modelFor(engine);
  mockProviderModel.findFirst.mockResolvedValue(model);
  mockProvider.findUnique.mockResolvedValue(model.provider);
  return model;
}

async function runRequest(engine: "openai" | "gemini" | "a1111", count: number) {
  const model = setupEngine(engine);
  const result = await createImageRequest({
    workspaceId: "workspace-1",
    userId: "user-1",
    chatId: "chat-1",
    modelId: "model-1",
    prompt: "a red fox",
    count,
  });
  await processImageJob({ requestId: result.requestId });
  return { result, model };
}

describe("image worker engine dispatch", () => {
  it("openai issues one batch call for a count of two and writes two rows", async () => {
    mockOpenai.mockResolvedValue([image("one"), image("two")]);

    await runRequest("openai", 2);

    expect(mockOpenai).toHaveBeenCalledTimes(1);
    expect(mockOpenai.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ prompt: "MASKED:a red fox", count: 2 }),
    );
    expect(mockOpenai.mock.calls[0]![1]).toEqual(
      expect.objectContaining({ model: "gpt-image-1", baseUrl: "http://127.0.0.1:9000" }),
    );
    expect(mockGemini).not.toHaveBeenCalled();
    expect(mockA1111).not.toHaveBeenCalled();
    expect(dbRows.filter((row) => row.status === "succeeded")).toHaveLength(2);
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });

  it("gemini issues one call per image and writes two rows", async () => {
    mockGemini.mockResolvedValue([image("gemini")]);

    await runRequest("gemini", 2);

    expect(mockGemini).toHaveBeenCalledTimes(2);
    for (const call of mockGemini.mock.calls) {
      expect(call[0]).toEqual(expect.objectContaining({ count: 1 }));
    }
    expect(mockOpenai).not.toHaveBeenCalled();
    expect(mockA1111).not.toHaveBeenCalled();
    expect(dbRows.filter((row) => row.status === "succeeded")).toHaveLength(2);
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });

  it("a1111 issues one batch call for a count of two", async () => {
    mockA1111.mockResolvedValue([image("one"), image("two")]);

    await runRequest("a1111", 2);

    expect(mockA1111).toHaveBeenCalledTimes(1);
    expect(mockA1111.mock.calls[0]![0]).toEqual(
      expect.objectContaining({ count: 2 }),
    );
    expect(mockOpenai).not.toHaveBeenCalled();
    expect(mockGemini).not.toHaveBeenCalled();
    expect(dbRows.filter((row) => row.status === "succeeded")).toHaveLength(2);
  });

  it("retries a retryable failure before any image, at most twice, then settles once", async () => {
    mockOpenai
      .mockRejectedValueOnce(
        new ImageEngineError("image.provider_unavailable", "transient", {
          retryable: true,
        }),
      )
      .mockRejectedValueOnce(
        new ImageEngineError("image.provider_unavailable", "transient", {
          retryable: true,
        }),
      )
      .mockResolvedValueOnce([image("one"), image("two")]);

    await runRequest("openai", 2);

    expect(mockOpenai).toHaveBeenCalledTimes(3);
    expect(dbRows.filter((row) => row.status === "succeeded")).toHaveLength(2);
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });

  it("does not retry a non-retryable failure and settles zero exactly once", async () => {
    mockOpenai.mockRejectedValue(
      new ImageEngineError("image.invalid_parameters", "bad request"),
    );

    await runRequest("openai", 2);

    expect(mockOpenai).toHaveBeenCalledTimes(1);
    expect(dbRows.every((row) => row.status === "failed")).toBe(true);
    expect(dbRows.every((row) => row.errorCode === "image.invalid_parameters")).toBe(
      true,
    );
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledWith(
      "hold-1",
      0,
      expect.objectContaining({
        imageUsage: expect.objectContaining({ count: 0 }),
      }),
    );
  });
});
