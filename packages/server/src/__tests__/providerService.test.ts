// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * ProviderService unit tests
 */
jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});
jest.mock("../services/encryptionService", () => ({
  encrypt: (t: string) => `enc:${t}`,
  decrypt: (t: string) => t.replace("enc:", ""),
}));
jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

// Phase 273 (PROV-02): Ollama discovery goes through getOllamaClient().list().
// Mock the factory so the :cloud → isLocal mapping is pinned without network.
jest.mock("../services/ollamaClient", () => {
  const list = jest.fn();
  return {
    __esModule: true,
    getOllamaClient: jest.fn(() => ({ list })),
    __mockList: list,
  };
});

// Mock axios for the Gemini non-streaming handler test.
const mockAxiosPost = jest.fn();
const mockAxiosGet = jest.fn();
jest.mock("axios", () => ({
  __esModule: true,
  default: { post: mockAxiosPost, get: mockAxiosGet },
}));

// Phase 258 (PROV-05): the non-streaming arms must hand `recordProviderCall`
// the SAME URL they called on axios — never a second hand-built string. The
// whole module is mocked (not just the one export) because providerService
// also loads ollamaClient, which binds `recordPrivacyLedgerEntry`.
const mockRecordProviderCall = jest.fn();
jest.mock("../services/privacyLedgerService", () => ({
  __esModule: true,
  recordProviderCall: mockRecordProviderCall,
  recordPrivacyLedgerEntry: jest.fn(),
  maskPayload: (text: string) => text,
  truncateHead: (text: string) => text,
}));

// Re-import after mocks
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
const mockOllamaList = (require("../services/ollamaClient") as { __mockList: jest.Mock }).__mockList;
const mockedGetOllamaClient = (require("../services/ollamaClient") as {
  getOllamaClient: jest.Mock;
}).getOllamaClient;
const {
  isEmbeddingModel,
  resolveProviderConfig,
  callNonStreamingLLM,
  refreshModels,
  createProvider,
  buildGeminiRequestBody,
  extractGeminiText,
  isNativeHandlerPending,
  resolveOllamaUrl,
  effectiveProviderType,
  probeDiscovery,
  probeProviderKey,
  updateProvider,
  deleteProvider,
  refreshOllamaModelsBestEffort,
  resetOllamaCatalogSyncForTests,
} = jest.requireActual("../services/providerService");
import type { ProviderConfig } from "@simmetric-chat/shared";

describe("isEmbeddingModel", () => {
  it("detects Xenova/all-MiniLM-L6-v2 as embedding", () => {
    expect(isEmbeddingModel("Xenova/all-MiniLM-L6-v2")).toBe(true);
  });

  it("detects text-embedding-3-small as embedding", () => {
    expect(isEmbeddingModel("text-embedding-3-small")).toBe(true);
  });

  it("detects bge-large-en-v1.5 as embedding", () => {
    expect(isEmbeddingModel("bge-large-en-v1.5")).toBe(true);
  });

  it("does not detect gemma4:latest as embedding", () => {
    expect(isEmbeddingModel("gemma4:latest")).toBe(false);
  });

  it("does not detect gpt-4 as embedding", () => {
    expect(isEmbeddingModel("gpt-4")).toBe(false);
  });

  it("detects nomic-embed-text as embedding", () => {
    expect(isEmbeddingModel("nomic-embed-text")).toBe(true);
  });
});

describe("resolveProviderConfig", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("reads temperature and maxTokens from the resolved ProviderModel", async () => {
    const mockProvider = {
      id: "p1",
      type: "openai",
      baseUrl: "https://api.openai.com",
      apiKey: "enc:sk-test",
      isEnabled: true,
      models: [
        {
          id: "m1",
          name: "gpt-4",
          isEnabled: true,
          isAvailable: true,
          temperature: 0.5,
          maxTokens: 2048,
        },
      ],
    };
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(mockProvider);

    const config = await resolveProviderConfig("p1", "gpt-4");

    expect(config).not.toBeNull();
    expect(config!.temperature).toBe(0.5);
    expect(config!.maxTokens).toBe(2048);
    expect(config!.model).toBe("gpt-4");
  });

  it("falls back to 0.7 and undefined when model fields are null", async () => {
    const mockProvider = {
      id: "p1",
      type: "ollama",
      baseUrl: "http://ollama:11434",
      apiKey: null,
      isEnabled: true,
      models: [
        {
          id: "m1",
          name: "gemma4:latest",
          isEnabled: true,
          isAvailable: true,
          temperature: null,
          maxTokens: null,
        },
      ],
    };
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(mockProvider);

    const config = await resolveProviderConfig("p1", "gemma4:latest");

    expect(config).not.toBeNull();
    expect(config!.temperature).toBe(0.7);
    expect(config!.maxTokens).toBeUndefined();
  });

  it("resolves from default provider when no explicit providerId is given", async () => {
    const mockProvider = {
      id: "p2",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "enc:key",
      isDefault: true,
      isEnabled: true,
      models: [
        {
          id: "m2",
          name: "claude-sonnet-4-20250514",
          isEnabled: true,
          isAvailable: true,
          temperature: 0.3,
          maxTokens: 4096,
        },
      ],
    };
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.provider.findFirst as jest.Mock).mockResolvedValue(mockProvider);

    const config = await resolveProviderConfig(undefined, "claude-sonnet-4-20250514");

    expect(config).not.toBeNull();
    expect(config!.temperature).toBe(0.3);
    expect(config!.maxTokens).toBe(4096);
  });
});

