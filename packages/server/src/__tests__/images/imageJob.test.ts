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

// Phase 264 (IMG-03, D-14): the quota gate is a sibling service. Default to
// "fits" so the existing lifecycle scenarios keep their byte-exact shape; the
// quota test flips one call to false.
jest.mock("../../services/images/imageQuotaService", () => ({
  __esModule: true,
  resolveImageQuota: jest.fn(),
  assertImageQuotaAtSubmit: jest.fn(async () => undefined),
  imageBytesFit: jest.fn(async () => true),
}));

import { Prisma } from "@prisma/client";
import {
  cancelImageRequest,
  createImageRequest,
} from "../../services/images/imageService";
import {
  processImageJob,
  recoverStaleImageRequests,
  IMAGE_HOLD_TTL_MS,
} from "../../services/images/imageJob";
import { a1111Adapter } from "../../services/images/a1111Adapter";
import { normalizeImage } from "../../services/images/imageNormalize";
import { assertImageQuotaAtSubmit, imageBytesFit } from "../../services/images/imageQuotaService";
import { reserveCostQuota, settleCostHold } from "../../services/costQuotaService";
import { send } from "../../services/jobQueue";
import { getStorageProvider } from "../../services/storageProvider";
import { buildUserStorageKey } from "../../services/storage/userStorageKeys";
import { recordProviderCall } from "../../services/privacyLedgerService";

const mockGenerate = a1111Adapter.generate as jest.Mock;
const mockNormalize = normalizeImage as jest.Mock;
const mockImageBytesFit = imageBytesFit as jest.Mock;
const mockAssertQuotaAtSubmit = assertImageQuotaAtSubmit as jest.Mock;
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
  isEnabled: true,
  baseUrl: "http://127.0.0.1:7860",
  apiKey: null,
};

