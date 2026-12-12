// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-05, D-06) — the cost formula, pinned.
 *
 * The ONE rule (imageService.ts): unitCents = round(pricePerImage × 100);
 * holdCents = count × unitCents; settleCents = produced × unitCents. A
 * non-integral price such as 0.015 makes a rounded-total implementation
 * observably different (2 images at 0.015 round to 3 total, but round to
 * 2 + 2 = 4 by the per-unit rule), so the assertions below distinguish them.
 * The suite also covers partial success, full failure, cancel, zero price and
 * the unlimited principal whose empty hold settles harmlessly.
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
  runInlet: jest.fn(async (ctx: { message: string }) => ctx),
}));
jest.mock("../../services/privacyLedgerService", () => ({
  __esModule: true,
  recordProviderCall: jest.fn(),
  maskPayload: jest.fn((text: string) => text),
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
  decrypt: jest.fn((value: string) => value),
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

// Phase 264 (IMG-03, D-14): the byte-quota gates are a sibling service and not
// the subject of this cost suite — pass through so usage never refuses.
jest.mock("../../services/images/imageQuotaService", () => ({
  __esModule: true,
  resolveImageQuota: jest.fn(async () => ({ usedBytes: 0, capBytes: null })),
  assertImageQuotaAtSubmit: jest.fn(async () => undefined),
  imageBytesFit: jest.fn(async () => true),
}));

import { Prisma } from "@prisma/client";
import {
  computeUnitCents,
  createImageRequest,
} from "../../services/images/imageService";
import { processImageJob, IMAGE_HOLD_TTL_MS, IMAGE_STALE_THRESHOLD_MS } from "../../services/images/imageJob";
import { a1111Adapter } from "../../services/images/a1111Adapter";
import { normalizeImage } from "../../services/images/imageNormalize";
import {
  reserveCostQuota,
  settleCostHold,
} from "../../services/costQuotaService";
import { send } from "../../services/jobQueue";
import { getStorageProvider } from "../../services/storageProvider";
import { buildUserStorageKey } from "../../services/storage/userStorageKeys";

const mockGenerate = a1111Adapter.generate as jest.Mock;
const mockNormalize = normalizeImage as jest.Mock;
const mockReserve = reserveCostQuota as jest.Mock;
const mockSettle = settleCostHold as jest.Mock;
const mockSend = send as jest.Mock;
const mockGetStorageProvider = getStorageProvider as jest.Mock;
const mockBuildKey = buildUserStorageKey as jest.Mock;

const PROVIDER = {
  id: "provider-1",
  organizationId: "org-1",
  kind: "image",
  imageEngine: "a1111",
  isEnabled: true,
  baseUrl: "http://127.0.0.1:7860",
  apiKey: null,
};

interface Row {
  id: string;
  requestId: string;
  organizationId: string;
  workspaceId: string;
  userId: string;
  costHoldId: string | null;
  status: string;
  progress: number;
  prompt: string;
  negativePrompt: string | null;
  params: Record<string, unknown>;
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

function setModelPrice(price: Prisma.Decimal | null): void {
  mockProviderModel.findFirst.mockResolvedValue({
    id: "model-1",
    name: "sd15",
    isImage: true,
    isEnabled: true,
    pricePerImage: price,
    currency: "USD",
    provider: PROVIDER,
  });
}

async function create(count: number): Promise<string> {
  const result = await createImageRequest({
    workspaceId: "workspace-1",
    userId: "user-1",
    chatId: "chat-1",
    modelId: "model-1",
    prompt: "a prompt",
    count,
  });
  return result.requestId;
}

beforeEach(() => {
  jest.clearAllMocks();
  dbRows = [];
  nextId = 1;

  mockWorkspace.findFirst.mockResolvedValue({ organizationId: "org-1" });
  mockProvider.findUnique.mockResolvedValue(PROVIDER);
  mockReserve.mockResolvedValue({ holdId: "hold-1", estimateCents: 0 });
  mockSettle.mockResolvedValue(undefined);
  mockSend.mockResolvedValue("job-1");
  mockBuildKey.mockImplementation(async ({ filename }: { filename: string }) => filename);
  mockGetStorageProvider.mockResolvedValue({
    put: jest.fn(async (_path: string, key: string) => ({ key, size: 120 })),
  });
  mockNormalize.mockResolvedValue({
    tempPath: "/tmp/simmetric-image-cost.png",
    mimeType: "image/png",
    width: 512,
    height: 512,
    sizeBytes: 120,
  });
  mockGenerate.mockImplementation(async (_params: unknown, ctx: { signal?: AbortSignal }) => {
    void ctx;
    return [{ bytes: Buffer.from("png"), mime: "image/png" }];
  });

  mockGeneratedImage.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      const data = args.data;
      const row = {
        ...data,
        id: `row-${nextId++}`,
        createdAt: new Date(),
        cancelRequestedAt: (data.cancelRequestedAt as Date | null | undefined) ?? null,
        deletedAt: (data.deletedAt as Date | null | undefined) ?? null,
        storageKey: (data.storageKey as string | null | undefined) ?? null,
        mimeType: (data.mimeType as string | null | undefined) ?? null,
        sizeBytes: (data.sizeBytes as number | null | undefined) ?? null,
        width: (data.width as number | null | undefined) ?? null,
        height: (data.height as number | null | undefined) ?? null,
        costCents: (data.costCents as number | undefined) ?? 0,
        errorCode: (data.errorCode as string | null | undefined) ?? null,
      } as Row;
      dbRows.push(row);
      return row;
    },
  );
  mockGeneratedImage.findMany.mockImplementation(
    async (args?: {
      where?: { requestId?: string; organizationId?: string; workspaceId?: string };
    }) => {
      const where = args?.where ?? {};
      return dbRows
        .filter(
          (row) =>
            (where.requestId === undefined || row.requestId === where.requestId) &&
            (where.organizationId === undefined ||
              row.organizationId === where.organizationId) &&
            (where.workspaceId === undefined || row.workspaceId === where.workspaceId),
        )
        .map((row) => ({ ...row }));
    },
  );
  mockGeneratedImage.findFirst.mockResolvedValue(null);
  mockGeneratedImage.count.mockResolvedValue(0);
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
        cancelRequestedAt?: null;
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
        if (where.cancelRequestedAt === null && row.cancelRequestedAt != null) continue;
        Object.assign(row, args.data);
        count += 1;
      }
      return { count };
    },
  );
});

