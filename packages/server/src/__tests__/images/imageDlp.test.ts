// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-05, D-07) — DLP persistence proof.
 *
 * Uses the REAL `runInlet` chain with the DLP plugin registered, real built-in
 * patterns (the DB pattern service is forced to its fallback) and mocked
 * settings: a prompt containing PII is masked before the adapter sees it, the
 * persisted row carries the masked prompt (never the raw one), the negative
 * prompt is masked too, and the ledger payload passed to recordProviderCall is
 * the masked prompt under the 64 KiB cap.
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
jest.mock("../../services/systemConfigService", () => ({
  __esModule: true,
  getSetting: jest.fn(async (key: string) => {
    if (key === "DLP_ENABLED") return { value: "true" };
    if (key === "DLP_BYPASS_ROLES") return { value: "[]" };
    return { value: "" };
  }),
}));
jest.mock("../../services/eventLogService", () => ({
  __esModule: true,
  logEvent: jest.fn(async () => undefined),
}));
// Force the built-in pattern fallback (no DB patterns) so the masking is
// deterministic and the real scanContentAsync path is exercised.
jest.mock("../../services/dlpPatternService", () => ({
  __esModule: true,
  getActiveCompiledPatterns: jest.fn(async () => {
    throw new Error("pattern db unavailable");
  }),
  logDbFallback: jest.fn(),
}));
jest.mock("../../services/privacyLedgerService", () => {
  const actual = jest.requireActual("../../services/privacyLedgerService");
  return {
    __esModule: true,
    ...actual,
    recordProviderCall: jest.fn(async () => undefined),
  };
});
jest.mock("../../services/costQuotaService", () => ({
  __esModule: true,
  reserveCostQuota: jest.fn(async () => ({ holdId: "hold-1", estimateCents: 0 })),
  settleCostHold: jest.fn(async () => undefined),
}));
jest.mock("../../services/jobQueue", () => ({
  __esModule: true,
  send: jest.fn(async () => "job-1"),
  getBoss: jest.fn(),
  createQueue: jest.fn(),
  schedule: jest.fn(),
}));
jest.mock("../../services/storageProvider", () => ({
  __esModule: true,
  getStorageProvider: jest.fn(async () => ({
    put: jest.fn(async (_path: string, key: string) => ({ key, size: 120 })),
  })),
}));
jest.mock("../../services/storage/userStorageKeys", () => ({
  __esModule: true,
  buildUserStorageKey: jest.fn(async ({ filename }: { filename: string }) => filename),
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
  normalizeImage: jest.fn(async () => ({
    tempPath: "/tmp/simmetric-image-dlp.png",
    mimeType: "image/png",
    width: 512,
    height: 512,
    sizeBytes: 120,
  })),
  removeNormalizedImage: jest.fn(async () => undefined),
}));

// Phase 264 (IMG-03, D-14): the byte-quota gates are a sibling service and not
// the subject of this DLP suite — pass through so usage never refuses.
jest.mock("../../services/images/imageQuotaService", () => ({
  __esModule: true,
  resolveImageQuota: jest.fn(async () => ({ usedBytes: 0, capBytes: null })),
  assertImageQuotaAtSubmit: jest.fn(async () => undefined),
  imageBytesFit: jest.fn(async () => true),
}));

import { maskPayload, PRIVACY_PAYLOAD_CAP } from "../../services/privacyLedgerService";
import { recordProviderCall } from "../../services/privacyLedgerService";
import { getActiveCompiledPatterns } from "../../services/dlpPatternService";
import { createImageRequest } from "../../services/images/imageService";
import { processImageJob } from "../../services/images/imageJob";
import { a1111Adapter } from "../../services/images/a1111Adapter";
import { registerFilter, _clearAllFilters } from "../../filters/filterRegistry";
import { dlpPlugin } from "../../filters/plugins/dlp";

const mockLedger = recordProviderCall as jest.Mock;
const mockGenerate = a1111Adapter.generate as jest.Mock;
const mockGetPatterns = getActiveCompiledPatterns as jest.Mock;

const PROVIDER = {
  id: "provider-1",
  organizationId: "org-1",
  kind: "image",
  imageEngine: "a1111",
  isEnabled: true,
  baseUrl: "http://127.0.0.1:7860",
  apiKey: null,
};

let dbRows: Array<Record<string, unknown>> = [];
let nextId = 1;

beforeAll(() => {
  _clearAllFilters();
  registerFilter(dlpPlugin);
});

afterAll(() => {
  _clearAllFilters();
});

