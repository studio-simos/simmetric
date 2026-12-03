// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";

const ocrLanguages = [
  { code: "deu", label: "Tedesco" },
  { code: "eng", label: "Inglese" },
  { code: "fra", label: "Francese" },
  { code: "ita", label: "Italiano" },
  { code: "por", label: "Portoghese" },
  { code: "rus", label: "Russo" },
  { code: "spa", label: "Spagnolo" },
] as const;

interface LlmProvider {
  id: string;
  name: string;
  icon: string;
  baseUrl: string;
  isDefault: boolean;
  models: string[];
}

const llmProviders: LlmProvider[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    icon: "🤖",
    baseUrl: "https://api.anthropic.com",
    isDefault: false,
    models: [
      "claude-fable-5",
      "claude-fable-5-1",
      "claude-haiku-4-5-20251001",
      "claude-haiku-5-5",
      "claude-opus-4-5-20251101",
      "claude-opus-4-6",
      "claude-opus-4-7",
      "claude-opus-4-8",
      "claude-opus-5",
      "claude-opus-5-5",
      "claude-sonnet-4-5-20250929",
      "claude-sonnet-4-6",
      "claude-sonnet-5",
      "claude-sonnet-5-5",
    ],
  },
  {
    id: "ollama",
    name: "Ollama",
    icon: "🏠",
    baseUrl: "http://ollama:11434",
    isDefault: true,
    models: [
      "deepseek-v4.1-flash:cloud",
      "glm-5.3:cloud",
      "glm-5.3-flash:cloud",
      "mistral-large-4:cloud",
    ],
  },
];

const allModels = llmProviders.flatMap((p) => p.models);

/** Masks an API key, keeping only the last 4 characters. */
export const maskKey = (key: string): string => `••••••••••${key.slice(-4)}`;

type OcrEngine = "tesseract" | "ollama";

interface SettingsState {
  firstName: string;
  lastName: string;
  email: string;
  customInstructions: string;
  defaultModel: string;
  planMode: boolean;
  providerKeys: Record<string, string>;
  temperature: number;
  maxTokens: number;
  synthesisModel: string;
  ocrEngine: OcrEngine;
  ocrLanguages: string[];
  ocrProfile: string;
  ocrInstructions: string;
  update: (patch: Partial<Omit<SettingsState, "update">>) => void;
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set) => ({
      firstName: "Mario",
      lastName: "Rossi",
      email: "admin@simmetric-chat.local",
      customInstructions: "",
      defaultModel: "deepseek-v4.1-flash:cloud",
      planMode: false,
      providerKeys: {},
      temperature: 0.7,
      maxTokens: 4096,
      synthesisModel: "deepseek-v4.1-flash:cloud",
      ocrEngine: "tesseract",
      ocrLanguages: ["ita", "eng"],
      ocrProfile: "generico",
      ocrInstructions: "",
      update: (patch) => set(patch),
    }),
    {
      name: "simmetric-settings",
      storage: createJSONStorage(() => localStorage),
      skipHydration: true,
    },
  ),
);
