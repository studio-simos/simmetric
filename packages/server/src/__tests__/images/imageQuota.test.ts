// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 264 (IMG-03, D-12) — per-workspace image quota resolution.
 *
 * Pins the ONE MB→bytes mapping: a positive finite value becomes
 * `MB × 1024 × 1024`; a stored `""`/`0` is unlimited (`null`); the seeded
 * `"1024"` default is 1 GiB; the used sum is the integer aggregate over
 * non-deleted rows only. Also pins that the generic bulk settings schema
 * refuses both image keys (their dedicated route is the sole write path).
 */
// @ts-nocheck

import "../helpers/setupEnv";

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("../helpers/mockPrisma");
  return {
    __esModule: true,
    default: createMockPrisma().prisma,
    withSoftDelete: (where: any) => where,
  };
});

jest.mock("../../services/systemConfigService", () => ({
  seedConfigDefaults: jest.fn(),
  getSetting: jest.fn(() => ({ value: "1024" })),
}));

import { bulkSetConfigSchema } from "@simmetric-chat/shared";
import {
  assertImageQuotaAtSubmit,
  imageBytesFit,
  resolveImageQuota,
} from "../../services/images/imageQuotaService";
import { ImageEngineError } from "../../services/images/types";
import { getSetting } from "../../services/systemConfigService";
import prisma from "../../utils/prisma";

const MB = 1024 * 1024;
const WS_ID = "aaaaaaaa-0000-4000-8000-0000000000aa";

beforeEach(() => {
  jest.clearAllMocks();
  (getSetting as jest.Mock).mockResolvedValue({ value: "1024" });
  (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
    _sum: { sizeBytes: 0 },
  });
});

describe("resolveImageQuota", () => {
  it("converts a positive MB cap to bytes and sums non-deleted rows", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "512" });
    (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
      _sum: { sizeBytes: 1234 },
    });

    const quota = await resolveImageQuota(WS_ID);

    expect(quota).toEqual({ usedBytes: 1234, capBytes: 512 * MB });
    expect(getSetting).toHaveBeenCalledWith("image_quota_mb");
    expect(prisma.generatedImage.aggregate).toHaveBeenCalledWith({
      where: { workspaceId: WS_ID, deletedAt: null },
      _sum: { sizeBytes: true },
    });
  });

  it("resolves the seeded 1024 default to a 1 GiB cap", async () => {
    const quota = await resolveImageQuota(WS_ID);
    expect(quota.capBytes).toBe(1024 * MB);
  });

  it("treats an explicitly stored empty value as unlimited", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "" });
    expect((await resolveImageQuota(WS_ID)).capBytes).toBeNull();
  });

  it("treats an explicitly stored 0 as unlimited", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "0" });
    expect((await resolveImageQuota(WS_ID)).capBytes).toBeNull();
  });

  it("reports zero used bytes when the aggregate sum is null", async () => {
    (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
      _sum: { sizeBytes: null },
    });
    expect((await resolveImageQuota(WS_ID)).usedBytes).toBe(0);
  });
});

describe("bulkSetConfigSchema (image keys are dedicated-route only)", () => {
  function messagesFor(key: string): string[] {
    const result = bulkSetConfigSchema.safeParse({
      configs: [{ key, value: "2048" }],
    });
    expect(result.success).toBe(false);
    return result.success ? [] : result.error.issues.map((issue) => issue.message);
  }

  it("rejects image_retention_days with the dedicated-route message", () => {
    expect(
      messagesFor("image_retention_days").some((message) =>
        message.includes("PUT /api/system/settings/images"),
      ),
    ).toBe(true);
  });

  it("rejects image_quota_mb with the dedicated-route message", () => {
    expect(
      messagesFor("image_quota_mb").some((message) =>
        message.includes("PUT /api/system/settings/images"),
      ),
    ).toBe(true);
  });

  it("still accepts an unrelated key", () => {
    const result = bulkSetConfigSchema.safeParse({
      configs: [{ key: "chat_message_retention_days", value: "30" }],
    });
    expect(result.success).toBe(true);
  });
});

describe("assertImageQuotaAtSubmit (D-14 submit seam)", () => {
  it("throws image.quota_exceeded when usage is already at the cap", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "1" });
    (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
      _sum: { sizeBytes: 1 * MB },
    });

    await expect(assertImageQuotaAtSubmit(WS_ID)).rejects.toMatchObject({
      code: "image.quota_exceeded",
      name: "ImageEngineError",
    });
  });

  it("allows a workspace one byte under the cap", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "1" });
    (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
      _sum: { sizeBytes: 1 * MB - 1 },
    });

    await expect(assertImageQuotaAtSubmit(WS_ID)).resolves.toBeUndefined();
  });

  it("never throws for an unlimited workspace", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "" });
    (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
      _sum: { sizeBytes: 10 * MB },
    });

    await expect(assertImageQuotaAtSubmit(WS_ID)).resolves.toBeUndefined();
  });

  it("throws the shared typed error (not a plain Error)", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "1" });
    (prisma.generatedImage.aggregate as jest.Mock).mockResolvedValue({
      _sum: { sizeBytes: 1 * MB },
    });

    await expect(assertImageQuotaAtSubmit(WS_ID)).rejects.toBeInstanceOf(ImageEngineError);
  });
});

describe("imageBytesFit (D-14 persist seam)", () => {
  function fakeTx(usedBytes: number) {
    return {
      $queryRawUnsafe: jest.fn(async () => [{ "pg_advisory_xact_lock": null }]),
      generatedImage: {
        aggregate: jest.fn(async () => ({ _sum: { sizeBytes: usedBytes } })),
      },
    };
  }

  it("allows usage that lands exactly on the cap", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "1" });
    const tx = fakeTx(1 * MB - 100);

    await expect(imageBytesFit(WS_ID, 100, tx as never)).resolves.toBe(true);
    expect(tx.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    expect(tx.$queryRawUnsafe.mock.calls[0][0]).toContain("pg_advisory_xact_lock");
    expect(tx.$queryRawUnsafe.mock.calls[0][1]).toBe(WS_ID);
  });

  it("refuses one byte above the cap", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "1" });
    const tx = fakeTx(1 * MB - 100);

    await expect(imageBytesFit(WS_ID, 101, tx as never)).resolves.toBe(false);
  });

  it("reads the aggregate through the supplied transaction client", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "1" });
    const tx = fakeTx(0);

    await imageBytesFit(WS_ID, 10, tx as never);
    expect(tx.generatedImage.aggregate).toHaveBeenCalledWith({
      where: { workspaceId: WS_ID, deletedAt: null },
      _sum: { sizeBytes: true },
    });
    // The global client is not consulted from the persist gate.
    expect(prisma.generatedImage.aggregate).not.toHaveBeenCalled();
  });

  it("always fits an unlimited workspace", async () => {
    (getSetting as jest.Mock).mockResolvedValue({ value: "0" });
    const tx = fakeTx(Number.MAX_SAFE_INTEGER);

    await expect(imageBytesFit(WS_ID, 5, tx as never)).resolves.toBe(true);
  });
});