describe("computeUnitCents", () => {
  it("rounds the per-image price ONCE (0.015 → 2 cents)", () => {
    expect(computeUnitCents(new Prisma.Decimal("0.015"))).toBe(2);
    expect(computeUnitCents(new Prisma.Decimal("0.02"))).toBe(2);
    expect(computeUnitCents(null)).toBe(0);
  });
});

describe("image cost — reserve, settle and release", () => {
  it("reserves count × the single rounded unit and settles produced × the same unit", async () => {
    setModelPrice(new Prisma.Decimal("0.015"));
    const requestId = await create(3);

    // hold = 3 × round(0.015 × 100) = 3 × 2 = 6 (a rounded total would be 5).
    expect(mockReserve).toHaveBeenCalledWith("user-1", 6, { ttlMs: IMAGE_HOLD_TTL_MS });

    mockGenerate.mockResolvedValue([
      { bytes: Buffer.from("p1"), mime: "image/png" },
      { bytes: Buffer.from("p2"), mime: "image/png" },
    ]);
    await processImageJob({ requestId });

    // produced = 2 → 2 × 2 = 4 (never round(2 × 1.5) = 3).
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledWith(
      "hold-1",
      4,
      expect.objectContaining({
        holdKind: "cost",
        imageUsage: expect.objectContaining({ count: 2, model: "sd15" }),
      }),
    );
    expect(dbRows.filter((row) => row.status === "failed")).toHaveLength(1);
  });

  it("a full failure settles zero and marks every row failed", async () => {
    setModelPrice(new Prisma.Decimal("0.015"));
    const requestId = await create(2);
    mockGenerate.mockRejectedValue(new Error("engine down"));

    await processImageJob({ requestId });

    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledWith(
      "hold-1",
      0,
      expect.objectContaining({
        holdKind: "cost",
        imageUsage: expect.objectContaining({ count: 0 }),
      }),
    );
    expect(dbRows.every((row) => row.status === "failed")).toBe(true);
  });

  it("a cancel settles zero without an engine call", async () => {
    setModelPrice(new Prisma.Decimal("0.015"));
    const requestId = await create(1);
    dbRows[0]!.cancelRequestedAt = new Date();

    await processImageJob({ requestId });

    expect(mockGenerate).not.toHaveBeenCalled();
    expect(mockSettle).toHaveBeenCalledWith("hold-1", 0, { holdKind: "cost" });
    expect(dbRows[0]!.status).toBe("cancelled");
  });

  it("an unset price resolves to 0 (never NULL/N/A)", async () => {
    setModelPrice(null);
    const requestId = await create(2);

    expect(mockReserve).toHaveBeenCalledWith("user-1", 0, { ttlMs: IMAGE_HOLD_TTL_MS });
    mockGenerate.mockResolvedValue([
      { bytes: Buffer.from("p1"), mime: "image/png" },
      { bytes: Buffer.from("p2"), mime: "image/png" },
    ]);
    await processImageJob({ requestId });
    expect(mockSettle).toHaveBeenCalledWith(
      "hold-1",
      0,
      expect.objectContaining({
        holdKind: "cost",
        imageUsage: expect.objectContaining({ count: 2 }),
      }),
    );
  });

  it("an unlimited principal reserves nothing and still settles harmlessly", async () => {
    setModelPrice(new Prisma.Decimal("0.015"));
    mockReserve.mockResolvedValue({ holdId: "", estimateCents: 0 });
    const requestId = await create(1);

    expect(dbRows[0]!.costHoldId).toBeNull();
    await processImageJob({ requestId });

    // Empty hold id: the real settleCostHold is a no-op on it.
    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledWith(
      "",
      2,
      expect.objectContaining({
        holdKind: "cost",
        imageUsage: expect.objectContaining({ count: 1 }),
      }),
    );
  });
});

