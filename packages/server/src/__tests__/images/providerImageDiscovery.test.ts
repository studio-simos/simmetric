// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 263 (IMG-01, D-04) — image provider discovery.
 *
 * The kind==="image" branch must run BEFORE effectiveProviderType (an A1111
 * provider is `generic` with no chat protocol), dispatch on the engine, mark
 * every discovered model isImage, and keep the chat arms byte-identical. The
 * A1111 discovery URL goes through the same SSRF guard + pinned agent the
 * generation adapter uses, so a cloud-metadata literal is rejected before any
 * HTTP call.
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

const mockAxiosGet = jest.fn();
const mockAxiosPost = jest.fn();
jest.mock("axios", () => ({
  __esModule: true,
  default: { get: mockAxiosGet, post: mockAxiosPost },
}));

// providerService also loads ollamaClient, which binds the ledger seam.
jest.mock("../../services/privacyLedgerService", () => ({
  __esModule: true,
  recordProviderCall: jest.fn(),
  recordPrivacyLedgerEntry: jest.fn(),
  maskPayload: (text: string) => text,
  truncateHead: (text: string) => text,
}));

import prisma from "../../utils/prisma";

const { refreshModels, createProvider } = jest.requireActual(
  "../../services/providerService",
) as typeof import("../../services/providerService");

const a1111Row = {
  id: "p-img",
  name: "Local A1111",
  type: "generic",
  endpointType: null,
  kind: "image",
  imageEngine: "a1111",
  baseUrl: "http://127.0.0.1:7860",
  apiKey: null,
  isEnabled: true,
  organizationId: "org-1",
  models: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAxiosGet.mockReset();
  mockAxiosPost.mockReset();
});

describe("refreshModels — image branch (D-04)", () => {
  it("creates an A1111 generic provider with a null endpointType and discovers isImage models", async () => {
    (prisma.provider.create as jest.Mock).mockResolvedValue(a1111Row);
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(a1111Row);
    (prisma.providerModel.upsert as jest.Mock).mockResolvedValue({});
    (prisma.provider.update as jest.Mock).mockResolvedValue(a1111Row);
    mockAxiosGet.mockResolvedValue({
      data: [{ model_name: "dreamshaper_8" }, { title: "SDXL base" }],
    });

    await createProvider(
      {
        name: "Local A1111",
        type: "generic",
        kind: "image",
        imageEngine: "a1111",
        baseUrl: "http://127.0.0.1:7860",
      },
      "org-1",
    );

    // Persistence: kind/engine land, and a generic image row keeps a null
    // endpointType (its dispatch key is imageEngine, not a chat protocol).
    expect(prisma.provider.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "image",
          imageEngine: "a1111",
          endpointType: null,
        }),
      }),
    );

    // Discovery: pinned-agent GET of the A1111 model list.
    expect(mockAxiosGet).toHaveBeenCalledWith(
      "http://127.0.0.1:7860/sdapi/v1/sd-models",
      expect.objectContaining({ proxy: false, maxRedirects: 0, timeout: 15000 }),
    );

    // Both create and update arms mark the rows as image models, and A1111 is
    // a local engine.
    expect(prisma.providerModel.upsert).toHaveBeenCalledTimes(2);
    const upserts = (prisma.providerModel.upsert as jest.Mock).mock.calls.map((c) => c[0]);
    const names = upserts.map((u) => u.where.providerId_name.name).sort();
    expect(names).toEqual(["SDXL base", "dreamshaper_8"]);
    for (const upsert of upserts) {
      expect(upsert.create.isImage).toBe(true);
      expect(upsert.update.isImage).toBe(true);
      expect(upsert.create.isLocal).toBe(true);
      expect(upsert.create.organizationId).toBe("org-1");
    }

    // Discovery succeeded: the row is not left with a lastError.
    expect(prisma.provider.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lastError: null }) }),
    );
  });

  it("fails an image provider with no engine with an explicit message", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...a1111Row,
      imageEngine: null,
    });
    (prisma.provider.update as jest.Mock).mockResolvedValue({});

    await expect(refreshModels("p-img")).rejects.toThrow(/no image engine/i);
    expect(mockAxiosGet).not.toHaveBeenCalled();
    expect(prisma.provider.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lastError: expect.stringMatching(/no image engine/i) }),
      }),
    );
  });

  it("rejects an A1111 discovery URL pointing at a cloud-metadata literal before any call", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...a1111Row,
      baseUrl: "http://169.254.169.254",
    });
    (prisma.provider.update as jest.Mock).mockResolvedValue({});

    await expect(refreshModels("p-img")).rejects.toThrow(/not allowed/i);
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("keeps a text provider on the existing chat discovery arm", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...a1111Row,
      id: "p-text",
      type: "openai",
      kind: "text",
      imageEngine: null,
      endpointType: null,
      baseUrl: "http://llmster:1234/v1",
    });
    (prisma.providerModel.upsert as jest.Mock).mockResolvedValue({});
    (prisma.provider.update as jest.Mock).mockResolvedValue({});
    mockAxiosGet.mockResolvedValue({ data: { data: [{ id: "gpt-4o" }] } });

    await refreshModels("p-text");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "http://llmster:1234/v1/models",
      expect.objectContaining({ headers: {}, timeout: 15000 }),
    );
    const upsert = (prisma.providerModel.upsert as jest.Mock).mock.calls[0][0];
    expect(upsert.create.isImage).toBe(false);
    expect(upsert.update.isImage).toBe(false);
  });
});