describe("isNativeHandlerPending", () => {
  it("returns false for gemini (native handler shipped in quick 260723-uzf)", () => {
    expect(isNativeHandlerPending("gemini")).toBe(false);
  });

  it("returns true for xiaomi and minimax (still pending)", () => {
    expect(isNativeHandlerPending("xiaomi")).toBe(true);
    expect(isNativeHandlerPending("minimax")).toBe(true);
  });

  it("returns false for the OpenAI-compatible / legacy types", () => {
    expect(isNativeHandlerPending("openai")).toBe(false);
    expect(isNativeHandlerPending("ollama")).toBe(false);
    expect(isNativeHandlerPending("anthropic")).toBe(false);
    expect(isNativeHandlerPending("openrouter")).toBe(false);
  });

  it("returns false for generic (Phase 258 — it dispatches on endpointType)", () => {
    expect(isNativeHandlerPending("generic")).toBe(false);
  });
});

describe("buildGeminiRequestBody", () => {
  const config: ProviderConfig = {
    type: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com",
    apiKey: "sk-gemini",
    model: "gemini-1.5-pro",
    temperature: 0.4,
    maxTokens: 1024,
  } as ProviderConfig;

  it("maps system message to systemInstruction and assistant role to 'model'", () => {
    const body = buildGeminiRequestBody(
      [
        { role: "system", content: "You are helpful." },
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello!" },
        { role: "user", content: "How are you?" },
      ],
      config,
    );
    expect(body.systemInstruction).toEqual({ parts: [{ text: "You are helpful." }] });
    expect(body.contents).toEqual([
      { role: "user", parts: [{ text: "Hi" }] },
      { role: "model", parts: [{ text: "Hello!" }] },
      { role: "user", parts: [{ text: "How are you?" }] },
    ]);
    expect(body.generationConfig).toEqual({ maxOutputTokens: 1024, temperature: 0.4 });
  });

  it("omits systemInstruction when there is no system message", () => {
    const body = buildGeminiRequestBody([{ role: "user", content: "Hi" }], config);
    expect(body.systemInstruction).toBeUndefined();
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "Hi" }] }]);
  });

  it("omits generationConfig when temperature and maxTokens are absent", () => {
    const minimalConfig = { ...config, temperature: undefined as unknown as number, maxTokens: undefined };
    const body = buildGeminiRequestBody([{ role: "user", content: "Hi" }], minimalConfig);
    expect(body.generationConfig).toBeUndefined();
  });
});

describe("extractGeminiText", () => {
  it("concatenates text across multiple parts", () => {
    const data = {
      candidates: [{ content: { parts: [{ text: "Hello " }, { text: "world" }] } }],
    };
    expect(extractGeminiText(data)).toBe("Hello world");
  });

  it("returns empty string when there are no candidates", () => {
    expect(extractGeminiText({})).toBe("");
    expect(extractGeminiText({ candidates: [] })).toBe("");
  });
});

describe("callNonStreamingLLM (gemini)", () => {
  beforeEach(() => {
    mockAxiosPost.mockReset();
    mockRecordProviderCall.mockClear();
  });

  it("POSTs to generateContent with x-goog-api-key and returns merged text + tokens", async () => {
    mockAxiosPost.mockResolvedValue({
      status: 200,
      data: {
        candidates: [{ content: { parts: [{ text: "Answer" }] } }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 },
      },
    });

    const config: ProviderConfig = {
      type: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      apiKey: "sk-gemini",
      model: "gemini-1.5-pro",
      temperature: 0.7,
      maxTokens: 512,
    } as ProviderConfig;
    const messages = [
      { role: "system" as const, content: "Be brief." },
      { role: "user" as const, content: "Ping" },
    ];

    const result = await callNonStreamingLLM(config, messages, 5000);

    expect(result.content).toBe("Answer");
    expect(result.tokensUsed).toBe(8);
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const [url, body, opts] = mockAxiosPost.mock.calls[0]!;
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent",
    );
    expect(body.systemInstruction).toEqual({ parts: [{ text: "Be brief." }] });
    expect(body.contents).toEqual([{ role: "user", parts: [{ text: "Ping" }] }]);
    expect(opts.headers).toEqual({
      "x-goog-api-key": "sk-gemini",
      "Content-Type": "application/json",
    });
    // Phase 280 (D-06): the Gemini arm records exactly one ledger row with the
    // posted URL, status, byte count and payload.
    expect(mockRecordProviderCall).toHaveBeenCalledTimes(1);
    expect(mockRecordProviderCall).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationUrl: url,
        statusCode: 200,
        bytes: Buffer.byteLength(JSON.stringify(messages), "utf8"),
        payload: JSON.stringify(messages),
      }),
    );
  });
});

