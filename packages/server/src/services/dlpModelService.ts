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
 * by the resolver, the egress gate and the privacy ledger.
 *
 * Fail-safe posture: missing, malformed, invalid or unreadable settings map to
 * the automatic sentinel and warn with the key name only (never the stored
 * value). Provider/model rows are loaded inside `bypassTenantScope` with a
 * deterministic ordering so the admin route (tenant ALS) and the scan worker
 * (no ALS) observe the same provider universe.
 */

import {
  dlpModelSettingSchema,
  isLocalDestination,
  type DlpModelSetting,
  type ProviderConfig,
} from "@simmetric-chat/shared";
import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { bypassTenantScope } from "../utils/tenantContext";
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
    model.endsWith(":cloud") ||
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

/** Provider row shape consumed by the DLP resolvers (enabled text providers). */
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
