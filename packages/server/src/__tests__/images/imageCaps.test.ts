// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-02, D-02) — the service-layer cap enforcement (F2).
 *
 * The route validates `imageRequestSchema`, but the service is also called
 * directly (and Phase 263-03's routes pass it resolved values). Every
 * out-of-range count/axis/steps/cfgScale/seed must be REJECTED with the
 * shared typed error before any DB read, provider resolution or enqueue —
 * never silently clamped.
 */

import "../helpers/setupEnv";

jest.mock("../../utils/prisma", () => ({
  __esModule: true,
  default: {
    workspace: { findFirst: jest.fn() },
    providerModel: { findFirst: jest.fn() },
    generatedImage: { create: jest.fn() },
    $transaction: jest.fn(),
  },
}));

jest.mock("../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));
jest.mock("../../filters/filterChain", () => ({
  __esModule: true,
  runInlet: jest.fn(async (ctx: { message: string }) => ctx),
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

import { IMAGE_MAX_COUNT } from "@simmetric-chat/shared";
import prisma from "../../utils/prisma";
import { createImageRequest, type CreateImageRequestInput } from "../../services/images/imageService";

const mockWorkspace = prisma.workspace as unknown as { findFirst: jest.Mock };

const BASE: CreateImageRequestInput = {
  workspaceId: "workspace-1",
  userId: "user-1",
  chatId: "chat-1",
  modelId: "model-1",
  prompt: "a red fox",
  count: 1,
};

function request(overrides: Partial<CreateImageRequestInput> = {}) {
  return createImageRequest({ ...BASE, ...overrides });
}

beforeEach(() => {
  jest.clearAllMocks();
  // A valid request reaches the workspace lookup; a rejected one must not.
  mockWorkspace.findFirst.mockResolvedValue(null);
});

describe("createImageRequest cap enforcement (F2)", () => {
  it.each([
    ["count 0", { count: 0 }],
    [`count ${IMAGE_MAX_COUNT + 1}`, { count: IMAGE_MAX_COUNT + 1 }],
    ["non-integer count", { count: 1.5 }],
    ["width without height", { width: 512 }],
    ["height without width", { height: 512 }],
    ["width below the minimum", { width: 63, height: 512 }],
    ["width above the maximum", { width: 4097, height: 512 }],
    ["pixel-flood dimensions", { width: 4097, height: 4097 }],
    ["steps 0", { steps: 0 }],
    ["steps above the maximum", { steps: 151 }],
    ["cfgScale below zero", { cfgScale: -1 }],
    ["cfgScale above the maximum", { cfgScale: 31 }],
    ["negative seed", { seed: -1 }],
  ] as Array<[string, Partial<CreateImageRequestInput>]>)(
    "rejects %s before touching the database",
    async (_label, overrides) => {
      await expect(request(overrides)).rejects.toMatchObject({
        code: "image.invalid_parameters",
      });
      expect(mockWorkspace.findFirst).not.toHaveBeenCalled();
    },
  );

  it("accepts the boundary values and proceeds to workspace resolution", async () => {
    await expect(
      request({ count: IMAGE_MAX_COUNT, width: 64, height: 64, steps: 150, cfgScale: 30, seed: 0 }),
    ).rejects.toMatchObject({
      code: "image.invalid_parameters",
      message: "The image workspace could not be resolved",
    });
    expect(mockWorkspace.findFirst).toHaveBeenCalledTimes(1);
  });
});
