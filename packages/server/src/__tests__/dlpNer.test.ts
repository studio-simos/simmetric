// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 280 plan 04 — NER runner contract suite (D-05/D-07/D-08).
 *
 * Pins the provider-agnostic `runNerOnChunk` over `ResolvedDlpModel`:
 *  - null target / empty chunk → [] with no provider call;
 *  - cloud target + egress blocked → [] before client construction (no
 *    provider call, hence no ledger row); local target still dispatches;
 *  - Ollama arm: `format` NER_FORMAT + ledgerCtx { pipeline, providerId,
 *    documentId } + verbatim post-check;
 *  - non-Ollama arm: `callNonStreamingLLM` with isCloudModel + documentId and
 *    the same strict JSON + post-check;
 *  - malformed JSON / schema violation / thrown timeout / thrown unsupported
 *    dispatch each return [] and call the provider exactly ONCE (no retry or
 *    model substitution);
 *  - placeholder-token echoes and non-verbatim paraphrases are dropped.
 */
import "./helpers/setupEnv";

jest.mock("../services/runtimeSettingsService", () =>
  require("./helpers/runtimeSettingsMock").runtimeSettingsMock({
    LLM_TIMEOUT: 5000,
  }),
);

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../config/env", () => ({
  __esModule: true,
  getEnv: jest.fn(() => ({ LLM_TIMEOUT: 5000 })),
}));

const mockChat = jest.fn();
const mockGetOllamaClient = jest.fn();
jest.mock("../services/ollamaClient", () => ({
  __esModule: true,
  getOllamaClient: (...args: unknown[]) => mockGetOllamaClient(...args),
}));

const mockCallNonStreamingLLM = jest.fn();
jest.mock("../services/providerService", () => ({
  __esModule: true,
  callNonStreamingLLM: (...args: unknown[]) => mockCallNonStreamingLLM(...args),
}));

const mockIsImageEgressBlocked = jest.fn();
jest.mock("../services/images/egressGuard", () => ({
  __esModule: true,
  isImageEgressBlocked: (...args: unknown[]) => mockIsImageEgressBlocked(...args),
}));

import { runNerOnChunk } from "../services/dlpNer";
import { logger } from "../utils/logger";
import type { ResolvedDlpModel } from "../services/dlpModelService";

const mockWarn = logger.warn as jest.Mock;

function ollamaTarget(overrides: Partial<ResolvedDlpModel> = {}): ResolvedDlpModel {
  return {
    providerId: "prov-ollama",
    model: "llama3",
    cloud: false,
    providerConfig: {
      providerId: "prov-ollama",
      type: "ollama",
      baseUrl: "http://127.0.0.1:11434",
      apiKey: null,
      model: "llama3",
      temperature: 0,
      isLocal: true,
    },
    ...overrides,
  };
}

function openaiTarget(overrides: Partial<ResolvedDlpModel> = {}): ResolvedDlpModel {
  return {
    providerId: "prov-openai",
    model: "gpt-test",
    cloud: true,
    providerConfig: {
      providerId: "prov-openai",
      type: "openai",
      baseUrl: "https://api.example.test",
      apiKey: "sk-test",
      model: "gpt-test",
      temperature: 0,
      isLocal: false,
    },
    ...overrides,
  };
}

function nerJson(entities: Array<{ text: string; entityClass: string }>): string {
  return JSON.stringify({ entities });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockIsImageEgressBlocked.mockReturnValue(false);
  mockGetOllamaClient.mockReturnValue({ chat: mockChat });
  mockChat.mockResolvedValue({ message: { content: nerJson([]) } });
  mockCallNonStreamingLLM.mockResolvedValue({ content: nerJson([]), tokensUsed: 1 });
});

