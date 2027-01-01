// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE, NOTICE and LICENSE-COMMERCIAL.md at the repository root for full terms.

/**
 * Phase 280 (DLP-01, D-01/D-02/D-03) — dedicated DLP analysis model resolver.
 *
 * Reads the single global `DLP_MODEL` SystemConfig row (JSON
 * `{ providerId, model, allowCloud }`, with the empty string sentinel meaning
 * "automatic local Ollama") through the DB > ENV cascade, resolves the
 * dedicated NER target independently from the chat provider chain, and exposes
 * the ONE cloud/local classification predicate (`classifyDlpModelCloud`) shared
 * by the resolver, the egress gate and the privacy ledger. Classification always
 * consumes the effective resolved destination (`resolveOllamaUrl(provider.baseUrl)`
 * for Ollama providers), the same URL that is dispatched — never the raw
 * placeholder.
 *
 * Fail-safe posture: missing, malformed, invalid or unreadable settings map to
 * the automatic sentinel and warn with the key name only (never the stored
 * value). Provider/model rows are loaded inside `bypassTenantScope` with a
 * deterministic ordering so the admin route (tenant ALS) and the scan worker
 * (no ALS) observe the same provider universe.
 */

import {
  dlpModelSettingSchema,
  isCloudModelName,
  isLocalDestination,
  type DlpModelOption,
  type DlpModelSetting,
  type DlpModelState,
  type ProviderConfig,
} from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { bypassTenantScope } from "../utils/tenantContext";
import { decrypt } from "./encryptionService";
import { isImageEgressBlocked } from "./images/egressGuard";
import { effectiveProviderType, resolveOllamaUrl } from "./providerService";
import { getSetting } from "./systemConfigService";

export const DLP_MODEL_KEY = "DLP_MODEL" as const;

/** Resolved DLP model target plus the provider configuration used for NER. */
export interface ResolvedDlpModel {
  providerId: string;
  model: string;
  cloud: boolean;
  providerConfig: ProviderConfig;
}

/** Wire/stored shape of the empty automatic sentinel. */
function autoSetting(): DlpModelSetting {
  return { providerId: "", model: "", allowCloud: false };
}

/**
 * D-03 — the single server-side cloud/local predicate.
 *
 * Cloud when: the provider is not `ollama`, the model name ends with `:cloud`,
 * or the base URL is a non-local destination. Local only for an `ollama`
 * provider with a non-`:cloud` model on a local destination.
 */
export function classifyDlpModelCloud(
  providerType: string,
  model: string,
  baseUrl: string,
): boolean {
  return (
    providerType !== "ollama" ||
    isCloudModelName(model) ||
    !isLocalDestination(baseUrl)
  );
}

/**
 * Parse a raw stored `DLP_MODEL` value fail-safe:
 * - undefined / null / empty / whitespace -> automatic sentinel, no warning;
 * - malformed JSON or schema failure -> automatic sentinel, warn with key only;
 * - valid JSON -> the normalized setting.
 */
export function parseDlpModelSetting(
  raw: string | undefined | null,
): DlpModelSetting {
  if (raw === undefined || raw === null || raw.trim() === "") {
    return autoSetting();
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    logger.warn(
      "[dlp-model] DLP_MODEL is malformed — defaulting to automatic local Ollama",
      { key: DLP_MODEL_KEY },
    );
    return autoSetting();
  }

  const parsed = dlpModelSettingSchema.safeParse(parsedJson);
  if (!parsed.success) {
    logger.warn(
      "[dlp-model] DLP_MODEL is invalid — defaulting to automatic local Ollama",
      { key: DLP_MODEL_KEY },
    );
    return autoSetting();
  }
  return parsed.data;
}

/**
 * Read the global `DLP_MODEL` row (no organizationId — global only) and parse
 * it fail-safe. A thrown read error warns with the key name and resolves to the
 * automatic sentinel; it never propagates.
 */
export async function readStoredDlpModelSetting(): Promise<DlpModelSetting> {
  try {
    const entry = await getSetting(DLP_MODEL_KEY);
    return parseDlpModelSetting(entry.value);
  } catch {
    logger.warn(
      "[dlp-model] DLP_MODEL is unreadable — defaulting to automatic local Ollama",
      { key: DLP_MODEL_KEY },
    );
    return autoSetting();
  }
}

/** Provider row shape consumed by the DLP resolvers (enabled text providers).
 * @public — pinned by dlpModel tests. */
export interface DlpProviderModelRow {
  name: string;
  displayName: string | null;
  isEnabled: boolean;
  isAvailable: boolean;
  isImage: boolean;
  isOcr: boolean;
  isEmbedding: boolean;
  isDefault: boolean;
  temperature: number | null;
  maxTokens: number | null;
}

/** @public — provider row shape pinned by dlpModel tests. */
export interface DlpProviderRow {
  id: string;
  name: string;
  type: string;
  endpointType: string | null;
  kind: string;
  baseUrl: string;
  apiKey: string | null;
  organizationId: string;
  isEnabled: boolean;
  isDefault: boolean;
  models: DlpProviderModelRow[];
}

