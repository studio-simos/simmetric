// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { PluginList, PluginRow } from "./plugin-types";

function asRecord(raw: unknown): Record<string, unknown> | null {
  return raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * One row. `id`, `slug` and `packageName` are what the row is addressed by: a
 * row missing them cannot be toggled or removed, so it is dropped rather than
 * rendered with dead buttons.
 */
function normalizePlugin(raw: unknown): PluginRow | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = asText(record["id"]);
  const slug = asText(record["slug"]);
  const packageName = asText(record["packageName"]);
  if (!id || !slug || !packageName) return null;
  const source = record["source"] === "native" ? "native" : "managed";
  return {
    id,
    slug,
    packageName,
    displayName: typeof record["displayName"] === "string" ? record["displayName"] : null,
    version: typeof record["version"] === "string" ? record["version"] : null,
    apiVersion: typeof record["apiVersion"] === "number" ? record["apiVersion"] : 0,
    enabled: record["enabled"] === true,
    status: asText(record["status"]) ?? "installed",
    lastError: typeof record["lastError"] === "string" ? record["lastError"] : null,
    licenseMode: asText(record["licenseMode"]) ?? "none",
    licenseStatus: typeof record["licenseStatus"] === "string" ? record["licenseStatus"] : null,
    licenseCheckedAt:
      typeof record["licenseCheckedAt"] === "string" ? record["licenseCheckedAt"] : null,
    source,
    createdAt: asText(record["createdAt"]) ?? "",
    updatedAt: asText(record["updatedAt"]) ?? "",
  };
}

/**
 * `GET /plugins` → the list. `null` means the body was not the documented
 * envelope: an empty list and an unreadable answer must not look the same.
 */
export function normalizePluginList(raw: unknown): PluginList | null {
  const record = asRecord(raw);
  if (!record || !Array.isArray(record["plugins"])) return null;
  const plugins: PluginRow[] = [];
  for (const row of record["plugins"]) {
    const plugin = normalizePlugin(row);
    if (plugin) plugins.push(plugin);
  }
  return {
    restartMode: record["restartMode"] === "supervisor" ? "supervisor" : "manual",
    plugins,
  };
}

/** Only a managed row is ours to change: a native one is detected, not owned. */
export function isManageable(plugin: PluginRow): boolean {
  return plugin.source === "managed";
}

/** The uninstall rule: a disabled row only (the server answers 409 otherwise). */
export function canUninstall(plugin: PluginRow): boolean {
  return isManageable(plugin) && !plugin.enabled;
}

/** A platform-licence row is the only one with a licence affordance. */
export function canManageLicense(plugin: PluginRow): boolean {
  return isManageable(plugin) && plugin.licenseMode === "platform";
}