beforeEach(() => {
  jest.clearAllMocks();
  dbRows = [];
  nextId = 1;

  // Default: the DB pattern service is unreachable, so the built-in
  // DB-free fallback is the deterministic scan (see the mock factory above).
  // Individual tests may override for their duration; this re-arms the
  // default before every case.
  mockGetPatterns.mockImplementation(async () => {
    throw new Error("pattern db unavailable");
  });

  mockWorkspace.findFirst.mockResolvedValue({ organizationId: "org-1" });
  mockProviderModel.findFirst.mockResolvedValue({
    id: "model-1",
    name: "sd15",
    isImage: true,
    isEnabled: true,
    pricePerImage: null,
    currency: "USD",
    provider: PROVIDER,
  });
  mockProvider.findUnique.mockResolvedValue(PROVIDER);
  mockGenerate.mockResolvedValue([{ bytes: Buffer.from("png"), mime: "image/png" }]);

  mockGeneratedImage.create.mockImplementation(
    async (args: { data: Record<string, unknown> }) => {
      const row = {
        ...(args.data as Record<string, unknown>),
        id: `row-${nextId++}`,
        createdAt: new Date(),
        cancelRequestedAt: null,
        deletedAt: null,
        storageKey: null,
        mimeType: null,
        sizeBytes: null,
        width: null,
        height: null,
        costCents: 0,
        errorCode: null,
      };
      dbRows.push(row);
      return row;
    },
  );
  mockGeneratedImage.findMany.mockImplementation(async () => dbRows.map((row) => ({ ...row })));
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
          !where.id.in.includes(row.id as string)
        )
          continue;
        if (where.requestId !== undefined && row.requestId !== where.requestId) continue;
        if (where.status?.in && !where.status.in.includes(row.status as string)) continue;
        if (where.status?.notIn && where.status.notIn.includes(row.status as string)) continue;
        Object.assign(row, args.data);
        count += 1;
      }
      return { count };
    },
  );
});

describe("image prompt DLP (D-07)", () => {
  it("masks the prompt and negative prompt before the adapter and persists only the masked text", async () => {
    const rawPrompt = "contact alice@example.com now";
    const rawNegative = "avoid card 4111 1111 1111 1111";

    const result = await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: rawPrompt,
      negativePrompt: rawNegative,
      count: 1,
    });

    const row = dbRows[0]!;
    expect(row.prompt).toBe("contact [REDACTED] now");
    expect(row.prompt).not.toContain("alice@example.com");
    expect(row.negativePrompt).toBe("avoid card [REDACTED]");
    expect(row.negativePrompt).not.toContain("4111");

    await processImageJob({ requestId: result.requestId });

    // The adapter sees the masked prompt, never the raw one.
    expect(mockGenerate).toHaveBeenCalledTimes(1);
    const adapterParams = mockGenerate.mock.calls[0]![0] as {
      prompt: string;
      negativePrompt?: string;
    };
    expect(adapterParams.prompt).toBe("contact [REDACTED] now");
    expect(adapterParams.negativePrompt).toBe("avoid card [REDACTED]");

    // The ledger payload is the masked prompt, under the 64 KiB cap.
    expect(mockLedger).toHaveBeenCalledTimes(1);
    const ledgerArgs = mockLedger.mock.calls[0]![0] as {
      payload: string;
      bytes: number;
      ctx: { pipeline: string };
    };
    expect(ledgerArgs.payload).toBe("contact [REDACTED] now");
    expect(ledgerArgs.bytes).toBe(
      Buffer.byteLength("contact [REDACTED] now", "utf8"),
    );
    expect(ledgerArgs.bytes).toBeLessThanOrEqual(PRIVACY_PAYLOAD_CAP);
    expect(ledgerArgs.ctx.pipeline).toBe("image");
  });

  it("masks the negative prompt through the org DLP patterns that maskPayload misses", async () => {
    // A custom organizational pattern — the DB-free maskPayload scanner knows
    // nothing about it, but the inlet/DLP choke point does.
    const customPatterns = [
      { type: "org_codename", regex: /PROJECT-FALCON-\d+/g },
    ];
    mockGetPatterns.mockImplementation(async () => customPatterns);

    const rawNegative = "avoid PROJECT-FALCON-42 render";

    // The sibling-path regression: maskPayload alone leaves the org token in
    // clear (this is exactly why the negative prompt must ride runInlet).
    expect(maskPayload(rawNegative)).toBe(rawNegative);

    await createImageRequest({
      workspaceId: "workspace-1",
      userId: "user-1",
      chatId: "chat-1",
      modelId: "model-1",
      prompt: "a clean prompt",
      negativePrompt: rawNegative,
      count: 1,
    });

    const row = dbRows[0]!;
    expect(row.negativePrompt).toBe("avoid [REDACTED] render");
    expect(row.negativePrompt).not.toContain("PROJECT-FALCON");
  });
});