describe("WR-05 — a disabled provider/model is refused before the hold", () => {
  it("rejects a disabled provider with image.invalid_parameters before reserving", async () => {
    mockProviderModel.findFirst.mockResolvedValue({
      id: "model-1",
      name: "sd15",
      isImage: true,
      isEnabled: true,
      pricePerImage: null,
      currency: "USD",
      provider: { ...PROVIDER, isEnabled: false },
    });

    await expect(create(1)).rejects.toMatchObject({
      code: "image.invalid_parameters",
    });
    expect(mockReserve).not.toHaveBeenCalled();
  });

  it("rejects a disabled model with image.invalid_parameters before reserving", async () => {
    mockProviderModel.findFirst.mockResolvedValue({
      id: "model-1",
      name: "sd15",
      isImage: true,
      isEnabled: false,
      pricePerImage: null,
      currency: "USD",
      provider: PROVIDER,
    });

    await expect(create(1)).rejects.toMatchObject({
      code: "image.invalid_parameters",
    });
    expect(mockReserve).not.toHaveBeenCalled();
  });
});

describe("WR-01 — the image quota hold outlives the job and its stale sweep", () => {
  it("derives a hold TTL strictly beyond the sweep threshold and the old 30-minute TTL", () => {
    expect(IMAGE_HOLD_TTL_MS).toBeGreaterThan(IMAGE_STALE_THRESHOLD_MS);
    expect(IMAGE_HOLD_TTL_MS).toBeGreaterThan(30 * 60 * 1000);
    expect(IMAGE_HOLD_TTL_MS).toBeGreaterThan(31 * 60 * 1000);
  });

  it("reserves with the long-lived TTL so a request past the old TTL still settles exactly once", async () => {
    setModelPrice(new Prisma.Decimal("0.015"));
    mockReserve.mockImplementation(
      async (
        _userId: string,
        _cents: number,
        opts?: { ttlMs?: number },
      ) => {
        expect(opts?.ttlMs).toBe(IMAGE_HOLD_TTL_MS);
        return { holdId: "hold-1", estimateCents: 2 };
      },
    );

    const requestId = await create(1);
    await processImageJob({ requestId });

    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockSettle.mock.calls[0]![0]).toBe("hold-1");
    expect(mockSettle.mock.calls[0]![1]).toBe(2);
  });
});