const MODEL = {
  id: "model-1",
  name: "sd15",
  isImage: true,
  isEnabled: true,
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
    async (args?: {
      where?: {
        requestId?: string;
        workspaceId?: string;
        status?: { in?: string[] };
        createdAt?: { lt?: Date };
        deletedAt?: null;
      };
    }) => {
      const where = args?.where ?? {};
      return dbRows
        .filter(
          (row) =>
            (where.requestId === undefined || row.requestId === where.requestId) &&
            (where.workspaceId === undefined || row.workspaceId === where.workspaceId) &&
            (where.status?.in === undefined || where.status.in.includes(row.status)) &&
            (where.createdAt?.lt === undefined ||
              row.createdAt.getTime() < where.createdAt.lt.getTime()),
        )
        .map((row) => ({ ...row }));
    },
  );
  mockGeneratedImage.findFirst.mockImplementation(
    async (args?: {
      where?: {
        requestId?: string;
        organizationId?: string;
        cancelRequestedAt?: { not?: null };
      };
    }) => {
      const where = args?.where ?? {};
      return (
        dbRows.find(
          (row) =>
            (where.requestId === undefined || row.requestId === where.requestId) &&
            (where.organizationId === undefined ||
              row.organizationId === where.organizationId) &&
            (where.cancelRequestedAt?.not === undefined ||
              row.cancelRequestedAt !== null),
        ) ?? null
      );
    },
  );
  mockGeneratedImage.count.mockImplementation(
    async (args?: {
      where?: { requestId?: string; organizationId?: string; status?: string };
    }) => {
      const where = args?.where ?? {};
      return dbRows.filter(
        (row) =>
          (where.requestId === undefined || row.requestId === where.requestId) &&
          (where.organizationId === undefined ||
            row.organizationId === where.organizationId) &&
          (where.status === undefined || row.status === where.status),
      ).length;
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
    expect(mockReserve).toHaveBeenCalledWith("user-1", 0, {
      ttlMs: IMAGE_HOLD_TTL_MS,
    });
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
        // WR-02: the destination is passed for every engine — the ledger's
        // isLocalDestination classifies it, not the engine label.
        destinationUrl: PROVIDER.baseUrl,
        ctx: expect.objectContaining({ pipeline: "image" }),
      }),
    );

    expect(mockSettle).toHaveBeenCalledTimes(1);
    expect(mockSettle).toHaveBeenCalledWith(
      "hold-1",
      0,
      expect.objectContaining({
        imageUsage: expect.objectContaining({
          organizationId: "org-1",
          workspaceId: "workspace-1",
          userId: "user-1",
          chatId: "chat-1",
          model: "sd15",
          count: 1,
        }),
      }),
    );
  });

  it("D-14: an image that would exceed the byte cap fails alone, stores nothing and is not charged", async () => {
    // The submit gate passes; the PERSIST gate is the one that refuses.
    mockImageBytesFit.mockResolvedValueOnce(false);

    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a red fox",
      count: 1,
    });
    expect(mockAssertQuotaAtSubmit).toHaveBeenCalledWith("workspace-1");

    await processImageJob({ requestId: result.requestId });

    // No bytes were written for the refused image.
    const storage = await mockGetStorageProvider.mock.results[0]!.value;
    expect(storage.put).not.toHaveBeenCalled();

    const rows = dbRows.filter((row) => row.requestId === result.requestId);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("failed");
    expect(rows[0]!.errorCode).toBe("image.quota_exceeded");
    expect(rows[0]!.costCents).toBe(0);
    expect(rows[0]!.storageKey ?? null).toBeNull();

    // The hold is settled with zero produced images: nothing was charged.
    expect(mockSettle).toHaveBeenCalledWith("hold-1", 0, expect.anything());
  });

  it("WR-03: a failed engine call still records one ledger row for the attempt", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a broken engine",
      count: 1,
    });
    mockGenerate.mockRejectedValue(new Error("engine down"));

    await processImageJob({ requestId: result.requestId });

    expect(dbRows[0]!.status).toBe("failed");
    expect(mockLedger).toHaveBeenCalledTimes(1);
    expect(mockLedger.mock.calls[0]![0]).toEqual(
      expect.objectContaining({
        destinationUrl: PROVIDER.baseUrl,
        payload: "MASKED:a broken engine",
        ctx: expect.objectContaining({ pipeline: "image" }),
      }),
    );
  });

  it("WR-06: a storage fault maps to image.storage_failed, not a provider fault", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a stored image",
      count: 1,
    });
    mockGetStorageProvider.mockResolvedValue({
      put: jest.fn(async () => {
        throw new Error("disk full");
      }),
    });

    await processImageJob({ requestId: result.requestId });

    expect(dbRows[0]!.status).toBe("failed");
    expect(dbRows[0]!.errorCode).toBe("image.storage_failed");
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

