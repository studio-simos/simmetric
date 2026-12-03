// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeProvider,
  normalizeProviders,
  normalizeRefreshResult,
} from "@/lib/provider-normalize";
import * as providerNormalize from "@/lib/provider-normalize";
import * as providerTypes from "@/lib/provider-types";

describe("normalizeProviders", () => {
  it("legge un provider con i suoi modelli", () => {
    const [provider] = normalizeProviders([
      {
        id: "p1",
        name: "Anthropic",
        type: "anthropic",
        baseUrl: "https://api.anthropic.com",
        apiKey: "sk-a****wxyz",
        isEnabled: true,
        isDefault: true,
        lastError: null,
        lastSyncAt: "2026-11-03T10:00:00Z",
        models: [
          {
            id: "m1",
            name: "claude-sonnet-5",
            displayName: null,
            isEnabled: true,
            isAvailable: true,
            isOcr: false,
            isEmbedding: false,
            isDefault: true,
          },
        ],
      },
    ]);

    expect(provider?.name).toBe("Anthropic");
    expect(provider?.type).toBe("anthropic");
    expect(provider?.isDefault).toBe(true);
    expect(provider?.apiKey).toBe("sk-a****wxyz");
    expect(provider?.models).toHaveLength(1);
    expect(provider?.models[0]?.name).toBe("claude-sonnet-5");
    expect(provider?.models[0]?.isDefault).toBe(true);
  });

  it("scarta le righe senza id o senza nome", () => {
    const rows = normalizeProviders([
      { name: "senza id" },
      { id: "p2" },
      { id: "p3", name: "Ollama" },
    ]);
    expect(rows.map((row) => row.id)).toEqual(["p3"]);
  });

  it("usa UNKNOWN per un tipo non riconosciuto", () => {
    const [provider] = normalizeProviders([
      { id: "p1", name: "X", type: "boh", baseUrl: "https://x.it" },
    ]);
    expect(provider?.type).toBe("UNKNOWN");
  });

  it("tratta chiave, errore e modelli assenti come assenza di dati", () => {
    const [provider] = normalizeProviders([
      { id: "p1", name: "Ollama", type: "ollama", baseUrl: "http://ollama:11434" },
    ]);
    expect(provider?.apiKey).toBeNull();
    expect(provider?.lastError).toBeNull();
    expect(provider?.lastSyncAt).toBeNull();
    expect(provider?.isEnabled).toBe(true);
    expect(provider?.models).toEqual([]);
  });

  it("scarta una risposta che non è un elenco", () => {
    expect(normalizeProviders(null)).toEqual([]);
    expect(normalizeProviders({ id: "p1" })).toEqual([]);
  });

  it("legge temperatura, token massimi e origine del modello", () => {
    const [provider] = normalizeProviders([
      {
        id: "p1",
        name: "Ollama",
        type: "ollama",
        models: [
          { id: "m1", name: "locale", temperature: 0.5, maxTokens: 4096, isLocal: true },
          { id: "m2", name: "cloud", temperature: "0.7", maxTokens: "8192", isLocal: false },
        ],
      },
    ]);

    expect(provider?.models[0]).toMatchObject({
      temperature: 0.5,
      maxTokens: 4096,
      isLocal: true,
    });
    // Prisma Decimals may arrive as strings; they still normalize to numbers.
    expect(provider?.models[1]).toMatchObject({
      temperature: 0.7,
      maxTokens: 8192,
      isLocal: false,
    });
  });

  it("tratta parametri assenti o non finiti come null e isLocal come false", () => {
    const [provider] = normalizeProviders([
      {
        id: "p1",
        name: "X",
        models: [
          {
            id: "m1",
            name: "a",
            temperature: "boh",
            maxTokens: Number.POSITIVE_INFINITY,
          },
        ],
      },
    ]);

    expect(provider?.models[0]?.temperature).toBeNull();
    expect(provider?.models[0]?.maxTokens).toBeNull();
    expect(provider?.models[0]?.isLocal).toBe(false);
  });
});

