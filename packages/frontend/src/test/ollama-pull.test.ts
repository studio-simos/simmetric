// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setToken } from "@/lib/auth-token";
import {
  filterOllamaSuggestions,
  KNOWN_OLLAMA_MODELS,
  pullOllamaModel,
  pullPercent,
  type OllamaPullProgress,
} from "@/lib/ollama-pull";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  setToken("jwt");
});
afterEach(() => vi.unstubAllGlobals());

function streamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () => {
          if (index >= chunks.length) return { done: true, value: undefined };
          const value = encoder.encode(chunks[index]);
          index += 1;
          return { done: false, value };
        },
        cancel: async () => undefined,
      }),
    },
  } as unknown as Response;
}

function failingResponse(status: number, body: unknown, statusText = "Error"): Response {
  return {
    ok: false,
    status,
    statusText,
    json: async () => body,
  } as unknown as Response;
}

const args = (overrides: Partial<Parameters<typeof pullOllamaModel>[0]> = {}) => ({
  providerId: "p1",
  modelName: "qwen3.5",
  signal: new AbortController().signal,
  onProgress: vi.fn(),
  onDone: vi.fn(),
  onError: vi.fn(),
  ...overrides,
});

describe("filterOllamaSuggestions", () => {
  it("offre i primi otto modelli noti quando il campo è vuoto", () => {
    expect(filterOllamaSuggestions("   ")).toEqual(KNOWN_OLLAMA_MODELS.slice(0, 8));
    expect(filterOllamaSuggestions("")).toHaveLength(8);
  });

  it("filtra senza distinguere maiuscole e minuscole", () => {
    const results = filterOllamaSuggestions("QWEN3");
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((name) => name.includes("qwen3"))).toBe(true);
  });

  it("mantiene l'ordine dell'elenco", () => {
    expect(filterOllamaSuggestions("gemma")).toEqual(["gemma3", "gemma2", "gemma4", "gemma"]);
  });

  it("restituisce un elenco vuoto quando nulla corrisponde", () => {
    expect(filterOllamaSuggestions("modello-inesistente")).toEqual([]);
  });
});

describe("pullPercent", () => {
  it("restituisce null senza entrambi i contatori", () => {
    expect(pullPercent({ status: "pulling" })).toBeNull();
    expect(pullPercent({ status: "pulling", total: 100 })).toBeNull();
    expect(pullPercent({ status: "pulling", completed: 10 })).toBeNull();
  });

  it("restituisce null con un totale non finito o non positivo", () => {
    expect(pullPercent({ status: "pulling", total: 0, completed: 0 })).toBeNull();
    expect(pullPercent({ status: "pulling", total: Number.NaN, completed: 1 })).toBeNull();
  });

  it("parte da zero e arrotonda il resto", () => {
    expect(pullPercent({ status: "pulling", total: 100, completed: 0 })).toBe(0);
    expect(pullPercent({ status: "pulling", total: 3, completed: 1 })).toBe(33);
    expect(
      pullPercent({ status: "pulling", total: 200, completed: 150 } as OllamaPullProgress),
    ).toBe(75);
  });
});

describe("pullOllamaModel", () => {
  it("legge lo stream a pezzi, riporta il progresso e chiude su done", async () => {
    fetchMock.mockResolvedValue(
      streamResponse([
        'event: progress\ndata: {"status":"pulling man',
        'ifest","digest":"sha256:1","total":100,"completed":25}\n\nevent: done\ndata: {"mode',
        'lName":"qwen3.5"}\n\n',
      ]),
    );
    const handlers = args();

    await pullOllamaModel(handlers);

    expect(handlers.onProgress).toHaveBeenCalledWith({
      status: "pulling manifest",
      digest: "sha256:1",
      total: 100,
      completed: 25,
    });
    expect(handlers.onDone).toHaveBeenCalledWith("qwen3.5");
    expect(handlers.onError).not.toHaveBeenCalled();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/providers/p1/models/pull");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>)["Accept"]).toBe("text/event-stream");
    expect((init.headers as Record<string, string>)["Authorization"]).toBe("Bearer jwt");
    expect(JSON.parse(String(init.body))).toEqual({ modelName: "qwen3.5" });
  });

  it("si ferma al frame done e ignora ciò che segue", async () => {
    fetchMock.mockResolvedValue(
      streamResponse([
        'event: progress\ndata: {"status":"first"}\n\n',
        'event: done\ndata: {"modelName":"m1"}\n\n',
        'event: progress\ndata: {"status":"after"}\n\n',
      ]),
    );
    const handlers = args();

    await pullOllamaModel(handlers);

    expect(handlers.onProgress).toHaveBeenCalledTimes(1);
    expect(handlers.onDone).toHaveBeenCalledTimes(1);
  });

  it("riporta il messaggio di un frame error", async () => {
    fetchMock.mockResolvedValue(
      streamResponse(['event: error\ndata: {"error":"daemon exploded"}\n\n']),
    );
    const handlers = args();

    await pullOllamaModel(handlers);

    expect(handlers.onError).toHaveBeenCalledWith("daemon exploded");
    expect(handlers.onDone).not.toHaveBeenCalled();
  });

  it("riporta il corpo JSON di un 400 prima dello stream", async () => {
    fetchMock.mockResolvedValue(
      failingResponse(400, { error: "modelName is required (string)" }, "Bad Request"),
    );
    const handlers = args();

    await pullOllamaModel(handlers);

    expect(handlers.onError).toHaveBeenCalledWith("modelName is required (string)");
  });

  it("legge il messaggio dalla busta canonica", async () => {
    fetchMock.mockResolvedValue(
      failingResponse(503, { error: { code: "unavailable", message: "Ollama unreachable" } }),
    );
    const handlers = args();

    await pullOllamaModel(handlers);

    expect(handlers.onError).toHaveBeenCalledWith("Ollama unreachable");
  });

  it("risolve in silenzio quando il segnale è già annullato", async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" }));
    const handlers = args({ signal: controller.signal });

    await expect(pullOllamaModel(handlers)).resolves.toBeUndefined();
    expect(handlers.onError).not.toHaveBeenCalled();
    expect(handlers.onDone).not.toHaveBeenCalled();
  });
});
