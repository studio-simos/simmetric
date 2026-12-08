// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-01, T-263-17) — chat isolation of image providers.
 *
 * Image providers and image models must never reach the chat surface: the
 * available-models picker filters both, the resolver's default and any-enabled
 * arms carry the kind text filter, an explicitly requested image provider is
 * refused, and the default selectors reject image rows.
 */

jest.mock("../../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./../helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});
jest.mock("../../services/encryptionService", () => ({
  encrypt: (t: string) => `enc:${t}`,
  decrypt: (t: string) => t.replace("enc:", ""),
}));
jest.mock("../../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock("../../services/userModelService", () => ({
  getModelAccessContext: jest.fn(async () => ({ mode: "all", allowed: new Set() })),
  isModelEnabledForUser: jest.fn(),
}));
jest.mock("../../services/userProviderKeyService", () => ({
  resolveUserProviderKey: jest.fn(async () => null),
}));
jest.mock("axios", () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));
jest.mock("../../services/privacyLedgerService", () => ({
  __esModule: true,
  recordProviderCall: jest.fn(),
  recordPrivacyLedgerEntry: jest.fn(),
  maskPayload: (text: string) => text,
  truncateHead: (text: string) => text,
}));

import prisma from "../../utils/prisma";

const {
  listAvailableProviders,
  resolveProviderConfig,
  setDefaultProvider,
  setDefaultModel,
  IMAGE_PROVIDER_DEFAULT_MESSAGE,
  IMAGE_MODEL_DEFAULT_MESSAGE,
} = jest.requireActual("../../services/providerService") as typeof import(
  "../../services/providerService"
);

const textModel = {
  id: "m-text",
  name: "gpt-4o",
  displayName: null,
  isLocal: false,
  isEnabled: true,
  isAvailable: true,
  isOcr: false,
  isEmbedding: false,
  isImage: false,
};
const imageModel = {
  id: "m-img",
  name: "dreamshaper_8",
  displayName: null,
  isLocal: true,
  isEnabled: true,
  isAvailable: true,
  isOcr: false,
  isEmbedding: false,
  isImage: true,
};
const textProvider = {
  id: "p-text",
  name: "OpenAI",
  type: "openai",
  kind: "text",
  imageEngine: null,
  baseUrl: "https://api.openai.com",
  apiKey: "enc:sk-test",
  isEnabled: true,
  isDefault: false,
  models: [textModel],
};
const imageProvider = {
  id: "p-img",
  name: "Local A1111",
  type: "generic",
  endpointType: null,
  kind: "image",
  imageEngine: "a1111",
  baseUrl: "http://127.0.0.1:7860",
  apiKey: null,
  isEnabled: true,
  isDefault: false,
  models: [imageModel],
};

beforeEach(() => {
  jest.clearAllMocks();
});

describe("listAvailableProviders — image rows never reach the chat picker", () => {
  it("returns only text providers and non-image models, and filters in the query", async () => {
    (prisma.provider.findMany as jest.Mock).mockResolvedValue([
      textProvider,
      imageProvider,
      { ...textProvider, id: "p-mixed", models: [textModel, imageModel] },
    ]);

    const result = await listAvailableProviders();

    // Defense in depth: even a pre-loaded (or mocked) image row is dropped,
    // and a text provider's image model is not served as a chat model.
    expect(result.map((p) => p.id)).toEqual(["p-text", "p-mixed"]);
    expect(result[1]!.models.map((m: { name: string }) => m.name)).toEqual(["gpt-4o"]);

    const query = (prisma.provider.findMany as jest.Mock).mock.calls[0][0];
    expect(query.where).toEqual(expect.objectContaining({ isEnabled: true, kind: "text" }));
    expect(query.include.models.where).toEqual(
      expect.objectContaining({ isImage: false }),
    );
  });
});

describe("resolveProviderConfig — the chat resolver cannot select an image row", () => {
  it("default and any-enabled arms carry the kind text filter", async () => {
    (prisma.provider.findFirst as jest.Mock)
      .mockResolvedValueOnce(null) // default arm: DB kind filter excludes the image row
      .mockResolvedValueOnce(textProvider); // any-enabled arm

    const config = await resolveProviderConfig();

    // Tier 3 (any enabled provider) intentionally omits providerId; the model
    // is the proof the text row won.
    expect(config?.model).toBe("gpt-4o");
    const calls = (prisma.provider.findFirst as jest.Mock).mock.calls;
    expect(calls.length).toBe(2);
    for (const [args] of calls) {
      expect(args.where).toEqual(expect.objectContaining({ isEnabled: true, kind: "text" }));
      expect(args.include.models.where).toEqual(
        expect.objectContaining({ isImage: false }),
      );
    }
  });

  it("an explicitly requested image provider is refused instead of throwing on its missing chat protocol", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(imageProvider);
    (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

    const config = await resolveProviderConfig("p-img", "dreamshaper_8");

    expect(config).toBeNull();
    expect(prisma.provider.updateMany).not.toHaveBeenCalled();
  });

  it("an image model on an otherwise text provider is not selectable by name", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...textProvider,
      models: [textModel, imageModel],
    });
    (prisma.provider.findFirst as jest.Mock).mockResolvedValue(null);

    const config = await resolveProviderConfig("p-text", "dreamshaper_8");

    // The named model is not a chat model; the strict resolver would report it
    // missing. Here the lenient resolver may degrade, but never to the image row.
    expect(config?.model).not.toBe("dreamshaper_8");
  });
});

describe("setDefaultProvider / setDefaultModel — image rows are rejected", () => {
  it("rejects a kind image provider as the chat default", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ kind: "image" });

    await expect(setDefaultProvider("p-img")).rejects.toThrow(IMAGE_PROVIDER_DEFAULT_MESSAGE);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects an isImage model as the chat default", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue({
      ...imageModel,
      provider: { kind: "text" },
    });

    await expect(setDefaultModel("m-img")).rejects.toThrow(IMAGE_MODEL_DEFAULT_MESSAGE);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects a model whose parent provider is an image provider", async () => {
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue({
      ...textModel,
      provider: { kind: "image" },
    });

    await expect(setDefaultModel("m-text")).rejects.toThrow(IMAGE_MODEL_DEFAULT_MESSAGE);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("still promotes a plain text provider and model", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ kind: "text" });
    (prisma.providerModel.findUnique as jest.Mock).mockResolvedValue({
      ...textModel,
      provider: { kind: "text" },
    });
    // The array-form $transaction resolves the operations the service built
    // (the shared helper's thunk form does not match Prisma's promise form).
    (prisma.$transaction as jest.Mock).mockResolvedValue([{}, {}]);
    (prisma.provider.updateMany as jest.Mock).mockResolvedValue({ count: 0 });
    (prisma.provider.update as jest.Mock).mockResolvedValue(textProvider);
    Object.assign(prisma.providerModel, {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    });
    (prisma.providerModel.update as jest.Mock).mockResolvedValue(textModel);

    await setDefaultProvider("p-text");
    await setDefaultModel("m-text");

    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });
});