describe("normalizeProvider", () => {
  it("legge un singolo provider", () => {
    expect(normalizeProvider({ id: "p1", name: "OpenAI", type: "openai" })?.id).toBe("p1");
  });

  it("rifiuta un provider senza id", () => {
    expect(normalizeProvider({ name: "OpenAI" })).toBeNull();
  });

  it("legge endpointType per un provider generico", () => {
    const [provider] = normalizeProviders([
      {
        id: "p1",
        name: "Generico",
        type: "generic",
        endpointType: "gemini",
        baseUrl: "https://example.test",
      },
    ]);

    expect(provider?.type).toBe("generic");
    expect(provider?.endpointType).toBe("gemini");
  });

  it("restituisce endpointType null quando manca o è fuori vocabolario", () => {
    const [senzaCampo] = normalizeProviders([
      { id: "p1", name: "OpenAI", type: "openai", baseUrl: "https://api.openai.com" },
    ]);
    const [valoreIgnoto] = normalizeProviders([
      { id: "p2", name: "Boh", type: "generic", endpointType: "azure" },
    ]);

    expect(senzaCampo?.endpointType).toBeNull();
    expect(valoreIgnoto?.endpointType).toBeNull();
  });
});

describe("provider vocabulary", () => {
  it("riconosce generic senza mostrare UNKNOWN", () => {
    expect(providerNormalize.asProviderType("generic")).toBe("generic");
  });

  it("deriva ENDPOINT_TYPES dal contratto condiviso", () => {
    expect([...providerTypes.ENDPOINT_TYPES]).toEqual(["openai", "anthropic", "gemini"]);
  });

  it("riserva la creazione avanzata ai sette tipi preesistenti", () => {
    expect([...providerTypes.ADVANCED_PROVIDER_TYPES]).toHaveLength(7);
    expect(providerTypes.ADVANCED_PROVIDER_TYPES).not.toContain("generic");
    expect(providerTypes.PROVIDER_TYPES).toContain("generic");
  });
});

describe("normalizeProbeResult", () => {
  it("legge un esito positivo con i modelli", () => {
    expect(providerNormalize.normalizeProbeResult({ ok: true, models: ["a", "b"] })).toEqual({
      ok: true,
      models: ["a", "b"],
    });
  });

  it("legge un esito negativo con il messaggio redatto", () => {
    expect(providerNormalize.normalizeProbeResult({ ok: false, error: "Probe timed out" })).toEqual({
      ok: false,
      error: "Probe timed out",
    });
  });

  it("rifiuta un payload senza ok booleano", () => {
    expect(providerNormalize.normalizeProbeResult({ models: ["a"] })).toBeNull();
    expect(providerNormalize.normalizeProbeResult(null)).toBeNull();
    expect(providerNormalize.normalizeProbeResult("ok")).toBeNull();
  });

  it("scarta modelli non stringa ed error non stringa", () => {
    expect(
      providerNormalize.normalizeProbeResult({ ok: true, models: ["a", 2, null], error: 5 }),
    ).toEqual({ ok: true, models: ["a"] });
  });
});

describe("normalizeRefreshResult", () => {
  it("legge l'esito di un aggiornamento modelli", () => {
    const result = normalizeRefreshResult({ refreshed: 3, models: [{ id: "m1", name: "a" }] });
    expect(result?.refreshed).toBe(3);
    expect(result?.models.map((model) => model.id)).toEqual(["m1"]);
  });

  it("limita un conteggio negativo a zero e accetta modelli assenti", () => {
    expect(normalizeRefreshResult({ refreshed: -2 })).toEqual({ refreshed: 0, models: [] });
    expect(normalizeRefreshResult({})).toEqual({ refreshed: 0, models: [] });
  });

  it("rifiuta una risposta che non è un oggetto", () => {
    expect(normalizeRefreshResult(null)).toBeNull();
    expect(normalizeRefreshResult("ok")).toBeNull();
  });
});
