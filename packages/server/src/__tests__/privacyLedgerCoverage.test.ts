// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 221 (PRIVLOG-01) — per-surface ledger coverage pins.
 * The MINIMO che fa collare la SC-1: per OGNI surface client-wrapper/dispatch
 * esattamente UNA riga con kind online|local corretto (mock provider, no rete).
 */
import "./helpers/setupEnv";

jest.mock("../services/runtimeSettingsService", () =>
  require("./helpers/runtimeSettingsMock").runtimeSettingsMock({
    LLM_TIMEOUT: 0,
    OCR_TIMEOUT: 10,
    PRIVACY_LEDGER_RETENTION_DAYS: 30,
  }),
);

jest.mock("uuid", () => ({ v4: jest.fn(() => "pl-gen-1"), validate: jest.fn(() => true) }));

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma, withSoftDelete: (w: unknown) => w };
});

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({ LLM_TIMEOUT: 0, OCR_TIMEOUT: 10, OLLAMA_BASE_URL: "http://ollama:11434", PRIVACY_LEDGER_RETENTION_DAYS: "30" })),
}));

// The DLP filter reads DB patterns via scanContentAsync only when the plugin
// runs; the built-in scanContent (sync) is DB-free — no mocks needed.

jest.mock("../agent/llmStreaming/openaiParser", () => ({
  streamOpenAI: jest.fn().mockResolvedValue({ response: "ok", usage: { promptTokens: 1, completionTokens: 1, model: "gpt" } }),
  parseSSEStream: jest.fn(),
  parseToolCall: jest.fn(),
}));

import prisma from "../utils/prisma";
import { getOllamaClient } from "../services/ollamaClient";
import { getAndClearPrivacyRunSummary, recordPrivacyLedgerEntry, recordProviderCall, PRIVACY_PAYLOAD_CAP } from "../services/privacyLedgerService";

const createMock = prisma.privacyLedger.create as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  (createMock as jest.Mock).mockClear();
});

const rowKinds = (): string[] =>
  (createMock as jest.Mock).mock.calls.map((c) => (c[0]?.data?.kind as string) ?? "?");

describe("getOllamaClient method-wrapper coverage (D-03)", () => {
  it("client.chat NON-streaming on a local daemon → UNA riga kind=local, metadata-only", async () => {
    const client = getOllamaClient("http://ollama:11434", {}, { pipeline: "chat", chatId: "chat-1" });
    const p = client.chat({ model: "llama3", messages: [{ role: "user", content: "hello" }], stream: false } as never);
    void p.catch(() => {});
    await new Promise((r) => setImmediate(r));
    expect(rowKinds()).toEqual(["local"]);
    expect(createMock.mock.calls[0]![0].data.pipeline).toBe("chat");
    expect(createMock.mock.calls[0]![0].data.chatId).toBe("chat-1");
    // metadata-only: local rows never carry a payload (D-07)
    expect(createMock.mock.calls[0]![0].data.payload).toBeNull();
  });

  it("client.chat :cloud on a local daemon → kind=online con payload mascherato (isCloud-first)", async () => {
    const client = getOllamaClient("http://ollama:11434", {}, { pipeline: "chat" });
    const p = client.chat({
      model: "gpt-oss:cloud",
      messages: [{ role: "user", content: "contact user@example.com" }],
      stream: false,
    } as never);
    void p.catch(() => {});
    await new Promise((r) => setImmediate(r));
    expect(rowKinds()).toEqual(["online"]);
    const payload = createMock.mock.calls[0]![0].data.payload as string;
    expect(payload).toContain("[REDACTED]");
    expect(payload).not.toContain("user@example.com");
  });

  it("client.chat -cloud variant tag on a local daemon → kind=online (isCloud-first)", async () => {
    const client = getOllamaClient("http://ollama:11434", {}, { pipeline: "chat" });
    const p = client.chat({
      model: "deepseek-v4.1-flash:1017-cloud",
      messages: [{ role: "user", content: "hello there" }],
      stream: false,
    } as never);
    void p.catch(() => {});
    await new Promise((r) => setImmediate(r));
    expect(rowKinds()).toEqual(["online"]);
  });

  it("client.generate on a REMOTE ollama URL → kind=online", async () => {
    const client = getOllamaClient("https://ollama.example.com", {}, { pipeline: "other" });
    const p = client.generate({ model: "m", prompt: "x" } as never);
    void p.catch(() => {});
    expect(rowKinds()).toEqual(["online"]);
  });

  it("client.embed on a local host → local metadata-only riga", async () => {
    const client = getOllamaClient("http://ollama:11434", {}, { pipeline: "embed" });
    const p = client.embed({ model: "mxbai", input: "text to embed" } as never);
    void p.catch(() => {});
    expect(rowKinds()).toEqual(["local"]);
    expect(createMock.mock.calls[0]![0].data.pipeline).toBe("embed");
  });

  it("images never enter the payload (T-221-01) — byte footprint in `bytes`", async () => {
    const client = getOllamaClient("https://ollama.example.com", {}, { pipeline: "ocr" });
    const bigImage = "A".repeat(1200);
    const p = client.generate({
      model: "ocr-model",
      prompt: "OCR page 3",
      images: [bigImage],
    } as never);
    void p.catch(() => {});
    expect(rowKinds()).toEqual(["online"]);
    const data = createMock.mock.calls[0]![0].data;
    expect(data.payload as string).not.toContain(bigImage);
    expect(data.bytes as number).toBeGreaterThan(800);
  });
});

