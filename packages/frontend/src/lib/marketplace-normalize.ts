// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import {
  MCP_AVAILABILITY_STATUSES,
  MCP_CATEGORY_IDS,
  normalizeMcpCategory,
} from "@simmetric-chat/shared/constants/mcpCategories";
import type { McpCategoryId } from "@simmetric-chat/shared/constants/mcpCategories";

import type { AvailabilityStatus, MarketplaceEntry } from "./marketplace-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asOptionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** Trimmed non-empty string, or null — for data fields shown as-is. */
function asTrimmedText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Phase 293 (MCP-03, D-14/D-16) — fail-closed availability. An absent field is
 * the server column default ("available"); a value in the closed enum passes
 * through; anything else (unknown string, null, number, object) becomes
 * "unavailable" so an unreadable status is never offered as installable.
 */
function asAvailabilityStatus(value: unknown): AvailabilityStatus {
  if (value === undefined) return "available";
  return typeof value === "string" &&
    (MCP_AVAILABILITY_STATUSES as readonly string[]).includes(value)
    ? (value as AvailabilityStatus)
    : "unavailable";
}

/**
 * One catalog row. `id`, `name` and `url` are the fields the card links and
 * the install call need: a row missing them cannot be rendered or used, so it
 * is dropped instead of shown with blank actions.
 */
function normalizeEntry(raw: unknown): MarketplaceEntry | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asText(record["id"]);
  const name = asText(record["name"]);
  const url = asText(record["url"]);
  if (!id || !name || !url) return null;
  const categoryRaw = asTrimmedText(record["category"]);
  return {
    id,
    name,
    url,
    transportType: asText(record["transportType"]) ?? "sse",
    description: asOptionalText(record["description"]),
    categoryId: normalizeMcpCategory(categoryRaw),
    categoryRaw,
    version: asOptionalText(record["version"]),
    author: asOptionalText(record["author"]),
    authType: asText(record["authType"]) ?? "none",
    oauthProvider: asOptionalText(record["oauthProvider"]),
    // quick 261117-stu: non-secret injection shape; same defaults as the server.
    authHeaderName: asText(record["authHeaderName"]) ?? "Authorization",
    authValuePrefix:
      typeof record["authValuePrefix"] === "string" ? record["authValuePrefix"] : "Bearer ",
    verificationTier: asText(record["verificationTier"]) ?? "unverified",
    // Never invent "healthy" here. A missing/unmeasured status is "unknown":
    // the server only claims a health after a probe ran (lastHealthCheck),
    // and the scheduled job cannot measure entries nobody installed (debug
    // marketplace-dead-mcp-entries).
    healthStatus: asText(record["healthStatus"]) ?? "unknown",
    lastHealthError: asOptionalText(record["lastHealthError"]),
    availabilityStatus: asAvailabilityStatus(record["availabilityStatus"]),
    availabilityNote: asTrimmedText(record["availabilityNote"]),
    isInstalled: record["isInstalled"] === true,
  };
}

/**
 * `GET /mcp-marketplace` → the catalog. `null` means the body was not a list:
 * an empty catalog and an unreadable answer are different states.
 */
export function normalizeMarketplaceCatalog(raw: unknown): MarketplaceEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const entries: MarketplaceEntry[] = [];
  for (const row of raw) {
    const entry = normalizeEntry(row);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * Phase 293 (MCP-04, D-15/D-16) — the canonical categories the catalog
 * actually offers, in canonical vocabulary order (`other` last). Never
 * alphabetical: the section order follows `MCP_CATEGORY_IDS`.
 */
export function catalogCategories(entries: readonly MarketplaceEntry[]): McpCategoryId[] {
  const present = new Set<McpCategoryId>();
  for (const entry of entries) present.add(entry.categoryId);
  return MCP_CATEGORY_IDS.filter((id) => present.has(id));
}

/**
 * Phase 293 (D-16) — badge variant for an availability state. Reserved for
 * non-available badges in the UI (`available` is the quiet default).
 */
export function availabilityVariant(
  status: AvailabilityStatus,
): "secondary" | "outline" | "destructive" {
  if (status === "available") return "secondary";
  if (status === "unavailable") return "destructive";
  return "outline";
}

/** Search over the name and the description, case-insensitive. */
export function filterCatalog(
  entries: readonly MarketplaceEntry[],
  query: string,
  category: McpCategoryId | null,
): MarketplaceEntry[] {
  const needle = query.trim().toLowerCase();
  return entries.filter((entry) => {
    if (category !== null && entry.categoryId !== category) return false;
    if (needle.length === 0) return true;
    return (
      entry.name.toLowerCase().includes(needle) ||
      (entry.description ?? "").toLowerCase().includes(needle) ||
      (entry.author ?? "").toLowerCase().includes(needle)
    );
  });
}

/**
 * The `POST /:entryId/install` body — the server requires the workspace, and a
 * static entry additionally requires its write-only credential.
 */
export function buildInstallBody(
  workspaceId: string,
  name?: string,
  credential?: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = { workspaceId };
  const trimmed = name?.trim() ?? "";
  if (trimmed.length > 0) body["name"] = trimmed;
  // quick 261117-stu: omitted when blank — a non-static entry rejects a
  // credential, and a static one cannot be installed without it.
  const secret = credential?.trim() ?? "";
  if (secret.length > 0) body["credential"] = secret;
  return body;
}

/** The `POST /:entryId/uninstall` body. */
export function buildUninstallBody(workspaceId: string): Record<string, unknown> {
  return { workspaceId };
}

/** Empty strings are omitted: the server treats a missing field as "default". */
export function buildCreateEntryBody(input: {
  name: string;
  url: string;
  transportType: string;
  description: string;
  category: string;
  version: string;
  author: string;
  verificationTier: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: input.name.trim(),
    url: input.url.trim(),
    transportType: input.transportType,
    verificationTier: input.verificationTier,
  };
  for (const key of ["description", "category", "version", "author"] as const) {
    const value = input[key].trim();
    if (value.length > 0) body[key] = value;
  }
  return body;
}