// ============================================================================
// Phase 218 — keyless openai-compat lanes (LM Studio / llmster; D-04)
// The preset installs with authMethod "none" → no stored key. The four
// runtime gate sites (discovery/stream/non-stream×2) must work keyless with
// NO Authorization header, while cloud keyless attempts keep the legacy
// fail-fast messages (401/403 mapping — RESEARCH §3/P2).
// ============================================================================
describe("Phase 218 — keyless openai-compat lanes (D-04)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
  });

  const llmsterProvider = {
    id: "p-llmster",
    type: "openai",
    baseUrl: "http://llmster:1234/v1",
    apiKey: null,
    isEnabled: true,
    // quick 261112-osa: the org refreshModels must propagate to every upsert.
    organizationId: "org-llmster",
    models: [],
  };

  it("refreshModels discovers KEYLESS: no Authorization header, models upserted (JIT listing)", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(llmsterProvider);
    mockAxiosGet.mockResolvedValue({
      data: { data: [{ id: "qwen3-4b" }, { id: "text-embedding-nomic-embed-text-v1.5" }] },
    });

    await refreshModels("p-llmster");

    // URL normalized to <root>/v1/models; NO Authorization header keyless.
    expect(mockAxiosGet).toHaveBeenCalledWith(
      "http://llmster:1234/v1/models",
      expect.objectContaining({
        headers: {},
        timeout: 15000,
      }),
    );
    // Both models upserted idempotently; the nomic id is flagged isEmbedding.
    expect(prisma.providerModel.upsert).toHaveBeenCalledTimes(2);
    const upserts = (prisma.providerModel.upsert as jest.Mock).mock.calls.map((c) => c[0]);
    const textModel = upserts.find((u) => u.where.providerId_name.name === "qwen3-4b");
    const embedModel = upserts.find((u) => u.where.providerId_name.name === "text-embedding-nomic-embed-text-v1.5");
    expect(textModel?.update.isEmbedding).toBe(false);
    expect(embedModel?.update.isEmbedding).toBe(true);
    // quick 261112-osa: the parent provider's org is stamped on BOTH upsert
    // arms — create (new rows) and update (heals drifted rows).
    expect(textModel?.create.organizationId).toBe("org-llmster");
    expect(textModel?.update.organizationId).toBe("org-llmster");
    // quick 261116-ojl: every model discovered from now on starts at the
    // default 0 / 0 / USD, and the update arm carries NO pricing key so a
    // refresh can never overwrite an administrator's rates.
    expect(textModel?.create.inputCostPerToken).toBe(0);
    expect(textModel?.create.outputCostPerToken).toBe(0);
    expect(textModel?.create.currency).toBe("USD");
    expect(textModel?.update).not.toHaveProperty("inputCostPerToken");
    expect(textModel?.update).not.toHaveProperty("outputCostPerToken");
    expect(textModel?.update).not.toHaveProperty("currency");
    // Success clears lastError.
    expect(prisma.provider.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ lastError: null }) }),
    );
  });

  it("refreshModels keeps cloud fail-fast: keyless + remote 401 maps to the legacy message", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...llmsterProvider,
      baseUrl: "https://api.deepseek.com",
      name: "DeepSeek",
    });
    const axiosErr: { response?: { status?: number }; isAxiosError?: boolean } = {
      response: { status: 401 },
      isAxiosError: true,
    };
    mockAxiosGet.mockRejectedValue(axiosErr);

    await expect(refreshModels("p-llmster")).rejects.toThrow(
      "API key required for OpenAI model discovery",
    );
    // lastError carries the SAME mapped message (byte-equivalent cloud UX).
    expect(prisma.provider.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ lastError: "API key required for OpenAI model discovery" }),
      }),
    );
  });

  it("refreshModels with a stored key sends Bearer (parity with pre-218 behavior)", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      ...llmsterProvider,
      apiKey: "enc:sk-cloud",
    });
    mockAxiosGet.mockResolvedValue({ data: { data: [{ id: "m1" }] } });

    await refreshModels("p-llmster");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: { Authorization: "Bearer sk-cloud" },
      }),
    );
  });

  it("callNonStreamingLLM keyless sends NO Authorization header (P1 fix — never Bearer undefined)", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { choices: [{ message: { content: "hi" } }], usage: { total_tokens: 3 } },
    });

    await callNonStreamingLLM(
      {
        type: "openai",
        baseUrl: "http://llmster:1234/v1",
        apiKey: null as unknown as string,
        model: "qwen3-4b",
        temperature: 0.7,
      } as ProviderConfig,
      [{ role: "user", content: "ping" }],
      5000,
    );

    const [, , opts] = mockAxiosPost.mock.calls[0]!;
    const headers = (opts as { headers: Record<string, string> }).headers;
    expect(headers.Authorization).toBeUndefined();
    expect(headers["Content-Type"]).toBe("application/json");
    expect(opts && (opts as { url: string }).url).toBeUndefined();
  });

  it("callNonStreamingLLM with a key sends Bearer exactly (parity)", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { choices: [{ message: { content: "hi" } }], usage: { total_tokens: 3 } },
    });

    await callNonStreamingLLM(
      {
        type: "openai",
        baseUrl: "http://llmster:1234/v1",
        apiKey: "sk-token",
        model: "qwen3-4b",
        temperature: 0.7,
      } as ProviderConfig,
      [{ role: "user", content: "ping" }],
      5000,
    );

    const [, , opts] = mockAxiosPost.mock.calls[0]!;
    const headers = (opts as { headers: Record<string, string> }).headers;
    expect(headers.Authorization).toBe("Bearer sk-token");
  });
});

// quick 261112-osa — write-side org stamping.
// Provider/ProviderModel carry organizationId with a DEFAULT_ORG_ID schema
// default; without an explicit stamp every row silently lands in the default
// org and the tenant read-scoping of both models stops working for every other
// org. createProvider takes the caller's resolved org (route-supplied) and
// refreshModels derives it from the loaded parent row.
describe("createProvider (org stamping)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
  });

  it("sends the caller-supplied organizationId on prisma.provider.create", async () => {
    const createdRow = {
      id: "p-new",
      type: "openai",
      baseUrl: "https://api.openai.com",
      apiKey: null,
      organizationId: "org-new",
    };
    (prisma.provider.create as jest.Mock).mockResolvedValue(createdRow);
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ ...createdRow, models: [] });
    // Keyless OpenAI-compat discovery returns zero models → refreshModels
    // resolves without throwing, so the create assertion is the only subject.
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });

    await createProvider(
      { name: "OpenAI", type: "openai", baseUrl: "https://api.openai.com" },
      "org-new",
    );

    expect(prisma.provider.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        name: "OpenAI",
        type: "openai",
        baseUrl: "https://api.openai.com",
        organizationId: "org-new",
      }),
    });
  });

  // Phase 258 (PROV-04, D-08): a generic provider persists its endpointType.
  it("persists endpointType for a generic provider", async () => {
    const createdRow = {
      id: "p-generic",
      type: "generic",
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: null,
      organizationId: "org-generic",
    };
    (prisma.provider.create as jest.Mock).mockResolvedValue(createdRow);
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ ...createdRow, models: [] });
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });

    await createProvider(
      {
        name: "Custom endpoint",
        type: "generic",
        endpointType: "openai",
        baseUrl: "https://api.openai.com/v1",
      },
      "org-generic",
    );

    expect(prisma.provider.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: "generic",
        endpointType: "openai",
      }),
    });
  });

  // todo 2026-11-29 (258 WR-01): endpointType is meaningful ONLY on a generic
  // row. Storing it on a concrete type left a stale protocol that a later
  // `PUT {type:"generic"}` would inherit.
  it("never stores endpointType on a non-generic provider", async () => {
    const createdRow = {
      id: "p-openai",
      type: "openai",
      endpointType: null,
      baseUrl: "https://api.openai.com",
      apiKey: null,
      organizationId: "org-new",
    };
    (prisma.provider.create as jest.Mock).mockResolvedValue(createdRow);
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({ ...createdRow, models: [] });
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });

    await createProvider(
      {
        name: "OpenAI",
        type: "openai",
        endpointType: "gemini",
        baseUrl: "https://api.openai.com",
      },
      "org-new",
    );

    expect(prisma.provider.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: "openai", endpointType: null }),
    });
  });
});

