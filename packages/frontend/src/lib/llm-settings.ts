// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { AvailableModel } from "./available-models";

/**
 * What `EMBEDDING_PROVIDER` may hold. It is a provider TYPE, not an id: the
 * server resolves the first enabled provider of that type. Storing an id would
 * be a value nothing reads the way it was written.
 */
export const EMBEDDING_PROVIDER_TYPES = ["local", "openai", "ollama", "hf-local"] as const;
type EmbeddingProviderType = (typeof EMBEDDING_PROVIDER_TYPES)[number];

export interface OfferedEmbeddingType {
  type: string;
  modelCount: number;
  providerName: string;
}

/**
 * One entry per provider type that actually offers an embedding model, plus
 * `local` — the on-installation embedder, which needs no provider and is the
 * server's own default.
 */
export function embeddingTypesOffered(models: AvailableModel[]): OfferedEmbeddingType[] {
  const byType = new Map<string, OfferedEmbeddingType>();
  for (const model of models) {
    // A provider type outside the contract cannot be written into
    // `EMBEDDING_PROVIDER`: the server documents four, and a fifth would be a
    // value nobody agreed on.
    if (!model.isEmbedding) continue;
    if (!(EMBEDDING_PROVIDER_TYPES as readonly string[]).includes(model.providerType)) continue;
    const existing = byType.get(model.providerType);
    if (existing) {
      existing.modelCount += 1;
      continue;
    }
    byType.set(model.providerType, {
      type: model.providerType,
      modelCount: 1,
      providerName: model.providerName,
    });
  }
  const offered = [...byType.values()].sort((a, b) => a.providerName.localeCompare(b.providerName));
  return [{ type: "local", modelCount: 0, providerName: "local" }, ...offered];
}

/**
 * The models of a type that EVERY provider serving that type exposes.
 *
 * The server takes the first enabled provider of the type, and which one that
 * is cannot be known from here. Offering a model that only the second provider
 * has would produce a name the resolved provider does not expose — an
 * embedding that fails with no visible cause.
 */
export function embeddingModelsFor(models: AvailableModel[], type: string): AvailableModel[] {
  if (type === "local") return [];
  const ofType = models.filter((model) => model.isEmbedding && model.providerType === type);
  if (ofType.length === 0) return [];
  const providers = new Set(ofType.map((model) => model.providerId));
  const byName = new Map<string, { model: AvailableModel; providers: Set<string> }>();
  for (const model of ofType) {
    const existing = byName.get(model.name);
    if (existing) {
      existing.providers.add(model.providerId);
      continue;
    }
    byName.set(model.name, { model, providers: new Set([model.providerId]) });
  }
  return [...byName.values()]
    .filter((entry) => entry.providers.size === providers.size)
    .map((entry) => entry.model);
}

/** How many providers serve a type — the panel says so when it is more than one. */
export function embeddingProviderCount(models: AvailableModel[], type: string): number {
  return new Set(
    models
      .filter((model) => model.isEmbedding && model.providerType === type)
      .map((model) => model.providerId),
  ).size;
}

/**
 * The stored value may be a type, an empty string (the server's default), or an
 * id written by an older build. A value we cannot place is reported as unknown
 * rather than silently rewritten — the server will treat it as unrecognised,
 * and the administrator should know before saving something else.
 */
export function resolveEmbeddingType(
  stored: string,
  models: AvailableModel[],
): { type: string; known: boolean } {
  const value = stored.trim();
  if (value === "") return { type: "local", known: true };
  if ((EMBEDDING_PROVIDER_TYPES as readonly string[]).includes(value)) {
    return { type: value, known: true };
  }
  const asProvider = models.find((model) => model.providerId === value);
  if (asProvider) return { type: asProvider.providerType, known: true };
  return { type: value, known: false };
}

/** `LLM_TEMPERATURE` is bounded 0..2 by the server's own schema. */
export function parseTemperature(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) return null;
  return parsed;
}

export function parseMaxTokens(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) return null;
  return parsed;
}