function isSelectableDlpModel(model: DlpProviderModelRow): boolean {
  return (
    model.isEnabled &&
    model.isAvailable &&
    !model.isImage &&
    !model.isOcr &&
    !model.isEmbedding
  );
}

/** Deterministic provider order: isDefault desc, organizationId asc, name asc. */
function compareDlpProviders(a: DlpProviderRow, b: DlpProviderRow): number {
  if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
  if (a.organizationId !== b.organizationId) {
    return a.organizationId < b.organizationId ? -1 : 1;
  }
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return 0;
}

/** Deterministic model order: isDefault desc, name asc. */
function compareDlpModels(
  a: DlpProviderModelRow,
  b: DlpProviderModelRow,
): number {
  if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return 0;
}

/**
 * Module-private loader for enabled text providers and their selectable models.
 *
 * The admin route (tenant ALS set) and the scan worker (no ALS) MUST see the
 * same provider universe so the route echo and the runtime resolution agree;
 * `bypassTenantScope` is the documented admin/platform escape hatch for that
 * (Pitfall 6). The query orders deterministically and the in-memory
 * filter/sort repeats the same contract so both callers stay deterministic even
 * if a driver returns rows unordered.
 */
async function loadEnabledTextProviders(): Promise<DlpProviderRow[]> {
  const providers = await bypassTenantScope(() =>
    prisma.provider.findMany({
      where: { isEnabled: true, kind: { not: "image" } },
      include: {
        models: {
          where: {
            isEnabled: true,
            isAvailable: true,
            isImage: false,
            isOcr: false,
            isEmbedding: false,
          },
          orderBy: [{ isDefault: "desc" }, { name: "asc" }],
        },
      },
      orderBy: [
        { isDefault: "desc" },
        { organizationId: "asc" },
        { name: "asc" },
      ],
    }),
  );

  return providers
    .filter((provider) => provider.isEnabled && provider.kind !== "image")
    .map((provider) => ({
      ...provider,
      models: provider.models
        .filter(isSelectableDlpModel)
        .sort(compareDlpModels),
    }))
    .sort(compareDlpProviders);
}

/** Module-level warn-once guard for "no local Ollama model is available". */
let warnedNoLocalModel = false;

/**
 * Automatic DLP arm (D-02/D-04): deterministically pick the first local
 * Ollama model. Never selects a `:cloud` model, a remote-baseUrl Ollama
 * provider, or a non-Ollama provider — when nothing local exists, returns null
 * (no NER; deterministic tiers proceed) and warns once per process.
 */
export async function resolveAutoDlpModel(): Promise<ResolvedDlpModel | null> {
  const providers = await loadEnabledTextProviders();

  for (const provider of providers) {
    if (provider.type !== "ollama") continue;
    const resolvedBaseUrl = resolveOllamaUrl(provider.baseUrl);
    for (const model of provider.models) {
      if (classifyDlpModelCloud("ollama", model.name, resolvedBaseUrl)) {
        continue;
      }
      try {
        // maxTokens is deliberately left unset (provider default) so the
        // strict-JSON NER response is never truncated by a chat-sized cap.
        // isLocal is true only because the resolved destination classified
        // local — a placeholder resolving to a remote host was skipped above.
        const providerConfig: ProviderConfig = {
          providerId: provider.id,
          type: "ollama",
          baseUrl: resolvedBaseUrl,
          apiKey: provider.apiKey ? decrypt(provider.apiKey) : null,
          model: model.name,
          displayName: model.displayName || null,
          temperature: model.temperature ?? 0,
          isLocal: true,
        };
        return {
          providerId: provider.id,
          model: model.name,
          cloud: false,
          providerConfig,
        };
      } catch {
        logger.warn(
          "[dlp-model] failed to build the automatic local Ollama DLP provider config",
          { key: DLP_MODEL_KEY, providerId: provider.id },
        );
      }
    }
  }

  if (!warnedNoLocalModel) {
    warnedNoLocalModel = true;
    logger.warn(
      "[dlp-model] no local Ollama DLP model available — NER disabled",
      { key: DLP_MODEL_KEY },
    );
  }
  return null;
}

/**
 * Exact explicit resolution (D-02/D-03): resolve the requested enabled
 * provider + selectable model, classify it with the single predicate, and
 * build the provider config. Returns null + a key-name-only warning when the
 * provider/model is absent, disabled, image-only, or a `generic` row without
 * a usable endpoint type. Does NOT apply the `allowCloud` gate (the write
 * route calls this directly to classify a candidate before persisting).
 */
