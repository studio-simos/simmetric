// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeAvailableModels } from "@/lib/available-models";
import { resolveChatModel } from "@/lib/chat-model-chain";

const baseProviders = [
  {
    id: "p1",
    name: "Anthropic",
    type: "anthropic",
    isDefault: false,
    models: [
      { id: "m1", name: "claude-sonnet-5", isDefault: true },
      { id: "m2", name: "claude-ocr", isDefault: false, isOcr: true },
    ],
  },
  {
    id: "p2",
    name: "Ollama",
    type: "ollama",
    isDefault: true,
    models: [
      { id: "m3", name: "llama3", isDefault: false, isLocal: true },
      { id: "m4", name: "gemma2", isDefault: false, isLocal: true },
    ],
  },
  {
    id: "p3",
    name: "OpenAI",
    type: "openai",
    isDefault: false,
    models: [{ id: "m5", name: "gpt-4", isDefault: true }],
  },
];

const models = normalizeAvailableModels(baseProviders);

const baseInput = {
  models,
  localSelection: null,
  chatSelection: null,
  userPreference: null,
  workspaceSelection: null,
};

describe("resolveChatModel — D-04 chain order", () => {
  it("prefers the explicit local pick in this chat over every other tier", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      localSelection: { providerId: "p3", model: "gpt-4" },
      chatSelection: { providerId: "p2", model: "llama3" },
      userPreference: { providerId: "p1", model: "claude-sonnet-5" },
      workspaceSelection: { providerId: "p2", model: "gemma2" },
    });
    expect(chosen?.name).toBe("gpt-4");
  });

  it("lets a persisted chat pin beat a different browser preference", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      chatSelection: { providerId: "p2", model: "llama3" },
      userPreference: { providerId: "p1", model: "claude-sonnet-5" },
    });
    expect(chosen).toMatchObject({ providerId: "p2", name: "llama3" });
  });

  it("uses the browser preference for a chat without a pin", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      userPreference: { providerId: "p3", model: "gpt-4" },
      workspaceSelection: { providerId: "p2", model: "llama3" },
    });
    expect(chosen?.name).toBe("gpt-4");
  });

  it("falls through an unusable local pick to the persisted chat pin", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      localSelection: { providerId: "p9", model: "ghost" },
      chatSelection: { providerId: "p2", model: "llama3" },
    });
    expect(chosen?.name).toBe("llama3");
  });
});

describe("resolveChatModel — D-05 workspace and global tiers", () => {
  it("prefers the workspace default over the global default for a new chat", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      workspaceSelection: { providerId: "p2", model: "gemma2" },
    });
    expect(chosen).toMatchObject({ providerId: "p2", name: "gemma2" });
  });

  it("matches a workspace default by model name when providerId is absent", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      workspaceSelection: { providerId: null, model: "gemma2" },
    });
    expect(chosen).toMatchObject({ providerId: "p2", name: "gemma2" });
  });

  it("treats empty and 'default' workspace model values as absent", () => {
    expect(
      resolveChatModel({
        ...baseInput,
        workspaceSelection: { providerId: "p2", model: "" },
      })?.name,
    ).toBe("claude-sonnet-5");
    expect(
      resolveChatModel({
        ...baseInput,
        workspaceSelection: { providerId: "p2", model: "default" },
      })?.name,
    ).toBe("claude-sonnet-5");
    expect(
      resolveChatModel({
        ...baseInput,
        workspaceSelection: { providerId: "p2", model: null },
      })?.name,
    ).toBe("claude-sonnet-5");
  });

  it("falls through an unknown workspace model or provider to the global default", () => {
    expect(
      resolveChatModel({
        ...baseInput,
        workspaceSelection: { providerId: "p9", model: "gemma2" },
      })?.name,
    ).toBe("claude-sonnet-5");
    expect(
      resolveChatModel({
        ...baseInput,
        workspaceSelection: { providerId: "p2", model: "sparito" },
      })?.name,
    ).toBe("claude-sonnet-5");
  });

  it("prefers the default provider's default model in the global tier", () => {
    const providers = baseProviders.map((provider) => ({
      ...provider,
      models: provider.models.map((model) => ({
        ...model,
        isDefault: model.name === "gemma2" || model.name === "claude-sonnet-5",
      })),
    }));
    const chosen = resolveChatModel({
      ...baseInput,
      models: normalizeAvailableModels(providers),
    });
    expect(chosen).toMatchObject({ providerId: "p2", name: "gemma2" });
  });

  it("falls back to any default model, then any default provider, then the first usable model", () => {
    const defaultModelOnly = resolveChatModel({
      ...baseInput,
      models: normalizeAvailableModels([
        {
          id: "p1",
          name: "A",
          type: "openai",
          models: [
            { id: "m1", name: "first" },
            { id: "m2", name: "default-model", isDefault: true },
          ],
        },
      ]),
    });
    expect(defaultModelOnly?.name).toBe("default-model");

    const defaultProviderOnly = resolveChatModel({
      ...baseInput,
      models: normalizeAvailableModels([
        {
          id: "p1",
          name: "A",
          type: "openai",
          isDefault: false,
          models: [{ id: "m1", name: "first" }],
        },
        {
          id: "p2",
          name: "B",
          type: "openai",
          isDefault: true,
          models: [{ id: "m2", name: "provider-default" }],
        },
      ]),
    });
    expect(defaultProviderOnly?.name).toBe("provider-default");

    const firstUsable = resolveChatModel({
      ...baseInput,
      models: normalizeAvailableModels([
        {
          id: "p1",
          name: "A",
          type: "openai",
          models: [
            { id: "m0", name: "embed", isEmbedding: true },
            { id: "m1", name: "first-chat" },
            { id: "m2", name: "second-chat" },
          ],
        },
      ]),
    });
    expect(firstUsable?.name).toBe("first-chat");
  });
});

describe("resolveChatModel — T-272-03 catalog validation and sentinels", () => {
  it("rejects empty, 'default' and unknown selection values and falls through", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      localSelection: { providerId: "p1", model: "default" },
      chatSelection: { providerId: "", model: "llama3" },
      userPreference: { providerId: "p2", model: "" },
      workspaceSelection: { providerId: "p1", model: "default" },
    });
    expect(chosen?.name).toBe("claude-sonnet-5");
  });

  it("never selects an OCR or embedding model even when a selection points at it", () => {
    const chosen = resolveChatModel({
      ...baseInput,
      localSelection: { providerId: "p1", model: "claude-ocr" },
      userPreference: { providerId: "p1", model: "claude-ocr" },
    });
    expect(chosen?.name).toBe("claude-sonnet-5");
  });

  it("returns null when there is no selectable model", () => {
    expect(
      resolveChatModel({
        ...baseInput,
        models: normalizeAvailableModels([
          {
            id: "p1",
            name: "P",
            type: "openai",
            models: [
              { id: "m1", name: "ocr", isOcr: true, isDefault: true },
              { id: "m2", name: "embed", isEmbedding: true },
            ],
          },
        ]),
      }),
    ).toBeNull();
    expect(resolveChatModel({ ...baseInput, models: [] })).toBeNull();
  });
});