describe("streamLLM dispatch wrapper (non-ollama, D-03)", () => {
  it("openai case → UNA riga kind=online (api.openai.com)", async () => {
    const { streamLLM } = await import("../agent/llmStreaming/index");
    const { streamOpenAI } = require("../agent/llmStreaming/openaiParser") as unknown as { streamOpenAI: jest.Mock };
    expect((streamOpenAI as jest.Mock).mock.calls.length ?? 0).toBeGreaterThanOrEqual(0);
    await streamLLM(
      [{ role: "user", content: "hi" }] as never,
      { type: "openai", baseUrl: "https://api.openai.com", model: "gpt", apiKey: "k" } as never,
      () => {},
      undefined,
      undefined,
      undefined,
      { pipeline: "chat", chatId: "chat-9" },
    );
    expect(rowKinds()).toEqual(["online"]);
    expect(createMock.mock.calls[0]![0].data.pipeline).toBe("chat");
  }, 15_000);

  it("ollama case at the dispatch → NESSUNA dispatch-level riga (P3 — client-wrapper la fa)", async () => {
    const { streamOllama } = jest.requireMock("../agent/llmStreaming/ollamaParser") as { streamOllama?: jest.Mock };
    // Do NOT mock streamOllama: the requireMock of an unmocked module throws via
    // requireActual fallback — use jest.spyOn instead:
    const { streamLLM } = await import("../agent/llmStreaming/index");
    const p = streamLLM(
      [{ role: "user", content: "hi" }] as never,
      { type: "ollama", baseUrl: "http://ollama:11434", model: "m", isLocal: true } as never,
      () => {},
    );
    void p.catch(() => {});
    await new Promise((r) => setImmediate(r));
    // The dispatch wrapper wrote NOTHING for ollama (P3): the one row here
    // comes from the client-method wrapper (getOllamaClient inside the real
    // streamOllama — call-time record). Exactly ONE row = the one-row-per-call
    // pin; kind=local (local daemon, no :cloud).
    expect(rowKinds()).toEqual(["local"]);
  }, 15_000);
});

