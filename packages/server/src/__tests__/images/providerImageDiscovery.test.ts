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
import {
  IMAGE_MAX_DISCOVERED_MODELS,
  IMAGE_MAX_RESPONSE_BYTES,
} from "@simmetric-chat/shared";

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

// The egress guard reads process.env by default; each test that flips the
// switch restores the ambient value so CI's air-gap run is unaffected.
const ORIGINAL_EGRESS = process.env.NETWORK_EGRESS_BLOCKED;

beforeEach(() => {
  jest.clearAllMocks();
  mockAxiosGet.mockReset();
  mockAxiosPost.mockReset();
});

afterEach(() => {
  if (ORIGINAL_EGRESS === undefined) {
    delete process.env.NETWORK_EGRESS_BLOCKED;
  } else {
    process.env.NETWORK_EGRESS_BLOCKED = ORIGINAL_EGRESS;
  }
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
      // IN-01: discovery initializes the per-image price to the documented
      // default 0 — never NULL — while the update arm leaves an admin's price
      // untouched (pricing is absent from it).
      expect(upsert.create.pricePerImage).toBe(0);
      expect(upsert.update).not.toHaveProperty("pricePerImage");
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

describe("refreshModels — image discovery egress (F7)", () => {
  beforeEach(() => {
    // The air-gap switch is ON; the guard reads process.env at call time.
    process.env.NETWORK_EGRESS_BLOCKED = "1";
    (prisma.providerModel.upsert as jest.Mock).mockResolvedValue({});
    (prisma.provider.update as jest.Mock).mockResolvedValue({});
  });

  it("blocks an openai image provider pointing at a public destination before any HTTP call", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...a1111Row,
      imageEngine: "openai",
      // TEST-NET-3 public literal: classification needs no DNS.
      baseUrl: "http://203.0.113.10:8000/v1",
    });

    await expect(refreshModels("p-img")).rejects.toMatchObject({
      code: "image.egress_blocked",
    });
    expect(mockAxiosGet).not.toHaveBeenCalled();
    // refreshModels records the refusal in lastError before rethrowing.
    expect(prisma.provider.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastError: expect.stringMatching(/air-gap/i),
        }),
      }),
    );
  });

  it("blocks an a1111 image provider pointing at a public destination before any HTTP call", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...a1111Row,
      imageEngine: "a1111",
      baseUrl: "http://203.0.113.10:7860",
    });

    await expect(refreshModels("p-img")).rejects.toMatchObject({
      code: "image.egress_blocked",
    });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("still discovers a loopback a1111 engine under the air-gap switch", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(a1111Row);
    mockAxiosGet.mockResolvedValue({ data: [{ model_name: "local-model" }] });

    await refreshModels("p-img");

    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(prisma.providerModel.upsert).toHaveBeenCalledTimes(1);
  });
});

describe("refreshModels — remote image discovery is pinned (WR-04)", () => {
  beforeEach(() => {
    (prisma.providerModel.upsert as jest.Mock).mockResolvedValue({});
    (prisma.provider.update as jest.Mock).mockResolvedValue({});
  });

  it("pins the OpenAI image discovery GET: proxy off, no redirects, byte-capped", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...a1111Row,
      imageEngine: "openai",
      baseUrl: "http://127.0.0.1:8000/v1",
    });
    mockAxiosGet.mockResolvedValue({ data: { data: [{ id: "gpt-image-1" }] } });

    await refreshModels("p-img");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "http://127.0.0.1:8000/v1/models",
      expect.objectContaining({
        proxy: false,
        maxRedirects: 0,
        maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
        maxBodyLength: IMAGE_MAX_RESPONSE_BYTES,
        httpAgent: expect.anything(),
      }),
    );
  });

  it("pins the Gemini image discovery GET with the same posture", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...a1111Row,
      imageEngine: "gemini",
      baseUrl: "http://127.0.0.1:8000",
      apiKey: "enc:goog-key",
    });
    mockAxiosGet.mockResolvedValue({ data: { models: [] } });

    await refreshModels("p-img");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "http://127.0.0.1:8000/v1beta/models",
      expect.objectContaining({
        proxy: false,
        maxRedirects: 0,
        maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
        maxBodyLength: IMAGE_MAX_RESPONSE_BYTES,
        httpAgent: expect.anything(),
      }),
    );
  });
});

describe("refreshModels — bounded discovery response (F8)", () => {
  beforeEach(() => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(a1111Row);
    (prisma.providerModel.upsert as jest.Mock).mockResolvedValue({});
    (prisma.provider.update as jest.Mock).mockResolvedValue({});
  });

  it("bounds the A1111 discovery response with the shared byte cap", async () => {
    mockAxiosGet.mockResolvedValue({ data: [{ model_name: "only" }] });

    await refreshModels("p-img");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "http://127.0.0.1:7860/sdapi/v1/sd-models",
      expect.objectContaining({
        maxContentLength: IMAGE_MAX_RESPONSE_BYTES,
        maxBodyLength: IMAGE_MAX_RESPONSE_BYTES,
      }),
    );
  });

  it("caps the number of discovered rows before the upsert loop", async () => {
    const payload = Array.from(
      { length: IMAGE_MAX_DISCOVERED_MODELS + 7 },
      (_, i) => ({ model_name: `m-${i}` }),
    );
    mockAxiosGet.mockResolvedValue({ data: payload });

    const count = await refreshModels("p-img");

    expect(count).toBe(IMAGE_MAX_DISCOVERED_MODELS);
    expect(prisma.providerModel.upsert).toHaveBeenCalledTimes(
      IMAGE_MAX_DISCOVERED_MODELS,
    );
  });
});