export async function resolveDlpModelSelection(
  providerId: string,
  modelName: string,
): Promise<ResolvedDlpModel | null> {
  const providers = await loadEnabledTextProviders();

  const provider = providers.find((candidate) => candidate.id === providerId);
  if (!provider) {
    logger.warn("[dlp-model] selected DLP provider is not resolvable", {
      key: DLP_MODEL_KEY,
      providerId,
    });
    return null;
  }

  let effectiveType: ProviderConfig["type"];
  try {
    effectiveType = effectiveProviderType(provider.type, provider.endpointType);
  } catch {
    logger.warn(
      "[dlp-model] selected DLP provider has no usable endpoint type",
      { key: DLP_MODEL_KEY, providerId },
    );
    return null;
  }

  const model = provider.models.find((candidate) => candidate.name === modelName);
  if (!model) {
    logger.warn("[dlp-model] selected DLP model is not resolvable", {
      key: DLP_MODEL_KEY,
      providerId,
      model: modelName,
    });
    return null;
  }

  const resolvedBaseUrl =
    effectiveType === "ollama"
      ? resolveOllamaUrl(provider.baseUrl)
      : provider.baseUrl;
  const cloud = classifyDlpModelCloud(
    effectiveType,
    model.name,
    resolvedBaseUrl,
  );

  try {
    // maxTokens is deliberately left unset (provider default): a non-Ollama
    // model row whose maxTokens is null (or carries a small chat cap) must
    // never truncate the strict-JSON NER entities response.
    const providerConfig: ProviderConfig = {
      providerId: provider.id,
      type: effectiveType,
      baseUrl: resolvedBaseUrl,
      apiKey: provider.apiKey ? decrypt(provider.apiKey) : null,
      model: model.name,
      displayName: model.displayName || null,
      temperature: model.temperature ?? 0,
      isLocal: !cloud,
    };
    return {
      providerId: provider.id,
      model: model.name,
      cloud,
      providerConfig,
    };
  } catch {
    logger.warn("[dlp-model] failed to build the selected DLP provider config", {
      key: DLP_MODEL_KEY,
      providerId,
    });
    return null;
  }
}

function isAutoDlpSetting(setting: DlpModelSetting): boolean {
  return setting.providerId === "" && setting.model === "";
}

/**
 * Resolve a parsed setting. The automatic sentinel delegates to the local
 * Ollama arm; an explicit setting fails closed to null when unresolvable or
 * when it resolves to a cloud target without `allowCloud` opt-in.
 */
async function resolveFromSetting(
  setting: DlpModelSetting,
): Promise<ResolvedDlpModel | null> {
  if (isAutoDlpSetting(setting)) {
    return resolveAutoDlpModel();
  }

  const resolved = await resolveDlpModelSelection(
    setting.providerId,
    setting.model,
  );
  if (!resolved) {
    logger.warn(
      "[dlp-model] configured DLP model could not be resolved — NER disabled",
      { key: DLP_MODEL_KEY },
    );
    return null;
  }
  if (resolved.cloud && !setting.allowCloud) {
    logger.warn(
      "[dlp-model] configured cloud DLP model is not opted in — NER disabled",
      { key: DLP_MODEL_KEY },
    );
    return null;
  }
  return resolved;
}

/**
 * Read the stored setting and resolve the dedicated DLP model. Never throws:
 * any unexpected resolution error warns with the key name only and returns
 * null so the deterministic tiers proceed.
 */
export async function resolveDlpModelConfig(): Promise<ResolvedDlpModel | null> {
  try {
    const setting = await readStoredDlpModelSetting();
    return await resolveFromSetting(setting);
  } catch {
    logger.warn("[dlp-model] DLP_MODEL resolution failed — NER disabled", {
      key: DLP_MODEL_KEY,
    });
    return null;
  }
}

/**
 * Server-computed selectable DLP model options for the admin UI, in the
 * deterministic provider/model order. A provider whose effective type cannot
 * be resolved (`generic` without an endpoint type) is skipped rather than
 * failing the whole listing.
 */
export async function listDlpModelOptions(): Promise<DlpModelOption[]> {
  const providers = await loadEnabledTextProviders();
  const options: DlpModelOption[] = [];

  for (const provider of providers) {
    let effectiveType: ProviderConfig["type"];
    try {
      effectiveType = effectiveProviderType(
        provider.type,
        provider.endpointType,
      );
    } catch {
      continue;
    }
    const resolvedBaseUrl =
      effectiveType === "ollama"
        ? resolveOllamaUrl(provider.baseUrl)
        : provider.baseUrl;
    for (const model of provider.models) {
      options.push({
        providerId: provider.id,
        providerName: provider.name,
        providerType: effectiveType,
        model: model.name,
        displayName: model.displayName ?? null,
        cloud: classifyDlpModelCloud(
          effectiveType,
          model.name,
          resolvedBaseUrl,
        ),
      });
    }
  }

  return options;
}

/**
 * Admin read state (D-05): the normalized setting, the resolved target with
 * its cloud classification (or null), the runtime egress flag read only
 * through `isImageEgressBlocked()`, and the server-classified options list.
 */
export async function resolveDlpModelState(): Promise<DlpModelState> {
  const setting = await readStoredDlpModelSetting();
  const resolved = await resolveFromSetting(setting);
  const models = await listDlpModelOptions();

  return {
    setting,
    resolved: resolved
      ? {
          providerId: resolved.providerId,
          model: resolved.model,
          cloud: resolved.cloud,
        }
      : null,
    egressBlocked: isImageEgressBlocked(),
    models,
  };
}