describe("runNerOnChunk — skip and egress arms (D-05)", () => {
  it("returns [] with no provider call for a null target", async () => {
    const result = await runNerOnChunk("Il signor Rossi vive qui.", null);
    expect(result).toEqual([]);
    expect(mockGetOllamaClient).not.toHaveBeenCalled();
    expect(mockCallNonStreamingLLM).not.toHaveBeenCalled();
  });

  it("returns [] with no provider call for an empty chunk", async () => {
    const result = await runNerOnChunk("", ollamaTarget(), { documentId: "doc-1" });
    expect(result).toEqual([]);
    expect(mockGetOllamaClient).not.toHaveBeenCalled();
    expect(mockCallNonStreamingLLM).not.toHaveBeenCalled();
  });

  it("cloud target with egress blocked returns [] and makes no provider call (no ledger row)", async () => {
    mockIsImageEgressBlocked.mockReturnValue(true);
    const target = openaiTarget();

    const result = await runNerOnChunk("Il signor Rossi vive qui.", target, {
      documentId: "doc-1",
    });

    expect(result).toEqual([]);
    expect(mockIsImageEgressBlocked).toHaveBeenCalled();
    expect(mockGetOllamaClient).not.toHaveBeenCalled();
    expect(mockCallNonStreamingLLM).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringContaining("egress"),
      expect.objectContaining({
        providerId: "prov-openai",
        model: "gpt-test",
      }),
    );
  });

  it("skips a resolved remote-placeholder cloud target when egress is blocked", async () => {
    mockIsImageEgressBlocked.mockReturnValue(true);
    const target: ResolvedDlpModel = {
      providerId: "prov-ollama",
      model: "llama3.2",
      cloud: true,
      providerConfig: {
        providerId: "prov-ollama",
        type: "ollama",
        baseUrl: "https://ollama.example.com:11434",
        apiKey: null,
        model: "llama3.2",
        displayName: null,
        temperature: 0,
        isLocal: false,
      },
    };

    const result = await runNerOnChunk("Mario Rossi", target, {
      documentId: "d1",
    });

    expect(result).toEqual([]);
    expect(mockGetOllamaClient).not.toHaveBeenCalled();
    expect(mockCallNonStreamingLLM).not.toHaveBeenCalled();
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringContaining("egress"),
      expect.objectContaining({
        providerId: "prov-ollama",
        model: "llama3.2",
      }),
    );
  });

  it("cloud Ollama target (:cloud) with egress blocked is also skipped", async () => {
    mockIsImageEgressBlocked.mockReturnValue(true);
    const target = ollamaTarget({ cloud: true });

    const result = await runNerOnChunk("Il signor Rossi vive qui.", target);

    expect(result).toEqual([]);
    expect(mockGetOllamaClient).not.toHaveBeenCalled();
  });

  it("local target with egress blocked still dispatches", async () => {
    mockIsImageEgressBlocked.mockReturnValue(true);
    mockChat.mockResolvedValue({
      message: { content: nerJson([{ text: "Rossi", entityClass: "PERSON" }]) },
    });

    const result = await runNerOnChunk("Il signor Rossi vive qui.", ollamaTarget(), {
      documentId: "doc-1",
    });

    expect(result).toEqual([{ text: "Rossi", entityClass: "PERSON" }]);
    expect(mockGetOllamaClient).toHaveBeenCalledTimes(1);
    expect(mockChat).toHaveBeenCalledTimes(1);
  });
});

