// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  ENDPOINT_TYPES,
  IMAGE_ENGINES,
  PROVIDER_TYPES,
  type EndpointType,
  type ImageEngine,
  type ProbeProviderResult,
  type ProviderKind,
  type ProviderModelSummary,
  type ProviderTypeOrUnknown,
  type ProviderView,
  type RefreshOutcome,
} from "./provider-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/**
 * Finite number from either a JSON number or a numeric string. Prisma
 * `Decimal` values serialize to strings on the wire, so a cost that arrived as
 * `"0.0000015"` must not normalize to null (the dialog would open empty on a
 * configured model).
 */
function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function asProviderType(value: unknown): ProviderTypeOrUnknown {
  const text = asString(value);
  if (!text) return "UNKNOWN";
  return PROVIDER_TYPES.find((type) => type === text) ?? "UNKNOWN";
}

/** The `endpointType` vocabulary is closed: anything else normalizes to null. */
function asEndpointType(value: unknown): EndpointType | null {
  const text = asString(value);
  if (!text) return null;
  return ENDPOINT_TYPES.find((type) => type === text) ?? null;
}

/**
 * Phase 264 (D-20): the provider domain is closed at two values. A row that
 * predates the column (or a bad value) is a TEXT provider: the engine must
 * never be inferred from an unrecognized payload.
 */
function asKind(value: unknown): ProviderKind {
  return value === "image" ? "image" : "text";
}

/** Phase 263 (D-04): `IMAGE_ENGINES` is closed; anything else normalizes to null. */
function asImageEngine(value: unknown): ImageEngine | null {
  const text = asString(value);
  if (!text) return null;
  return IMAGE_ENGINES.find((engine) => engine === text) ?? null;
}

export function normalizeModel(raw: unknown): ProviderModelSummary | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const name = asString(record["name"]);
  if (!id || !name) return null;
  return {
    id,
    name,
    displayName: asString(record["displayName"]),
    isEnabled: asBool(record["isEnabled"], true),
    isAvailable: asBool(record["isAvailable"], true),
    isOcr: asBool(record["isOcr"], false),
    isEmbedding: asBool(record["isEmbedding"], false),
    isDefault: asBool(record["isDefault"], false),
    temperature: asFiniteNumber(record["temperature"]),
    maxTokens: asFiniteNumber(record["maxTokens"]),
    isLocal: asBool(record["isLocal"], false),
    inputCostPerToken: asFiniteNumber(record["inputCostPerToken"]),
    outputCostPerToken: asFiniteNumber(record["outputCostPerToken"]),
    currency: asString(record["currency"]),
    lastCostUpdated: asString(record["lastCostUpdated"]),
  };
}

function normalizeModels(raw: unknown): ProviderModelSummary[] {
  if (!Array.isArray(raw)) return [];
  const models: ProviderModelSummary[] = [];
  for (const row of raw) {
    const model = normalizeModel(row);
    if (model) models.push(model);
  }
  return models;
}

export function normalizeProvider(raw: unknown): ProviderView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const name = asString(record["name"]);
  if (!id || !name) return null;
  return {
    id,
    name,
    type: asProviderType(record["type"]),
    endpointType: asEndpointType(record["endpointType"]),
    kind: asKind(record["kind"]),
    imageEngine: asImageEngine(record["imageEngine"]),
    baseUrl: asString(record["baseUrl"]) ?? "",
    apiKey: asString(record["apiKey"]),
    isEnabled: asBool(record["isEnabled"], true),
    isDefault: asBool(record["isDefault"], false),
    lastError: asString(record["lastError"]),
    lastSyncAt: asString(record["lastSyncAt"]),
    models: normalizeModels(record["models"]),
  };
}

export function normalizeProviders(raw: unknown): ProviderView[] {
  if (!Array.isArray(raw)) return [];
  const providers: ProviderView[] = [];
  for (const row of raw) {
    const provider = normalizeProvider(row);
    if (provider) providers.push(provider);
  }
  return providers;
}

export function normalizeRefreshResult(raw: unknown): RefreshOutcome | null {
  const record = asRecord(raw);
  if (!record) return null;
  const refreshed = record["refreshed"];
  return {
    refreshed: typeof refreshed === "number" && refreshed > 0 ? Math.floor(refreshed) : 0,
    models: normalizeModels(record["models"]),
  };
}

/**
 * Fail-closed on purpose (D-06): a probe payload without a boolean `ok` is a
 * contract violation, not a green outcome. Extra fields are dropped so the key
 * can never reach component state.
 */
export function normalizeProbeResult(raw: unknown): ProbeProviderResult | null {
  const record = asRecord(raw);
  if (!record || typeof record["ok"] !== "boolean") return null;
  const result: ProbeProviderResult = { ok: record["ok"] };
  if (Array.isArray(record["models"])) {
    result.models = record["models"].filter((row): row is string => typeof row === "string");
  }
  if (typeof record["error"] === "string") result.error = record["error"];
  return result;
}
