// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  isSelectableModel,
  normalizeAvailableModels,
  resolveEffectiveModel,
  type AvailableModel,
} from "@/lib/available-models";

const raw = [
  {
    id: "p1",
    name: "Anthropic",
    type: "anthropic",
    isDefault: false,
    models: [
      {
        id: "m1",
        name: "claude-sonnet-5",
        displayName: "Sonnet",
        isDefault: true,
        isLocal: false,
        isOcr: false,
        isEmbedding: false,
        capabilities: ["tools"],
      },
      {
        id: "m2",
        name: "claude-ocr",
        displayName: null,
        isDefault: false,
        isLocal: false,
        isOcr: true,
        isEmbedding: false,
        capabilities: [],
      },
    ],
  },
  {
    id: "p2",
    name: "Ollama",
    type: "ollama",
    isDefault: true,
    models: [
      {
        id: "m3",
        name: "llama3",
        displayName: null,
        isDefault: false,
        isLocal: true,
        isOcr: false,
        isEmbedding: false,
        capabilities: [],
      },
    ],
  },
];

describe("normalizeAvailableModels", () => {
  it("appiattisce i modelli dei provider in un solo elenco", () => {
    const models = normalizeAvailableModels(raw);
    expect(models.map((model) => model.name)).toEqual(["claude-sonnet-5", "claude-ocr", "llama3"]);
    expect(models[0]?.providerId).toBe("p1");
    expect(models[0]?.providerName).toBe("Anthropic");
    expect(models[0]?.providerType).toBe("anthropic");
    expect(models[0]?.displayName).toBe("Sonnet");
    expect(models[2]?.isLocal).toBe(true);
  });

  it("normalizza isDefault del provider in providerIsDefault", () => {
    const models = normalizeAvailableModels(raw);
    expect(models.find((model) => model.providerId === "p1")?.providerIsDefault).toBe(false);
    expect(models.find((model) => model.providerId === "p2")?.providerIsDefault).toBe(true);

    const withExtra = normalizeAvailableModels([
      ...raw,
      {
        id: "p3",
        name: "OpenAI",
        type: "openai",
        models: [{ id: "m4", name: "gpt-4" }],
      },
    ]);
    expect(withExtra.find((model) => model.providerId === "p2")?.providerIsDefault).toBe(true);
    expect(withExtra.find((model) => model.providerId === "p3")?.providerIsDefault).toBe(false);
  });

  it("scarta i provider e i modelli senza id", () => {
    const models = normalizeAvailableModels([
      { name: "senza id", models: [{ id: "m9", name: "x" }] },
      { id: "p3", name: "Vuoto" },
      { id: "p4", name: "Parziale", models: [{ name: "senza id" }, { id: "m5", name: "ok" }] },
    ]);
    expect(models.map((model) => model.id)).toEqual(["m5"]);
  });

  it("regge una risposta che non è un elenco", () => {
    expect(normalizeAvailableModels(null)).toEqual([]);
    expect(normalizeAvailableModels({})).toEqual([]);
  });
});

describe("isSelectableModel", () => {
  it("marca come non selezionabili i modelli OCR e di embedding", () => {
    const models = normalizeAvailableModels(raw);
    expect(isSelectableModel(models[0] as AvailableModel)).toBe(true);
    expect(isSelectableModel(models[1] as AvailableModel)).toBe(false);
    expect(isSelectableModel({ ...(models[0] as AvailableModel), isEmbedding: true })).toBe(false);
  });
});

describe("resolveEffectiveModel", () => {
  const models = normalizeAvailableModels(raw);

  it("sceglie il modello della chat quando è ancora disponibile", () => {
    const chosen = resolveEffectiveModel(models, { providerId: "p2", model: "llama3" });
    expect(chosen?.name).toBe("llama3");
  });

  it("ricade sul predefinito quando il modello della chat è sparito", () => {
    const chosen = resolveEffectiveModel(models, { providerId: "p9", model: "sparito" });
    expect(chosen?.name).toBe("claude-sonnet-5");
  });

  it("non ricade mai su un modello OCR o di embedding", () => {
    const onlyOcr = normalizeAvailableModels([
      {
        id: "p1",
        name: "P",
        type: "openai",
        models: [
          { id: "m1", name: "ocr", isDefault: true, isOcr: true },
          { id: "m2", name: "chat" },
        ],
      },
    ]);
    const chosen = resolveEffectiveModel(onlyOcr, null);
    expect(chosen?.name).toBe("chat");
  });

  it("restituisce null quando non c'è nessun modello utilizzabile", () => {
    const none = normalizeAvailableModels([
      { id: "p1", name: "P", type: "openai", models: [{ id: "m1", name: "ocr", isOcr: true }] },
    ]);
    expect(resolveEffectiveModel(none, null)).toBeNull();
    expect(resolveEffectiveModel([], null)).toBeNull();
  });

  it("preferisce il modello della chat anche se non è il predefinito", () => {
    const chosen = resolveEffectiveModel(models, { providerId: "p1", model: "claude-ocr" });
    expect(chosen?.name).toBe("claude-sonnet-5");
  });
});