describe("runNerOnChunk — Ollama arm (D-07/D-08)", () => {
  it("passes ledgerCtx, format NER_FORMAT and options to client.chat and returns verbatim entities", async () => {
    const target = ollamaTarget();
    mockChat.mockResolvedValue({
      message: {
        content: nerJson([
          { text: "Mario Rossi", entityClass: "PERSON" },
          { text: "Via Roma 1", entityClass: "ADDRESS" },
        ]),
      },
    });

    const chunk = "Mario Rossi abita in Via Roma 1.";
    const result = await runNerOnChunk(chunk, target, { documentId: "doc-42" });

    expect(mockGetOllamaClient).toHaveBeenCalledWith(
      "http://127.0.0.1:11434",
      { timeoutMs: 5000 },
      { pipeline: "ner", providerId: "prov-ollama", documentId: "doc-42" },
    );
    expect(mockChat).toHaveBeenCalledTimes(1);
    const chatArg = mockChat.mock.calls[0]![0];
    expect(chatArg.model).toBe("llama3");
    expect(chatArg.format).toEqual(
      expect.objectContaining({
        type: "object",
        required: ["entities"],
      }),
    );
    expect(chatArg.options).toEqual({ temperature: 0, num_ctx: 2048 });
    expect(chatArg.stream).toBe(false);
    expect(chatArg.messages).toEqual([
      { role: "system", content: expect.stringContaining("Estrai entità PII") },
      { role: "user", content: chunk },
    ]);
    expect(result).toEqual([
      { text: "Mario Rossi", entityClass: "PERSON" },
      { text: "Via Roma 1", entityClass: "ADDRESS" },
    ]);
    expect(mockCallNonStreamingLLM).not.toHaveBeenCalled();
  });

  it("forwards the provider apiKey to getOllamaClient when present", async () => {
    const target = ollamaTarget();
    target.providerConfig.apiKey = "ollama-key";

    await runNerOnChunk("Il signor Rossi vive qui.", target);

    expect(mockGetOllamaClient).toHaveBeenCalledWith(
      "http://127.0.0.1:11434",
      { timeoutMs: 5000, apiKey: "ollama-key" },
      expect.objectContaining({ pipeline: "ner", providerId: "prov-ollama" }),
    );
  });
});

describe("runNerOnChunk — weak entity filter (review WR-01/WR-02)", () => {
  it("drops whitespace-only, single-char, non-alphanumeric and 2-char stopword entities", async () => {
    mockChat.mockResolvedValue({
      message: {
        content: nerJson([
          { text: " ", entityClass: "PERSON" },
          { text: "a", entityClass: "PERSON" },
          { text: "-", entityClass: "PERSON" },
          { text: "di", entityClass: "PERSON" },
          { text: "Rossi", entityClass: "PERSON" },
        ]),
      },
    });

    const result = await runNerOnChunk("a - di Rossi ha firmato.", ollamaTarget());

    expect(result).toEqual([{ text: "Rossi", entityClass: "PERSON" }]);
  });
});

describe("runNerOnChunk — non-Ollama arm (D-07/D-08)", () => {
  it("passes isCloudModel and documentId to callNonStreamingLLM and applies the same JSON + post-check", async () => {
    const target = openaiTarget();
    mockCallNonStreamingLLM.mockResolvedValue({
      content: nerJson([
        { text: "Rossi", entityClass: "PERSON" },
        { text: "Paraphrased Name", entityClass: "PERSON" },
      ]),
      tokensUsed: 12,
    });

    const chunk = "Il signor Rossi vive qui.";
    const result = await runNerOnChunk(chunk, target, { documentId: "doc-7" });

    expect(mockCallNonStreamingLLM).toHaveBeenCalledWith(
      target.providerConfig,
      [
        { role: "system", content: expect.stringContaining("Estrai entità PII") },
        { role: "user", content: chunk },
      ],
      5000,
      {
        pipeline: "ner",
        providerId: "prov-openai",
        documentId: "doc-7",
        isCloudModel: true,
      },
    );
    // Non-verbatim paraphrase dropped, verbatim kept.
    expect(result).toEqual([{ text: "Rossi", entityClass: "PERSON" }]);
    expect(mockGetOllamaClient).not.toHaveBeenCalled();
  });
});

