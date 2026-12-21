// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { modelLocalityI18nKey, ollamaLocality } from "@/lib/model-locality";

describe("ollamaLocality", () => {
  it("returns null for non-Ollama providers", () => {
    expect(ollamaLocality({ providerType: "anthropic", isLocal: true })).toBeNull();
    expect(ollamaLocality({ providerType: "openai", isLocal: false })).toBeNull();
  });

  it("returns local for an Ollama model with isLocal true", () => {
    expect(ollamaLocality({ providerType: "ollama", isLocal: true })).toBe("local");
  });

  it("returns cloud for an Ollama model with isLocal false", () => {
    expect(ollamaLocality({ providerType: "ollama", isLocal: false })).toBe("cloud");
  });

  it("keeps foo:cloud local when the server says isLocal true", () => {
    const model = {
      providerType: "ollama" as const,
      isLocal: true,
      name: "foo:cloud",
      capabilities: ["cloud"],
    };
    expect(ollamaLocality(model)).toBe("local");
  });

  it("keeps gemma cloud when the server says isLocal false", () => {
    const model = {
      providerType: "ollama" as const,
      isLocal: false,
      name: "gemma",
      capabilities: [],
    };
    expect(ollamaLocality(model)).toBe("cloud");
  });
});

describe("modelLocalityI18nKey", () => {
  it("maps each locality to its chat.model translation key", () => {
    expect(modelLocalityI18nKey("local")).toBe("chat.model.local");
    expect(modelLocalityI18nKey("cloud")).toBe("chat.model.cloud");
  });
});