// Phase 258 (PROV-05, D-04): discovery goes through buildProviderUrl, so a
// base URL that already carries a version never doubles it and a non-version
// prefix is never dropped.
describe("Phase 258 — discovery URL composition", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
  });

  it("calls <root>/v1/models exactly once for a baseUrl ending in /v1", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-openai-v1",
      type: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: null,
      isEnabled: true,
      organizationId: "org-openai",
      models: [],
    });
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });

    await refreshModels("p-openai-v1");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.anything(),
    );
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
  });

  it("preserves a non-version prefix such as /api/paas/v4", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-zai",
      type: "openai",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      apiKey: null,
      isEnabled: true,
      organizationId: "org-zai",
      models: [],
    });
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });

    await refreshModels("p-zai");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://open.bigmodel.cn/api/paas/v4/models",
      expect.anything(),
    );
  });

  it("calls <root>/v1/models exactly once for an Anthropic baseUrl ending in /v1", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-anthropic-v1",
      type: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "enc:sk-ant",
      isEnabled: true,
      organizationId: "org-anthropic",
      models: [],
    });
    mockAxiosGet.mockResolvedValue({ data: { data: [] } });

    await refreshModels("p-anthropic-v1");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-api-key": "sk-ant" }),
      }),
    );
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
  });

  it("calls <root>/v1beta/models exactly once for a Gemini baseUrl ending in /v1beta/", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-gemini-v1beta",
      type: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/",
      apiKey: "enc:sk-gemini",
      isEnabled: true,
      organizationId: "org-gemini",
      models: [],
    });
    mockAxiosGet.mockResolvedValue({ data: { models: [] } });

    await refreshModels("p-gemini-v1beta");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models",
      expect.objectContaining({
        headers: expect.objectContaining({ "x-goog-api-key": "sk-gemini" }),
      }),
    );
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
  });
});

// Phase 258 (PROV-05, D-04): the non-streaming arms compose the URL with
// buildProviderUrl, and the ledger records exactly the URL axios was called
// with (no second concatenation that could drift).
describe("Phase 258 — non-streaming URL composition", () => {
  const messages = [{ role: "user" as const, content: "ping" }];

  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosPost.mockReset();
  });

  function openaiConfig(baseUrl: string): ProviderConfig {
    return {
      type: "openai",
      baseUrl,
      apiKey: "sk-openai",
      model: "gpt-4o",
      temperature: 0.7,
    } as ProviderConfig;
  }

  function anthropicConfig(baseUrl: string): ProviderConfig {
    return {
      type: "anthropic",
      baseUrl,
      apiKey: "sk-ant",
      model: "claude-sonnet-4-20250514",
      temperature: 0.7,
    } as ProviderConfig;
  }

  function geminiConfig(baseUrl: string): ProviderConfig {
    return {
      type: "gemini",
      baseUrl,
      apiKey: "sk-gemini",
      model: "gemini-1.5-pro",
      temperature: 0.7,
      maxTokens: 512,
    } as ProviderConfig;
  }

  it("OpenAI base ending in /v1 calls a single /v1/chat/completions and ledgers the same URL", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { choices: [{ message: { content: "ok" } }], usage: { total_tokens: 2 } },
    });

    await callNonStreamingLLM(openaiConfig("https://api.openai.com/v1"), messages, 5000);

    const [url] = mockAxiosPost.mock.calls[0]!;
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(mockRecordProviderCall).toHaveBeenCalledWith(
      expect.objectContaining({ destinationUrl: url }),
    );
  });

  it("OpenAI base with a non-version prefix (/api/paas/v4) keeps it and ledgers the same URL", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { choices: [{ message: { content: "ok" } }], usage: { total_tokens: 2 } },
    });

    await callNonStreamingLLM(
      openaiConfig("https://open.bigmodel.cn/api/paas/v4"),
      messages,
      5000,
    );

    const [url] = mockAxiosPost.mock.calls[0]!;
    expect(url).toBe("https://open.bigmodel.cn/api/paas/v4/chat/completions");
    expect(mockRecordProviderCall).toHaveBeenCalledWith(
      expect.objectContaining({ destinationUrl: url }),
    );
  });

  it("Anthropic base without a version calls <root>/v1/messages", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { content: [{ text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } },
    });

    await callNonStreamingLLM(anthropicConfig("https://api.anthropic.com"), messages, 5000);

    const [url] = mockAxiosPost.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(mockRecordProviderCall).toHaveBeenCalledWith(
      expect.objectContaining({ destinationUrl: url }),
    );
  });

  it("Anthropic base ending in /v1 does not double the version", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { content: [{ text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } },
    });

    await callNonStreamingLLM(anthropicConfig("https://api.anthropic.com/v1"), messages, 5000);

    const [url] = mockAxiosPost.mock.calls[0]!;
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(mockRecordProviderCall).toHaveBeenCalledWith(
      expect.objectContaining({ destinationUrl: url }),
    );
  });

  it("Gemini base without a version calls <root>/v1beta/models/{model}:generateContent", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { candidates: [{ content: { parts: [{ text: "ok" }] } }] },
    });

    await callNonStreamingLLM(
      geminiConfig("https://generativelanguage.googleapis.com"),
      messages,
      5000,
    );

    expect(mockAxiosPost.mock.calls[0]![0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent",
    );
  });

  it("Gemini base ending in /v1beta does not double the version", async () => {
    mockAxiosPost.mockResolvedValue({
      data: { candidates: [{ content: { parts: [{ text: "ok" }] } }] },
    });

    await callNonStreamingLLM(
      geminiConfig("https://generativelanguage.googleapis.com/v1beta"),
      messages,
      5000,
    );

    expect(mockAxiosPost.mock.calls[0]![0]).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent",
    );
  });
});