describe("image job — cancel, late response and stale sweep (D-02/D-06)", () => {
  it("cancel before the engine call marks the rows cancelled and settles zero", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a green frog",
      count: 1,
    });

    const cancelled = await cancelImageRequest(result.requestId, {
      userId: "user-1",
      workspaceId: "workspace-1",
    });
    expect(cancelled?.[0]?.cancelRequestedAt).toBeInstanceOf(Date);

    await processImageJob({ requestId: result.requestId });

    expect(mockGenerate).not.toHaveBeenCalled();
    expect(dbRows[0]!.status).toBe("cancelled");
    expect(mockSettle).toHaveBeenCalledWith("hold-1", 0, { holdKind: "cost" });
  });

  it("discards a late engine response when the flag is set while the call runs", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a tall tree",
      count: 1,
    });

    let release!: (outputs: unknown) => void;
    mockGenerate.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    const run = processImageJob({ requestId: result.requestId });
    // Let the worker reach the adapter call.
    await new Promise((resolve) => setTimeout(resolve, 0));

    dbRows[0]!.cancelRequestedAt = new Date();
    release([{ bytes: Buffer.from("late"), mime: "image/png" }]);
    await run;

    expect(dbRows[0]!.status).toBe("cancelled");
    expect(mockGetStorageProvider).not.toHaveBeenCalled();
    expect(mockSettle).toHaveBeenCalledWith("hold-1", 0, { holdKind: "cost" });
    // WR-03: the cancelled call still left a ledger row.
    expect(mockLedger).toHaveBeenCalledTimes(1);
  });

  it("IN-06: a pg-boss job expiry aborts as failed/engine_unreachable, not a user cancel", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a slow engine",
      count: 1,
    });

    const jobController = new AbortController();
    mockGenerate.mockImplementation(
      (_params: unknown, ctx: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          ctx.signal?.addEventListener("abort", () =>
            reject(new Error("job expired")),
          );
        }),
    );

    const run = processImageJob({ requestId: result.requestId }, jobController.signal);
    await new Promise((resolve) => setTimeout(resolve, 0));
    jobController.abort();
    await run;

    expect(dbRows[0]!.status).toBe("failed");
    expect(dbRows[0]!.errorCode).toBe("image.engine_unreachable");
  });

  it("recoverStaleImageRequests fails a stale running row, settles the produced count and never rewrites a succeeded row", async () => {
    mockProviderModel.findFirst.mockResolvedValue({
      ...MODEL,
      pricePerImage: new Prisma.Decimal("0.015"),
    });
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a lighthouse",
      count: 2,
    });
    const [succeededRow, staleRow] = dbRows;
    expect(result.images).toHaveLength(2);

    // One row already produced; the other is stuck running well past the TTL.
    succeededRow!.status = "succeeded";
    succeededRow!.storageKey = "org-1/users/alice-a1b2c3/images/succeeded.png";
    succeededRow!.costCents = 2;
    staleRow!.status = "running";
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    succeededRow!.createdAt = old;
    staleRow!.createdAt = old;

    const summary = await recoverStaleImageRequests();

    expect(summary.failed).toBe(1);
    expect(staleRow!.status).toBe("failed");
    expect(staleRow!.errorCode).toBe("image.engine_unreachable");
    // A succeeded row is never rewritten.
    expect(succeededRow!.status).toBe("succeeded");
    expect(succeededRow!.storageKey).toBe(
      "org-1/users/alice-a1b2c3/images/succeeded.png",
    );
    // produced count (1) × the single rounded unit (round(0.015 × 100) = 2).
    expect(mockSettle).toHaveBeenCalledWith(
      "hold-1",
      2,
      expect.objectContaining({
        imageUsage: expect.objectContaining({ count: 1 }),
      }),
    );
  });

  it("recoverStaleImageRequests marks a stale row cancelled when cancelRequestedAt is set", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a bridge",
      count: 1,
    });
    const row = dbRows[0]!;
    row.status = "queued";
    row.cancelRequestedAt = new Date();
    row.createdAt = new Date(Date.now() - 2 * 60 * 60 * 1000);

    const summary = await recoverStaleImageRequests();

    expect(summary.cancelled).toBe(1);
    expect(row.status).toBe("cancelled");
    expect(row.errorCode).toBe("image.cancelled");
    expect(mockSettle).toHaveBeenCalledWith(
      "hold-1",
      0,
      expect.objectContaining({
        imageUsage: expect.objectContaining({ count: 0 }),
      }),
    );
    expect(result.requestId).toEqual(expect.any(String));
  });

  it("discards a late success when the stale sweep already closed the request (no storage put, no second charge)", async () => {
    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a storm",
      count: 1,
    });
    const row = dbRows[0]!;
    // Old enough for the sweep's threshold, but the worker is live.
    row.createdAt = new Date(Date.now() - 2 * 60 * 60 * 1000);

    let release!: (outputs: unknown) => void;
    mockGenerate.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );

    const run = processImageJob({ requestId: result.requestId });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Sweep runs while the worker is inside the engine call.
    const summary = await recoverStaleImageRequests();
    expect(summary.failed).toBe(1);
    expect(row.status).toBe("failed");
    expect(mockSettle).toHaveBeenCalledTimes(1); // the sweep settled

    release([{ bytes: Buffer.from("late"), mime: "image/png" }]);
    await run;

    // The late success is discarded: the row stays failed, nothing is stored
    // and the hold is not settled a second time.
    expect(row.status).toBe("failed");
    const storage = await mockGetStorageProvider.mock.results[0]!.value;
    expect(storage.put).not.toHaveBeenCalled();
    expect(mockSettle).toHaveBeenCalledTimes(1);
  });
});
