// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { asProviderType } from "./provider-normalize";
import type { ProviderTypeOrUnknown } from "./provider-types";

/**
 * The flat view of `GET /providers/models/available`: one row per model, with
 * the provider it belongs to. The chat picks from this list, never from the
 * admin catalogue, because this one is already filtered to enabled and
 * available models and scoped to the caller.
 */
export interface AvailableModel {
  id: string;
  name: string;
  displayName: string | null;
  providerId: string;
  providerName: string;
  providerType: ProviderTypeOrUnknown;
  isLocal: boolean;
  isDefault: boolean;
  /** Whether the provider row itself is the global default provider. */
  providerIsDefault: boolean;
  isOcr: boolean;
  isEmbedding: boolean;
  capabilities: string[];
}

export interface ModelSelection {
  providerId: string;
  model: string;
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function normalizeAvailableModels(raw: unknown): AvailableModel[] {
  if (!Array.isArray(raw)) return [];
  const models: AvailableModel[] = [];
  for (const providerRow of raw) {
    const provider = asRecord(providerRow);
    if (!provider) continue;
    const providerId = asString(provider["id"]);
    const providerName = asString(provider["name"]);
    if (!providerId) continue;
    const providerModels = provider["models"];
    if (!Array.isArray(providerModels)) continue;
    const providerIsDefault = asBool(provider["isDefault"], false);

    for (const modelRow of providerModels) {
      const model = asRecord(modelRow);
      if (!model) continue;
      const id = asString(model["id"]);
      const name = asString(model["name"]);
      if (!id || !name) continue;
      const capabilities = model["capabilities"];
      models.push({
        id,
        name,
        displayName: asString(model["displayName"]),
        providerId,
        providerName: providerName ?? providerId,
        providerType: asProviderType(provider["type"]),
        isLocal: asBool(model["isLocal"], false),
        isDefault: asBool(model["isDefault"], false),
        providerIsDefault,
        isOcr: asBool(model["isOcr"], false),
        isEmbedding: asBool(model["isEmbedding"], false),
        capabilities: Array.isArray(capabilities)
          ? capabilities.filter((entry): entry is string => typeof entry === "string")
          : [],
      });
    }
  }
  return models;
}

/** OCR and embedding models reject chat requests: they are listed, never chosen. */
export function isSelectableModel(model: AvailableModel): boolean {
  return !model.isOcr && !model.isEmbedding;
}

/**
 * The chat's own choice wins while it still exists; otherwise the global
 * default, otherwise the first usable model. A model that can no longer be
 * resolved falls back rather than being sent and rejected by the server.
 */
export function resolveEffectiveModel(
  models: readonly AvailableModel[],
  preferred: ModelSelection | null,
): AvailableModel | null {
  const usable = models.filter(isSelectableModel);
  if (usable.length === 0) return null;

  if (preferred) {
    const chosen = usable.find(
      (model) => model.providerId === preferred.providerId && model.name === preferred.model,
    );
    if (chosen) return chosen;
  }

  return usable.find((model) => model.isDefault) ?? usable[0] ?? null;
}
