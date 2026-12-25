// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Turn model-chain resolver — Phase 272 (FIX-02, D-04/D-05).
 *
 * One resolution chain shared by `runAgent` and `runAgentStreaming`:
 *   1. explicit request selection (`providerId` / `model` from the caller)
 *   2. workspace default (`WorkspaceAgentConfig.providerId` / `.model`)
 *   3. global default (`Provider.isDefault` + `ProviderModel.isDefault`)
 *   4. env fallback (`buildFallbackConfig` → `LLM_PROVIDER` / `LLM_MODEL`)
 *
 * Sentinel contract (D-05): `""` and the literal `"default"` mean "no pin —
 * follow the chain" for both the request and the workspace selections.
 * Explicit user-selected models stay strict (a missing model surfaces as
 * `missingExplicitModel` so the caller throws `ModelNotAvailableError`);
 * an unusable workspace default is a default, not a user selection, so it
 * logs a warning and falls through to the global tier (RESEARCH A2).
 */
import type { ProviderConfig } from "@simmetric-chat/shared";
import type { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { resolveProviderConfig, resolveProviderConfigStrict } from "../services/providerService";
import {
  getOpenrouterBaseUrl,
  getOpenrouterModel,
} from "../services/runtimeSettingsService";
import { buildFallbackConfig } from "./modelFallback";

export interface TurnModelChainInput {
  providerId?: string | null;
  model?: string | null;
  agentConfig?: {
    providerId?: string | null;
    model?: string | null;
  } | null;
  principalUserId?: string;
  strictModelResolution?: boolean;
  env: ReturnType<typeof getEnv>;
  temperature?: number;
}

export type TurnModelChainResult =
  | { config: ProviderConfig; missingExplicitModel?: undefined }
  | { config: null; missingExplicitModel: string };

/**
 * Normalize a selection value: trim it and treat `""` and the literal
 * `"default"` (the D-05 follow-the-chain sentinel) as absent.
 */
export function normalizeModelSelection(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed === "default") return undefined;
  return trimmed;
}

function hasUsableConfig(config: ProviderConfig | null): config is ProviderConfig {
  // A degraded config means the workspace/model pin was missing and the
  // resolver substituted another model — not usable as a default selection.
  return Boolean(config && config.model && !config.degradedFrom);
}

export async function resolveTurnProviderConfig(
  input: TurnModelChainInput,
): Promise<TurnModelChainResult> {
  const temperature = input.temperature ?? 0.7;
  const requestProviderId = normalizeModelSelection(input.providerId);
  const requestModel = normalizeModelSelection(input.model);
  const wsProviderId = normalizeModelSelection(input.agentConfig?.providerId);
  const wsModel = normalizeModelSelection(input.agentConfig?.model);
  const principalUserId = input.principalUserId;

  const applyTemperature = (config: ProviderConfig): ProviderConfig => {
    config.temperature = temperature;
    return config;
  };

  // 1. Explicit request selection. A concrete user-selected model stays
  //    strict on user-facing paths: missing → missingExplicitModel, no silent
  //    substitution. Lenient callers (widget/connector) keep the degrade
  //    chain. A providerId-only request resolves that provider's default model.
  if (requestModel) {
    if (input.strictModelResolution) {
      const { config } = await resolveProviderConfigStrict(
        requestProviderId,
        requestModel,
        principalUserId,
      );
      if (!config) {
        return { config: null, missingExplicitModel: requestModel };
      }
      return { config: applyTemperature(config) };
    }
    const config = await resolveProviderConfig(requestProviderId, requestModel, principalUserId);
    if (config && config.model) {
      return { config: applyTemperature(config) };
    }
  } else if (requestProviderId) {
    const config = await resolveProviderConfig(requestProviderId, undefined, principalUserId);
    if (config && config.model) {
      return { config: applyTemperature(config) };
    }
  }

  const hasExplicitSelection = Boolean(requestModel || requestProviderId);

  // 2. Workspace default — only when the request carries no selection. The
  //    workspace providerId is passed to the resolver (never mutated onto a
  //    config resolved for another provider). When only `model` is pinned
  //    (no providerId) the resolver searches it across every enabled text
  //    provider before degrading (WR-06). An unusable workspace default logs
  //    and falls through to the global tier without throwing (A2).
  if (!hasExplicitSelection) {
    if (wsProviderId || wsModel) {
      const wsConfig = await resolveProviderConfig(wsProviderId, wsModel, principalUserId);
      if (hasUsableConfig(wsConfig)) {
        return { config: applyTemperature(wsConfig) };
      }
      logger.warn(
        `[model-chain] Workspace default model/provider is unavailable (providerId=${wsProviderId ?? "none"}, model=${wsModel ?? "none"}) — falling back to the global default`,
      );
    }

    // 3. Global default — only after the request/workspace tiers yield nothing
    //    (the resolver already walks its provider tiers internally for an
    //    explicit request, so an explicit miss goes straight to env fallback).
    const globalConfig = await resolveProviderConfig(undefined, undefined, principalUserId);
    if (hasUsableConfig(globalConfig)) {
      return { config: applyTemperature(globalConfig) };
    }
  }

  // 4. Env fallback — only the explicit requested model is forwarded (never an
  //    unresolved workspace model), so env.LLM_MODEL / LLM_PROVIDER apply.
  //    Phase 282 (CFG-03): the two promoted OpenRouter keys resolve through
  //    runtimeSettingsService and ride explicit overrides into the pure builder.
  const openrouterBaseUrl = await getOpenrouterBaseUrl();
  const openrouterModel = await getOpenrouterModel();
  return {
    config: buildFallbackConfig(input.env, requestModel ?? "", temperature, {
      openrouterBaseUrl,
      openrouterModel,
    }),
  };
}
