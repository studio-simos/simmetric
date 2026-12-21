// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import type { AvailableModel } from "@/lib/available-models";
import { createStreamState } from "@/lib/chat-stream";
import {
  compareTargets,
  initialPaneSelection,
  isCompareShortcut,
  isMacPlatform,
  sameSelection,
  selectableModels,
  shortcutLabel,
  turnFromStream,
} from "@/lib/model-compare";

function model(overrides: Partial<AvailableModel>): AvailableModel {
  return {
    id: overrides.id ?? "m1",
    name: overrides.name ?? "gemma",
    displayName: overrides.displayName ?? null,
    providerId: overrides.providerId ?? "p1",
    providerName: overrides.providerName ?? "Ollama",
    providerType: overrides.providerType ?? "ollama",
    isLocal: overrides.isLocal ?? true,
    isDefault: overrides.isDefault ?? false,
    providerIsDefault: overrides.providerIsDefault ?? false,
    isOcr: overrides.isOcr ?? false,
    isEmbedding: overrides.isEmbedding ?? false,
    capabilities: overrides.capabilities ?? [],
  };
}

describe("compareTargets", () => {
  it("sends to both panes unless narrowed, and then only to the active one", () => {
    expect(compareTargets(false, "A")).toEqual(["A", "B"]);
    expect(compareTargets(false, "B")).toEqual(["A", "B"]);
    expect(compareTargets(true, "A")).toEqual(["A"]);
    expect(compareTargets(true, "B")).toEqual(["B"]);
  });
});

describe("initialPaneSelection", () => {
  it("starts both panes on the model the user last chose", () => {
    const models = [
      model({ providerId: "p1", name: "alpha" }),
      model({ providerId: "p2", name: "beta" }),
    ];
    expect(initialPaneSelection(models, { providerId: "p2", model: "beta" })).toEqual({
      providerId: "p2",
      model: "beta",
    });
  });

  it("falls back to the default model when the remembered one is gone", () => {
    const models = [
      model({ providerId: "p1", name: "alpha" }),
      model({ providerId: "p2", name: "beta", isDefault: true }),
    ];
    expect(initialPaneSelection(models, { providerId: "p9", model: "sparito" })).toEqual({
      providerId: "p2",
      model: "beta",
    });
  });

  it("is null when there is nothing to choose", () => {
    expect(initialPaneSelection([], { providerId: "p1", model: "alpha" })).toBeNull();
    expect(initialPaneSelection([model({ isEmbedding: true })], null)).toBeNull();
  });
});

describe("selectableModels", () => {
  it("leaves out the models that cannot hold a conversation", () => {
    const models = [
      model({ name: "chat" }),
      model({ name: "embed", isEmbedding: true }),
      model({ name: "ocr", isOcr: true }),
    ];
    expect(selectableModels(models).map((entry) => entry.name)).toEqual(["chat"]);
  });
});

describe("sameSelection", () => {
  it("compares by provider and model, not by identity", () => {
    expect(sameSelection({ providerId: "p", model: "m" }, { providerId: "p", model: "m" })).toBe(
      true,
    );
    expect(sameSelection({ providerId: "p", model: "m" }, { providerId: "p", model: "x" })).toBe(
      false,
    );
    expect(sameSelection(null, null)).toBe(true);
    expect(sameSelection(null, { providerId: "p", model: "m" })).toBe(false);
  });
});

describe("turnFromStream", () => {
  it("keeps the answer the server reported, with the model it used", () => {
    const state = {
      ...createStreamState(null),
      content: "Ciao",
      done: { chatId: "c1", messageId: "m1", model: "gemma:2b", content: "Ciao!" },
    };
    expect(turnFromStream(state, "Domanda", "gemma")).toEqual({
      prompt: "Domanda",
      answer: "Ciao!",
      model: "gemma:2b",
      error: null,
    });
  });

  it("keeps a stopped answer instead of erasing what the reader saw", () => {
    const state = { ...createStreamState(null), content: "parziale" };
    expect(turnFromStream(state, "Domanda", "gemma")).toEqual({
      prompt: "Domanda",
      answer: "parziale",
      model: "gemma",
      error: null,
    });
  });

  it("shows an error even when no token arrived", () => {
    const state = { ...createStreamState(null), error: "Modello non disponibile" };
    expect(turnFromStream(state, "Domanda", null)).toEqual({
      prompt: "Domanda",
      answer: "",
      model: null,
      error: "Modello non disponibile",
    });
  });

  it("has nothing to show when a run was stopped before the first token", () => {
    expect(turnFromStream(createStreamState(null), "Domanda", "gemma")).toBeNull();
  });
});

describe("isCompareShortcut", () => {
  const base = {
    code: "KeyM",
    key: "M",
    ctrlKey: false,
    metaKey: false,
    shiftKey: true,
    altKey: false,
  };

  it("fires on Ctrl+Shift+M and on Cmd+Shift+M", () => {
    expect(isCompareShortcut({ ...base, ctrlKey: true })).toBe(true);
    expect(isCompareShortcut({ ...base, metaKey: true })).toBe(true);
  });

  it("does not fire while typing an M", () => {
    expect(isCompareShortcut({ ...base, shiftKey: false })).toBe(false);
    expect(isCompareShortcut({ ...base, key: "m", shiftKey: false })).toBe(false);
  });

  it("wants the whole chord", () => {
    expect(isCompareShortcut({ ...base, ctrlKey: true, altKey: true })).toBe(false);
    expect(isCompareShortcut({ ...base, code: "KeyN", key: "N", ctrlKey: true })).toBe(false);
  });

  it("works on a layout where M sits elsewhere, and on events without a code", () => {
    expect(isCompareShortcut({ ...base, code: "", ctrlKey: true })).toBe(true);
    expect(isCompareShortcut({ ...base, code: "Semicolon", key: "m", ctrlKey: true })).toBe(true);
  });
});

describe("shortcutLabel", () => {
  it("names the chord the way the platform writes it", () => {
    expect(shortcutLabel(true)).toBe("⌘⇧M");
    expect(shortcutLabel(false)).toBe("Ctrl+Shift+M");
  });

  it("recognises a Mac from the user agent", () => {
    expect(isMacPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)")).toBe(true);
    expect(isMacPlatform("Mozilla/5.0 (X11; Linux x86_64)")).toBe(false);
  });
});
