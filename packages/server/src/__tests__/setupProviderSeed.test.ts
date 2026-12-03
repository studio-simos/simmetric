// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

'use strict';

/**
 * Unit tests for the setup-wizard Provider seed (pure mapping).
 */

import { buildSetupProviderSeed } from "../services/setupProviderSeed";

describe("buildSetupProviderSeed", () => {
  it("ollama: uses the wizard URL, else the configured OLLAMA_BASE_URL", () => {
    expect(
      buildSetupProviderSeed(
        { LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://ollama:11434" },
        "http://localhost:11434",
      ),
    ).toEqual({ name: "Ollama", type: "ollama", baseUrl: "http://ollama:11434", apiKey: undefined });

    expect(buildSetupProviderSeed({ LLM_PROVIDER: "ollama" }, "http://ollama:11434")).toEqual({
      name: "Ollama",
      type: "ollama",
      baseUrl: "http://ollama:11434",
      apiKey: undefined,
    });
  });

  it("remote providers: honour a custom base URL", () => {
    expect(
      buildSetupProviderSeed(
        {
          LLM_PROVIDER: "openai",
          LLM_API_KEY: "sk-test",
          LLM_API_BASE_URL: "https://proxy.example.com/v1",
        },
        "http://ollama:11434",
      ),
    ).toEqual({
      name: "OpenAI",
      type: "openai",
      baseUrl: "https://proxy.example.com/v1",
      apiKey: "sk-test",
    });
  });

  it("remote providers: fall back to the documented API root", () => {
    expect(buildSetupProviderSeed({ LLM_PROVIDER: "anthropic" }, "x")?.baseUrl).toBe(
      "https://api.anthropic.com",
    );
    expect(buildSetupProviderSeed({ LLM_PROVIDER: "openrouter" }, "x")?.baseUrl).toBe(
      "https://openrouter.ai/api/v1",
    );
    expect(buildSetupProviderSeed({ LLM_PROVIDER: "openai" }, "x")?.baseUrl).toBe(
      "https://api.openai.com/v1",
    );
  });

  it("no provider / unknown provider: null (nothing is created)", () => {
    expect(buildSetupProviderSeed(undefined, "x")).toBeNull();
    expect(buildSetupProviderSeed({}, "x")).toBeNull();
    expect(buildSetupProviderSeed({ LLM_PROVIDER: "gemini" }, "x")).toBeNull();
  });
});
