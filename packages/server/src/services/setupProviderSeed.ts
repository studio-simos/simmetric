// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Seed descriptor for the Provider row created by the setup wizard.
 *
 * The wizard persists the LLM choice as `systemConfig` keys only, which are
 * invisible in Settings → Providers (that page lists `Provider` rows). This
 * helper derives the row the post-commit step creates, keeping the mapping
 * pure and unit-testable (no Prisma, no env access).
 *
 * Base-URL rules mirror the wizard probe's `buildProviderUrl` expectations:
 * Ollama uses the operator-configured `OLLAMA_BASE_URL` (the compose sibling),
 * while the remote providers use their documented API roots, including the
 * version segment the SDKs expect.
 */

export type SetupProviderSeed = {
  name: string;
  type: string;
  baseUrl: string;
  apiKey?: string;
};

const PROVIDER_NAMES: Record<string, string> = {
  ollama: "Ollama",
  openai: "OpenAI",
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
};

const DEFAULT_BASE_URLS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com",
  openrouter: "https://openrouter.ai/api/v1",
};

export type SetupProviderConfig = {
  LLM_PROVIDER?: string;
  LLM_API_KEY?: string;
  LLM_API_BASE_URL?: string;
  OLLAMA_BASE_URL?: string;
};

/**
 * Build the Provider row for the wizard's LLM choice, or null when the
 * config carries no (known) provider.
 * @param config the `initialize` config block
 * @param envOllamaBaseUrl the server's configured OLLAMA_BASE_URL fallback
 */
export function buildSetupProviderSeed(
  config: SetupProviderConfig | undefined,
  envOllamaBaseUrl: string,
): SetupProviderSeed | null {
  const type = config?.LLM_PROVIDER;
  if (!type || !Object.prototype.hasOwnProperty.call(PROVIDER_NAMES, type)) return null;

  const baseUrl =
    type === "ollama"
      ? config?.OLLAMA_BASE_URL || envOllamaBaseUrl
      : config?.LLM_API_BASE_URL || DEFAULT_BASE_URLS[type];

  if (!baseUrl) return null;

  return {
    name: PROVIDER_NAMES[type] as string,
    type,
    baseUrl,
    apiKey: config?.LLM_API_KEY,
  };
}