describe("Phase 280 — non-streaming ledger context, bytes and NER classification", () => {
  const messages = [
    { role: "system" as const, content: "Estrai entità" },
    { role: "user" as const, content: "Mario Rossi" },
  ];
  const expectedPayload = JSON.stringify(messages);
  const expectedBytes = Buffer.byteLength(expectedPayload, "utf8");

  const configs: Array<{
    name: string;
    config: ProviderConfig;
    response: unknown;
  }> = [
    {
      name: "openai",
      config: {
        type: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-openai",
        model: "gpt-4o",
        temperature: 0,
      } as ProviderConfig,
      response: {
        status: 200,
        data: { choices: [{ message: { content: "ok" } }], usage: { total_tokens: 2 } },
      },
    },
    {
      name: "openrouter",
      config: {
        type: "openrouter",
        baseUrl: "https://openrouter.ai/api",
        apiKey: "sk-or",
        model: "openai/gpt-4o",
        temperature: 0,
      } as ProviderConfig,
      response: {
        status: 200,
        data: { choices: [{ message: { content: "ok" } }], usage: { total_tokens: 2 } },
      },
    },
    {
      name: "anthropic",
      config: {
        type: "anthropic",
        baseUrl: "https://api.anthropic.com",
        apiKey: "sk-ant",
        model: "claude-sonnet-4-20250514",
        temperature: 0,
      } as ProviderConfig,
      response: {
        status: 200,
        data: { content: [{ text: "ok" }], usage: { input_tokens: 1, output_tokens: 1 } },
      },
    },
    {
      name: "gemini",
      config: {
        type: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "sk-gemini",
        model: "gemini-1.5-pro",
        temperature: 0,
        maxTokens: 512,
      } as ProviderConfig,
      response: {
        status: 200,
        data: { candidates: [{ content: { parts: [{ text: "ok" }] } }] },
      },
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosPost.mockReset();
    mockRecordProviderCall.mockReset();
  });

  for (const { name, config, response } of configs) {
    it(`${name} forwards NER ctx, documentId and isCloudModel true`, async () => {
      mockAxiosPost.mockResolvedValue(response);

      await callNonStreamingLLM(config, messages, 5000, {
        pipeline: "ner",
        providerId: "p1",
        documentId: "d1",
        isCloudModel: true,
      });

      expect(mockRecordProviderCall).toHaveBeenCalledTimes(1);
      const arg = mockRecordProviderCall.mock.calls[0]![0] as Record<string, unknown>;
      expect(arg.ctx).toEqual(
        expect.objectContaining({
          pipeline: "ner",
          providerId: "p1",
          documentId: "d1",
        }),
      );
      expect(arg.isCloudModel).toBe(true);
      expect(arg.statusCode).toBe(200);
      expect(arg.bytes).toBe(expectedBytes);
      expect(arg.payload).toBe(expectedPayload);
    });

    it(`${name} omits isCloudModel when the caller does not pass it (chat parity)`, async () => {
      mockAxiosPost.mockResolvedValue(response);

      await callNonStreamingLLM(config, messages, 5000, {
        pipeline: "chat",
        chatId: "c1",
      });

      expect(mockRecordProviderCall).toHaveBeenCalledTimes(1);
      const arg = mockRecordProviderCall.mock.calls[0]![0] as Record<string, unknown>;
      expect(arg).not.toHaveProperty("isCloudModel");
      expect(arg.ctx).toEqual(expect.objectContaining({ pipeline: "chat", chatId: "c1" }));
    });
  }

  // Phase 280 (DLP-01, D-06, WR-03): a failed or timed-out non-Ollama call may
  // already have sent chunk text to the provider, so it still records exactly
  // one ledger row carrying statusCode from err.response?.status when numeric.
  for (const { name, config } of configs) {
    it(`${name} records one ledger row on an HTTP 429 failure and rethrows`, async () => {
      mockAxiosPost.mockRejectedValue(
        Object.assign(new Error("Rate limited"), { response: { status: 429 } }),
      );

      await expect(
        callNonStreamingLLM(config, messages, 5000, {
          pipeline: "ner",
          providerId: "p1",
          documentId: "d1",
          isCloudModel: true,
        }),
      ).rejects.toThrow("Rate limited");

      expect(mockRecordProviderCall).toHaveBeenCalledTimes(1);
      const arg = mockRecordProviderCall.mock.calls[0]![0] as Record<string, unknown>;
      expect(arg.ctx).toEqual(
        expect.objectContaining({
          pipeline: "ner",
          providerId: "p1",
          documentId: "d1",
        }),
      );
      expect(arg.isCloudModel).toBe(true);
      expect(arg.model).toBe(config.model);
      expect(arg.statusCode).toBe(429);
      expect(arg.bytes).toBe(expectedBytes);
      expect(arg.payload).toBe(expectedPayload);
      expect(arg.destinationUrl).toBe(mockAxiosPost.mock.calls[0]?.[0]);
    });

    it(`${name} records one ledger row on a timeout/network failure with undefined status`, async () => {
      mockAxiosPost.mockRejectedValue(new Error("timeout of 5000ms exceeded"));

      await expect(
        callNonStreamingLLM(config, messages, 5000, {
          pipeline: "ner",
          providerId: "p1",
          documentId: "d1",
          isCloudModel: true,
        }),
      ).rejects.toThrow("timeout of 5000ms exceeded");

      expect(mockRecordProviderCall).toHaveBeenCalledTimes(1);
      const arg = mockRecordProviderCall.mock.calls[0]![0] as Record<string, unknown>;
      expect(arg.ctx).toEqual(
        expect.objectContaining({
          pipeline: "ner",
          providerId: "p1",
          documentId: "d1",
        }),
      );
      expect(arg.isCloudModel).toBe(true);
      expect(arg.model).toBe(config.model);
      expect(arg.statusCode).toBeUndefined();
      expect(arg.bytes).toBe(expectedBytes);
      expect(arg.payload).toBe(expectedPayload);
      expect(arg.destinationUrl).toBe(mockAxiosPost.mock.calls[0]?.[0]);
    });
  }

  it("chat-parity failure omits isCloudModel while still recording one row", async () => {
    const openai = configs.find((c) => c.name === "openai")!;
    mockAxiosPost.mockRejectedValue(
      Object.assign(new Error("Rate limited"), { response: { status: 429 } }),
    );

    await expect(
      callNonStreamingLLM(openai.config, messages, 5000, {
        pipeline: "chat",
        chatId: "c1",
      }),
    ).rejects.toThrow("Rate limited");

    expect(mockRecordProviderCall).toHaveBeenCalledTimes(1);
    const arg = mockRecordProviderCall.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg).not.toHaveProperty("isCloudModel");
    expect(arg.ctx).toEqual(expect.objectContaining({ pipeline: "chat", chatId: "c1" }));
    expect(arg.statusCode).toBe(429);
    expect(arg.bytes).toBe(expectedBytes);
    expect(arg.payload).toBe(expectedPayload);
    expect(arg.destinationUrl).toBe(mockAxiosPost.mock.calls[0]?.[0]);
  });
});