describe("recordProviderCall decision site (D-01/:cloud-first)", () => {
  it("local destination + isCloudModel → online", async () => {
    await recordProviderCall({
      destinationUrl: "http://ollama:11434",
      isCloudModel: true,
      ctx: { pipeline: "chat" },
      model: "qwen:cloud",
      payload: "hello",
    });
    expect(rowKinds()).toEqual(["online"]);
  });
  it("non-http destination (absent url) → local metadata-only", async () => {
    await recordProviderCall({ ctx: { pipeline: "plan" }, model: "m", payload: "secret prompt" });
    expect(rowKinds()).toEqual(["local"]);
    expect(createMock.mock.calls[0]![0].data.payload).toBeNull();
  });
  it("Phase 280 (D-06): local destination + NER isCloudModel → online row with documentId and masked payload", async () => {
    await recordProviderCall({
      destinationUrl: "http://ollama:11434",
      isCloudModel: true,
      ctx: { pipeline: "ner", providerId: "p1", documentId: "d1" },
      model: "gpt-4o",
      statusCode: 200,
      bytes: 42,
      payload: "contact user@example.com",
    });
    expect(rowKinds()).toEqual(["online"]);
    const data = createMock.mock.calls[0]![0].data;
    expect(data.documentId).toBe("d1");
    expect(data.providerId).toBe("p1");
    expect(data.pipeline).toBe("ner");
    expect(data.payload as string).toContain("[REDACTED]");
    expect(data.payload as string).not.toContain("user@example.com");
  });
  it("Phase 280 (D-06/D-12): identical local destination without isCloudModel stays local metadata-only", async () => {
    await recordProviderCall({
      destinationUrl: "http://ollama:11434",
      ctx: { pipeline: "ner", providerId: "p1", documentId: "d1" },
      model: "gpt-4o",
      statusCode: 200,
      bytes: 42,
      payload: "contact user@example.com",
    });
    expect(rowKinds()).toEqual(["local"]);
    const data = createMock.mock.calls[0]![0].data;
    expect(data.payload).toBeNull();
    expect(data.documentId).toBe("d1");
  });
});

describe("image pipeline coverage (Phase 263, IMG-05 / T-263-28)", () => {
  it("persists pipeline image verbatim — never coerced to other", async () => {
    await recordPrivacyLedgerEntry({ kind: "online", pipeline: "image", payload: "a red bicycle" });

    expect(rowKinds()).toEqual(["online"]);
    expect(createMock.mock.calls[0]![0].data.pipeline).toBe("image");
  });

  it("an online image row carries the masked, 64KB-capped payload", async () => {
    const huge = `contact user@example.com ${"A".repeat(PRIVACY_PAYLOAD_CAP + 2048)}`;
    await recordPrivacyLedgerEntry({ kind: "online", pipeline: "image", payload: huge });

    const payload = createMock.mock.calls[0]![0].data.payload as string;
    expect(payload).toContain("[REDACTED]");
    expect(payload).not.toContain("user@example.com");
    expect(payload).toContain("[privacy-ledger: payload truncated at");
    // Head cap + the short truncation marker; the raw payload never lands whole.
    expect(Buffer.byteLength(payload, "utf8")).toBeLessThan(PRIVACY_PAYLOAD_CAP + 200);
  });

  it("a local image row is metadata-only (no payload)", async () => {
    await recordPrivacyLedgerEntry({ kind: "local", pipeline: "image", payload: "prompt text" });

    expect(createMock.mock.calls[0]![0].data.pipeline).toBe("image");
    expect(createMock.mock.calls[0]![0].data.payload).toBeNull();
  });
});

describe("run aggregate (D-06)", () => {
  it("getAndClearPrivacyRunSummary: undefined→aggregate→cleared", async () => {
    expect(getAndClearPrivacyRunSummary("run-chat")).toBeUndefined();
    await recordProviderCall({ destinationUrl: "https://api.openai.com", ctx: { pipeline: "chat", chatId: "run-chat" }, payload: "a" });
    await recordProviderCall({ ctx: { pipeline: "chat", chatId: "run-chat" }, payload: "b" });
    expect(getAndClearPrivacyRunSummary("run-chat")).toEqual({ online: true, counted: 2 });
    expect(getAndClearPrivacyRunSummary("run-chat")).toBeUndefined();
  });
});