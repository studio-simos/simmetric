// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import type { AvailableModel } from "@/lib/available-models";
import {
  EMBEDDING_PROVIDER_TYPES,
  embeddingModelsFor,
  embeddingTypesOffered,
  parseMaxTokens,
  parseTemperature,
  resolveEmbeddingType,
} from "@/lib/llm-settings";

function model(overrides: Partial<AvailableModel> & { name: string }): AvailableModel {
  return {
    id: overrides.id ?? overrides.name,
    name: overrides.name,
    displayName: overrides.displayName ?? null,
    providerId: overrides.providerId ?? "p1",
    providerName: overrides.providerName ?? "Ollama",
    providerType: overrides.providerType ?? "ollama",
    isLocal: overrides.isLocal ?? true,
    isDefault: overrides.isDefault ?? false,
    providerIsDefault: overrides.providerIsDefault ?? false,
    isOcr: overrides.isOcr ?? false,
    isEmbedding: overrides.isEmbedding ?? true,
    capabilities: overrides.capabilities ?? [],
  };
}

const models = [
  model({ name: "nomic-embed-text", providerName: "Ollama", providerType: "ollama" }),
  model({ name: "llava:latest", isEmbedding: false }),
  model({
    name: "text-embedding-3-small",
    id: "e2",
    providerName: "OpenAI",
    providerType: "openai",
    isLocal: false,
  }),
];

describe("EMBEDDING_PROVIDER_TYPES", () => {
  it("sono i tipi che il server sa risolvere", () => {
    expect([...EMBEDDING_PROVIDER_TYPES]).toEqual(["local", "openai", "ollama", "hf-local"]);
  });
});

describe("embeddingTypesOffered", () => {
  it("offre un tipo per provider con almeno un modello di embedding", () => {
    expect(embeddingTypesOffered(models)).toEqual([
      { type: "local", modelCount: 0, providerName: "local" },
      { type: "ollama", modelCount: 1, providerName: "Ollama" },
      { type: "openai", modelCount: 1, providerName: "OpenAI" },
    ]);
  });

  it("conta solo i modelli di embedding", () => {
    const offered = embeddingTypesOffered(models);
    expect(offered.find((entry) => entry.type === "ollama")?.modelCount).toBe(1);
  });
});

describe("embeddingModelsFor", () => {
  it("restituisce i modelli di embedding del tipo scelto", () => {
    expect(embeddingModelsFor(models, "ollama").map((entry) => entry.name)).toEqual([
      "nomic-embed-text",
    ]);
    expect(embeddingModelsFor(models, "local")).toEqual([]);
  });
});

describe("resolveEmbeddingType", () => {
  it("un tipo noto resta", () => {
    expect(resolveEmbeddingType("ollama", models)).toEqual({ type: "ollama", known: true });
  });

  it("un id di provider diventa il suo tipo", () => {
    expect(resolveEmbeddingType("p1", models)).toEqual({ type: "ollama", known: true });
  });

  it("un valore che non è né un tipo né un id resta, dichiarato sconosciuto", () => {
    expect(resolveEmbeddingType("qualcosa", models)).toEqual({
      type: "qualcosa",
      known: false,
    });
  });

  it("il vuoto è il default del server", () => {
    expect(resolveEmbeddingType("", models)).toEqual({ type: "local", known: true });
  });
});

describe("parseTemperature", () => {
  it("accetta solo i valori che il server accetta", () => {
    expect(parseTemperature("0.7")).toBe(0.7);
    expect(parseTemperature("0")).toBe(0);
    expect(parseTemperature("2")).toBe(2);
    expect(parseTemperature("3")).toBeNull();
    expect(parseTemperature("abc")).toBeNull();
  });
});

describe("parseMaxTokens", () => {
  it("accetta solo interi positivi", () => {
    expect(parseMaxTokens("4096")).toBe(4096);
    expect(parseMaxTokens("0")).toBeNull();
    expect(parseMaxTokens("1.5")).toBeNull();
    expect(parseMaxTokens("")).toBeNull();
  });
});
