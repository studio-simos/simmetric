// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { asProviderType } from "./provider-normalize";
import {
  PROVIDER_PRESET_AUTH_METHODS,
  type ProviderPresetAuthMethod,
  type ProviderPresetVerificationView,
  type ProviderPresetView,
} from "./provider-preset-types";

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
 * The only path a catalog value may take into an `href`. Anything that does
 * not parse as an absolute http/https URL is dropped: `javascript:` and
 * `data:` payloads in a seeded row must never become a clickable link.
 */
function asHttpUrl(value: unknown): string | null {
  const text = asString(value);
  if (!text) return null;
  try {
    const parsed = new URL(text);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? text : null;
  } catch {
    return null;
  }
}

/**
 * An unknown method fails toward asking for a key (`bearer`). `none` is a
 * real keyless install and is only ever returned when the wire said so.
 */
function asAuthMethod(value: unknown): ProviderPresetAuthMethod {
  const text = asString(value);
  if (!text) return "bearer";
  return PROVIDER_PRESET_AUTH_METHODS.find((method) => method === text) ?? "bearer";
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A real calendar date, checked by round-trip rather than `Date.parse`, which
 * ROUNDS an out-of-range day (`2026-02-30` → March 2) instead of failing
 * (todo 2026-11-29 — 257 WR-03).
 */
function isRealIsoDate(date: string): boolean {
  if (!ISO_DATE_RE.test(date)) return false;
  const [year, month, day] = date.split("-").map(Number);
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month! - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * Phase 257 (D-02/D-04) — the verification row is rendered for every preset,
 * so a malformed value must degrade to `null` ("no verification recorded"),
 * never to an invented date. `source` is the only field that becomes an
 * `href`, so it takes the same http/https reduction as `docsUrl`
 * (T-257-01); an unknown `method` degrades to `doc` — a live probe is never
 * claimed when the wire did not say so.
 */
function asVerification(value: unknown): ProviderPresetVerificationView | null {
  const record = asRecord(value);
  if (!record) return null;
  const date = asString(record["date"]);
  if (!date || !isRealIsoDate(date)) return null;
  return {
    date,
    source: asHttpUrl(record["source"]),
    method: record["method"] === "probe" ? "probe" : "doc",
    stale: record["stale"] === true,
  };
}

export function normalizeProviderPreset(raw: unknown): ProviderPresetView | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asString(record["id"]);
  const name = asString(record["name"]);
  if (!id || !name) return null;

  const authMethod = asAuthMethod(record["authMethod"]);
  return {
    id,
    slug: asString(record["slug"]) ?? id,
    name,
    type: asProviderType(record["type"]),
    baseUrl: asString(record["baseUrl"]),
    defaultModel: asString(record["defaultModel"]),
    authMethod,
    docsUrl: asHttpUrl(record["docsUrl"]),
    // Either signal is enough: an OAuth row that forgot the boolean still
    // must not render an Install button.
    requiresOAuth: record["requiresOAuth"] === true || authMethod === "oauth",
    category: asString(record["category"]),
    description: asString(record["description"]),
    isInstalled: asBool(record["isInstalled"], false),
    // Fail-closed: a payload without `supported` must never look installable.
    supported: asBool(record["supported"], false),
    verification: asVerification(record["verification"]),
  };
}

export function normalizeProviderPresets(raw: unknown): ProviderPresetView[] {
  if (!Array.isArray(raw)) return [];
  const presets: ProviderPresetView[] = [];
  for (const row of raw) {
    const preset = normalizeProviderPreset(row);
    if (preset) presets.push(preset);
  }
  return presets;
}