// quick 260930-l4q (UI authority) — two-tier resolution contract:
describe("resolveOllamaUrl", () => {
  const original = process.env.OLLAMA_BASE_URL;
  afterEach(() => {
    if (original === undefined) delete process.env.OLLAMA_BASE_URL;
    else process.env.OLLAMA_BASE_URL = original;
  });

  it("normalizes ONLY the docker alias placeholder to the env value", () => {
    process.env.OLLAMA_BASE_URL = "http://host-ollama.lan:11434";
    expect(resolveOllamaUrl("http://ollama:11434")).toBe("http://host-ollama.lan:11434");
    expect(resolveOllamaUrl("ollama:11434")).toBe("http://host-ollama.lan:11434");
  });

  it("lets a UI-typed localhost/127.0.0.1 baseUrl WIN over the env", () => {
    process.env.OLLAMA_BASE_URL = "http://ollama:11434";
    expect(resolveOllamaUrl("http://localhost:11434")).toBe("http://localhost:11434");
    expect(resolveOllamaUrl("http://127.0.0.1:11434")).toBe("http://127.0.0.1:11434");
  });

  it("passes through non-placeholder URLs untouched", () => {
    process.env.OLLAMA_BASE_URL = "http://ollama:11434";
    expect(resolveOllamaUrl("https://api.deepseek.com")).toBe("https://api.deepseek.com");
    expect(resolveOllamaUrl("http://ollama-proxy.lan:11434/v1")).toBe("http://ollama-proxy.lan:11434/v1");
  });

  it("returns the baseUrl verbatim when the env var is unset", () => {
    delete process.env.OLLAMA_BASE_URL;
    expect(resolveOllamaUrl("http://localhost:11434")).toBe("http://localhost:11434");
    expect(resolveOllamaUrl("http://ollama:11434")).toBe("http://ollama:11434");
  });
});

// ============================================================================
// Phase 258 (PROV-04, D-10) — a `generic` provider never reaches ProviderConfig:
// the resolver and refresh translate generic + endpointType into the concrete
// handler type. `ProviderConfig["type"]` keeps its closed concrete union.
// ============================================================================
describe("Phase 258 — effectiveProviderType", () => {
  it("returns a concrete type unchanged", () => {
    expect(effectiveProviderType("openai", null)).toBe("openai");
    expect(effectiveProviderType("anthropic", null)).toBe("anthropic");
    expect(effectiveProviderType("ollama", null)).toBe("ollama");
    // endpointType is only meaningful for generic.
    expect(effectiveProviderType("openai", "gemini")).toBe("openai");
  });

  it("maps generic to its endpointType", () => {
    expect(effectiveProviderType("generic", "openai")).toBe("openai");
    expect(effectiveProviderType("generic", "anthropic")).toBe("anthropic");
    expect(effectiveProviderType("generic", "gemini")).toBe("gemini");
  });

  it("throws an actionable error when generic has no endpointType", () => {
    expect(() => effectiveProviderType("generic", null)).toThrow(
      /choose OpenAI, Anthropic or Gemini/,
    );
    expect(() => effectiveProviderType("generic", undefined)).toThrow(/generic/);
  });
});