describe("runNerOnChunk — strict parsing and failure arms (D-07/D-08)", () => {
  it("malformed JSON returns [] and calls the provider exactly once", async () => {
    mockChat.mockResolvedValue({ message: { content: "not json at all" } });

    const result = await runNerOnChunk("Il signor Rossi vive qui.", ollamaTarget(), {
      documentId: "doc-1",
    });

    expect(result).toEqual([]);
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(mockGetOllamaClient).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringContaining("non-JSON"),
      { model: "llama3" },
    );
  });

  it("schema-violating JSON returns [] and calls the provider exactly once", async () => {
    mockChat.mockResolvedValue({
      message: {
        content: nerJson([{ text: "Rossi", entityClass: "NOT_A_CLASS" }]),
      },
    });

    const result = await runNerOnChunk("Il signor Rossi vive qui.", ollamaTarget(), {
      documentId: "doc-1",
    });

    expect(result).toEqual([]);
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.stringContaining("schema-violating"),
      { model: "llama3" },
    );
  });

  it("thrown Ollama timeout returns [] with no retry or model substitution", async () => {
    mockChat.mockRejectedValue(new Error("Request timed out"));

    const result = await runNerOnChunk("Il signor Rossi vive qui.", ollamaTarget(), {
      documentId: "doc-1",
    });

    expect(result).toEqual([]);
    expect(mockGetOllamaClient).toHaveBeenCalledTimes(1);
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(mockCallNonStreamingLLM).not.toHaveBeenCalled();
  });

  it("thrown non-Ollama (xiaomi/minimax) dispatch returns [] with no retry or fallback", async () => {
    const target: ResolvedDlpModel = {
      providerId: "prov-xiaomi",
      model: "mimo",
      cloud: true,
      providerConfig: {
        providerId: "prov-xiaomi",
        type: "xiaomi",
        baseUrl: "https://api.example.test",
        apiKey: "sk-test",
        model: "mimo",
        temperature: 0,
        isLocal: false,
      },
    };
    mockCallNonStreamingLLM.mockRejectedValue(
      new Error("xiaomi non-streaming dispatch is not supported"),
    );

    const result = await runNerOnChunk("Il signor Rossi vive qui.", target, {
      documentId: "doc-1",
    });

    expect(result).toEqual([]);
    expect(mockCallNonStreamingLLM).toHaveBeenCalledTimes(1);
    expect(mockGetOllamaClient).not.toHaveBeenCalled();
  });
});

describe("runNerOnChunk — verbatim post-check (D-07)", () => {
  it("drops placeholder-token echoes and non-verbatim paraphrases, keeping only exact substrings", async () => {
    mockChat.mockResolvedValue({
      message: {
        content: nerJson([
          { text: "Signor Rossi", entityClass: "PERSON" }, // paraphrase → drop
          { text: "[PERSON_9]", entityClass: "PERSON" }, // placeholder → drop
          { text: "Rossi", entityClass: "PERSON" }, // verbatim → keep
          { text: "Via Roma 1", entityClass: "ADDRESS" }, // verbatim → keep
        ]),
      },
    });

    const chunk = "Il signor Rossi abita in Via Roma 1 [PERSON_9].";
    const result = await runNerOnChunk(chunk, ollamaTarget(), { documentId: "doc-1" });

    expect(result).toEqual([
      { text: "Rossi", entityClass: "PERSON" },
      { text: "Via Roma 1", entityClass: "ADDRESS" },
    ]);
  });

  it("drops non-verbatim and placeholder entries on the non-Ollama arm too", async () => {
    mockCallNonStreamingLLM.mockResolvedValue({
      content: nerJson([
        { text: "Signor Rossi", entityClass: "PERSON" },
        { text: "[PERSON_9]", entityClass: "PERSON" },
        { text: "Rossi", entityClass: "PERSON" },
      ]),
      tokensUsed: 3,
    });

    const result = await runNerOnChunk(
      "Il signor Rossi abita qui [PERSON_9].",
      openaiTarget(),
      { documentId: "doc-1" },
    );

    expect(result).toEqual([{ text: "Rossi", entityClass: "PERSON" }]);
  });
});
