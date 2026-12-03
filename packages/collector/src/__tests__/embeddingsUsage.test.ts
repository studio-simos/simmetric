// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 216 (D-02/COST-01) — cloud-embedding metering capture:
 * OpenAIEmbeddingProvider.embed returns { embeddings, usage? } with the
 * response's usage.prompt_tokens (previously DISCARDED at embeddings.ts:241);
 * local/ollama/HF arms omit it (local-first: $0 real — never a fallback row).
 * PER-CALL capture: the provider cache may share one instance across
 * concurrent ingests — per-call attribution is the race-free shape.
 */

jest.mock("axios", () => ({
  get: jest.fn(async (url: string) => {
    if (url.includes("embedding-config")) {
      return {
        data: { providerId: "prov-emb-1", model: "text-embedding-3-small", type: "openai", baseUrl: null, apiKey: "sk-test" },
      };
    }
    return { data: null };
  }),
}));

const mockGlobalFetch = jest.fn();

describe("Phase 216 — embedding usage capture (D-02)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global as unknown as { fetch: unknown }).fetch = mockGlobalFetch;
    jest.resetModules();
  });

  it("openai arm: captures the REAL usage.prompt_tokens (per-call) and returns embeddings", async () => {
    const { getEmbeddingProvider } = await import("../services/embeddings");
    const provider = await getEmbeddingProvider();
    mockGlobalFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        data: [
          { index: 0, embedding: [0.1, 0.2] },
          { index: 1, embedding: [0.3, 0.4] },
        ],
        usage: { prompt_tokens: 1234 },
      }),
    });
    const result = await provider.embed(["one", "two"]);
    expect(result.embeddings).toHaveLength(2);
    expect(result.usage).toEqual({ promptTokens: 1234 });
    expect(mockGlobalFetch).toHaveBeenCalledWith(
      "https://api.openai.com/v1/embeddings",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer sk-test" }),
      }),
    );
  });

  it("openai arm: a response WITHOUT usage omits the field (no fake metering)", async () => {
    const { getEmbeddingProvider } = await import("../services/embeddings");
    const provider = await getEmbeddingProvider();
    mockGlobalFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ data: [{ index: 0, embedding: [0.5, 0.6] }] }),
    });
    const result = await provider.embed(["one"]);
    expect(result.embeddings).toHaveLength(1);
    expect(result.usage).toBeUndefined();
  });

  it("getLastEmbeddingConfig: exposes the resolved providerId for the usage payload", async () => {
    const { getEmbeddingProvider, getLastEmbeddingConfig } = await import("../services/embeddings");
    await getEmbeddingProvider();
    const cfg = getLastEmbeddingConfig();
    expect(cfg?.providerId).toBe("prov-emb-1");
    expect(cfg?.type).toBe("openai");
  });
});