describe("Phase 258 — generic dispatch in the resolver and refresh", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
  });

  it("resolveProviderConfig returns the endpointType, never generic", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-generic",
      type: "generic",
      endpointType: "openai",
      baseUrl: "https://api.example.com/v1",
      apiKey: "enc:sk-org",
      isEnabled: true,
      models: [
        {
          id: "m1",
          name: "custom-model",
          isEnabled: true,
          isAvailable: true,
          temperature: 0.5,
          maxTokens: 1024,
        },
      ],
    });

    const config = await resolveProviderConfig("p-generic", "custom-model");

    expect(config).not.toBeNull();
    expect(config!.type).toBe("openai");
    // Key resolution is unchanged (org key when there is no per-user key).
    expect(config!.apiKey).toBe("sk-org");
    expect(config!.baseUrl).toBe("https://api.example.com/v1");
  });

  it("refreshModels dispatches a generic provider on its endpointType (gemini)", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-generic-gemini",
      type: "generic",
      endpointType: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      apiKey: "enc:gemini-key",
      isEnabled: true,
      organizationId: "org-generic",
      models: [],
    });
    mockAxiosGet.mockResolvedValue({
      data: { models: [{ name: "models/gemini-1.5-pro", supportedGenerationMethods: ["generateContent"] }] },
    });

    await refreshModels("p-generic-gemini");

    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://generativelanguage.googleapis.com/v1beta/models",
      expect.objectContaining({ headers: { "x-goog-api-key": "gemini-key" } }),
    );
    expect(prisma.providerModel.upsert).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// Phase 258 (PROV-07, D-06) — probeDiscovery: a dry-run that reuses the
// existing discovery handlers with a key supplied by the request. It never
// reads or writes the DB, never returns the key, and logs only err.message.
// ============================================================================
describe("Phase 258 — probeDiscovery (dry-run)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAxiosGet.mockReset();
  });

  it("runs discovery only and returns the model names (openai)", async () => {
    mockAxiosGet.mockResolvedValue({
      data: { data: [{ id: "gpt-4o" }, { id: "gpt-4o-mini" }] },
    });

    const result = await probeDiscovery({
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-live-secret",
    });

    expect(result).toEqual({ ok: true, models: ["gpt-4o", "gpt-4o-mini"] });
    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({ headers: { Authorization: "Bearer sk-live-secret" } }),
    );
    // Dry run: no provider or model row is touched.
    expect(prisma.provider.create).not.toHaveBeenCalled();
    expect(prisma.provider.update).not.toHaveBeenCalled();
    expect(prisma.providerModel.create).not.toHaveBeenCalled();
    expect(prisma.providerModel.update).not.toHaveBeenCalled();
    expect(prisma.providerModel.upsert).not.toHaveBeenCalled();
  });

  it("dispatches anthropic on its own headers and endpoint", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [{ id: "claude-sonnet-4" }] } });

    const result = await probeDiscovery({
      endpointType: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-ant-secret",
    });

    expect(result).toEqual({ ok: true, models: ["claude-sonnet-4"] });
    expect(mockAxiosGet).toHaveBeenCalledWith(
      "https://api.anthropic.com/v1/models",
      expect.objectContaining({
        headers: { "x-api-key": "sk-ant-secret", "anthropic-version": "2023-06-01" },
      }),
    );
  });

  it("redacts an axios error and never leaks the key into logs or the response", async () => {
    const axiosErr = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:443"), {
      config: { headers: { Authorization: "Bearer sk-live-secret" } },
    });
    mockAxiosGet.mockRejectedValue(axiosErr);

    const result = await probeDiscovery({
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-live-secret",
    });

    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("models");
    // todo 2026-11-29 (258 WR-03): the probe answers a machine token, never
    // English prose — the client localizes it in the dialog's language.
    expect(result.error).toBe("network");
    // The raw transport error (host, header with the key) never reaches the client.
    expect(JSON.stringify(result)).not.toContain("sk-live-secret");
    expect(JSON.stringify(result)).not.toContain("10.0.0.5");

    // The logger receives only err.message — never err or err.config.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [, meta] = (logger.warn as jest.Mock).mock.calls[0];
    expect(meta).toEqual({
      endpointType: "openai",
      error: "connect ECONNREFUSED 10.0.0.5:443",
    });
    expect(JSON.stringify(meta)).not.toContain("sk-live-secret");
  });

  it("maps a rejected key (401/403) to the auth token", async () => {
    mockAxiosGet.mockRejectedValue(
      Object.assign(new Error("Request failed with status code 401"), {
        response: { status: 401 },
      }),
    );

    const result = await probeDiscovery({
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "wrong-key",
    });

    expect(result).toEqual({ ok: false, error: "auth" });
  });

  it("maps an aborted request to the timeout token", async () => {
    mockAxiosGet.mockRejectedValue(
      Object.assign(new Error("timeout of 30000ms exceeded"), { code: "ECONNABORTED" }),
    );

    const result = await probeDiscovery({
      endpointType: "openai",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-live-secret",
    });

    expect(result).toEqual({ ok: false, error: "timeout" });
  });
});

// ============================================================================
// Phase 258 (code review CR-01) — probeProviderKey must exercise a generic
// provider's endpointType instead of falling through to the keyless default,
// which reported `verified: true` for a key that was never used.
// ============================================================================
describe("Phase 258 — probeProviderKey resolves a generic provider's protocol", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("probes the endpoint when a generic provider names an endpointType", async () => {
    mockAxiosGet.mockResolvedValue({ data: { data: [{ id: "gpt-4o" }] } });

    const result = await probeProviderKey(
      { type: "generic", endpointType: "openai", baseUrl: "https://api.example.com/v1" },
      "sk-test",
    );

    expect(result).toEqual({ verified: true });
    expect(mockAxiosGet).toHaveBeenCalledTimes(1);
    expect(String(mockAxiosGet.mock.calls[0][0])).toContain("/models");
  });

  it("refuses to verify a generic provider with no endpointType, without a call", async () => {
    const result = await probeProviderKey(
      { type: "generic", endpointType: null, baseUrl: "https://api.example.com/v1" },
      "sk-made-up",
    );

    expect(result).toEqual({ verified: false, error: "unsupported" });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });

  it("keeps the keyless local arms verified without a call", async () => {
    const result = await probeProviderKey(
      { type: "ollama", baseUrl: "http://127.0.0.1:11434" },
      "irrelevant",
    );

    expect(result).toEqual({ verified: true });
    expect(mockAxiosGet).not.toHaveBeenCalled();
  });
});

// ============================================================================
// Phase 258 (PROV-04, D-09) — updateProvider writes type/endpointType with the
// `!== undefined` contract: leaving generic nulls endpointType, entering generic
// writes the supplied value, and omitting it on a generic update CONSERVES the
// stored value (never `?? null`, which would make the provider unusable).
// ============================================================================
describe("Phase 258 — updateProvider type/endpointType contract", () => {
  const updateDataOf = () =>
    (prisma.provider.update as jest.Mock).mock.calls[0][0].data as Record<string, unknown>;

  beforeEach(() => {
    jest.clearAllMocks();
    (prisma.provider.update as jest.Mock).mockResolvedValue({ id: "p1" });
  });

  it("resets endpointType to null when leaving generic", async () => {
    await updateProvider("p1", { type: "anthropic" });
    expect(updateDataOf()).toEqual({ type: "anthropic", endpointType: null });
  });

  it("writes the supplied endpointType when entering generic", async () => {
    await updateProvider("p1", { type: "generic", endpointType: "gemini" });
    expect(updateDataOf()).toEqual({ type: "generic", endpointType: "gemini" });
  });

  it("conserves the stored endpointType when the update omits it", async () => {
    await updateProvider("p1", { type: "generic" });
    expect(updateDataOf()).toEqual({ type: "generic" });
    expect(updateDataOf()).not.toHaveProperty("endpointType");
  });

  it("updates only endpointType when type is absent", async () => {
    await updateProvider("p1", { endpointType: "openai" });
    expect(updateDataOf()).toEqual({ endpointType: "openai" });
  });
});

// todo 2026-11-29 (258 UAT test 5, second defect): a missing provider must
// reject with the not-found CONTRACT the route maps to 404. A plain Error
// had no code, so the route answered 500.
describe("deleteProvider not-found contract", () => {
  it("rejects a missing row with code P2025 and never calls delete", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue(null);
    (prisma.provider.delete as jest.Mock).mockReset();

    await expect(deleteProvider("missing-provider")).rejects.toMatchObject({
      message: "Provider not found",
      code: "P2025",
    });

    expect(prisma.provider.delete).not.toHaveBeenCalled();
  });
});

// Phase 273 (PROV-02, D-01/D-07) — Ollama discovery maps :cloud names to
// isLocal: false and local names to isLocal: true through refreshModels.
describe("Phase 273 — Ollama model classification through refresh", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetOllamaCatalogSyncForTests();
  });

  it("maps foo:cloud to isLocal false and gemma to isLocal true", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-ollama",
      type: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      apiKey: null,
      kind: "text",
      isEnabled: true,
      organizationId: "org-ollama",
      models: [],
    });
    mockOllamaList.mockResolvedValue({
      models: [{ name: "foo:cloud" }, { name: "gemma" }],
    });

    await refreshModels("p-ollama");

    const upserts = (prisma.providerModel.upsert as jest.Mock).mock.calls.map((c) => c[0]);
    const cloud = upserts.find((u) => u.create.name === "foo:cloud");
    const local = upserts.find((u) => u.create.name === "gemma");
    expect(cloud?.create.isLocal).toBe(false);
    expect(cloud?.update.isLocal).toBe(false);
    expect(local?.create.isLocal).toBe(true);
    expect(local?.update.isLocal).toBe(true);
    // Default discovery timeout stays 15000 for explicit/boot refreshes.
    expect(mockedGetOllamaClient).toHaveBeenCalledWith(
      "http://127.0.0.1:11434",
      expect.objectContaining({ timeoutMs: 15000 }),
    );
  });

  it("maps -cloud variant tags (deepseek-v4.1-flash:1017-cloud, gpt-oss:120b-cloud) to isLocal false", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-ollama",
      type: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      apiKey: null,
      kind: "text",
      isEnabled: true,
      organizationId: "org-ollama",
      models: [],
    });
    mockOllamaList.mockResolvedValue({
      models: [
        { name: "deepseek-v4.1-flash:1017-cloud" },
        { name: "gpt-5:120b-cloud" },
        { name: "gemma" },
      ],
    });

    await refreshModels("p-ollama");

    const upserts = (prisma.providerModel.upsert as jest.Mock).mock.calls.map((c) => c[0]);
    const variant = upserts.find((u) => u.create.name === "deepseek-v4.1-flash:1017-cloud");
    const variant2 = upserts.find((u) => u.create.name === "gpt-5:120b-cloud");
    const local = upserts.find((u) => u.create.name === "gemma");
    expect(variant?.create.isLocal).toBe(false);
    expect(variant?.update.isLocal).toBe(false);
    expect(variant2?.create.isLocal).toBe(false);
    expect(variant2?.update.isLocal).toBe(false);
    expect(local?.create.isLocal).toBe(true);
    expect(local?.update.isLocal).toBe(true);
  });

  it("passes the short timeout option through to discovery", async () => {
    (prisma.provider.findUnique as jest.Mock).mockResolvedValue({
      id: "p-ollama",
      type: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      apiKey: null,
      kind: "text",
      isEnabled: true,
      organizationId: "org-ollama",
      models: [],
    });
    mockOllamaList.mockResolvedValue({ models: [{ name: "gemma" }] });

    await refreshModels("p-ollama", { timeoutMs: 2500, silent: true });

    expect(mockedGetOllamaClient).toHaveBeenCalledWith(
      "http://127.0.0.1:11434",
      expect.objectContaining({ timeoutMs: 2500 }),
    );
  });

  it("exports the best-effort sync helper and its test reset", () => {
    expect(typeof refreshOllamaModelsBestEffort).toBe("function");
    expect(typeof resetOllamaCatalogSyncForTests).toBe("function");
  });
});
