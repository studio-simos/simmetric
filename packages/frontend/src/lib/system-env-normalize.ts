// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Strict normalizer for `GET /system/env` (Phase 282, CFG-02, D-08/D-09).
 *
 * Never trust a raw server payload (`packages/frontend/AGENTS.md`). A missing
 * or malformed `deployment`/`editor` returns `null` so callers fail closed;
 * malformed `entries` rows are dropped while valid ones survive. `masked` is
 * an opaque display mask — no env value is ever expected here.
 */

export type DeploymentModeValue = "host-native" | "docker" | "coolify" | "desktop";

export type EditorUnavailableReasonValue =
  | "no_root_marker"
  | "no_env_file"
  | "env_symlink"
  | "not_writable"
  | "container_deployment"
  | "coolify_deployment"
  | "desktop_packaged";

export type SystemEnvEntryClass = "editable" | "readonly" | "system-config";

export interface SystemEnvEntry {
  key: string;
  class: SystemEnvEntryClass;
  configured: boolean;
  masked?: string;
}

export interface SystemEnvState {
  deployment: {
    mode: DeploymentModeValue;
    supervision: { supervised: boolean | null; restart: "available" | "disabled" };
  };
  editor: {
    writable: boolean;
    reason?: EditorUnavailableReasonValue;
    fileName?: string;
  };
  entries: SystemEnvEntry[];
}

/** Strict 200 echo of `PUT /system/env` (D-06): never trust the payload. */
export interface EnvUpdateResult {
  updated: string[];
  backupCreated: boolean;
  restartRequired: true;
}

const DEPLOYMENT_MODES: readonly DeploymentModeValue[] = [
  "host-native",
  "docker",
  "coolify",
  "desktop",
];

const EDITOR_REASONS: readonly EditorUnavailableReasonValue[] = [
  "no_root_marker",
  "no_env_file",
  "env_symlink",
  "not_writable",
  "container_deployment",
  "coolify_deployment",
  "desktop_packaged",
];

const ENTRY_CLASSES: readonly SystemEnvEntryClass[] = ["editable", "readonly", "system-config"];

function asRecord(raw: unknown): Record<string, unknown> | null {
  return typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function normalizeEntry(raw: unknown): SystemEnvEntry | null {
  const record = asRecord(raw);
  if (!record) return null;
  const key = record["key"];
  const entryClass = record["class"];
  const configured = record["configured"];
  if (typeof key !== "string" || key.length === 0) return null;
  if (!isOneOf(entryClass, ENTRY_CLASSES)) return null;
  if (typeof configured !== "boolean") return null;
  const entry: SystemEnvEntry = { key, class: entryClass, configured };
  const masked = record["masked"];
  if (typeof masked === "string") entry.masked = masked;
  return entry;
}

export function normalizeSystemEnv(raw: unknown): SystemEnvState | null {
  const record = asRecord(raw);
  if (!record) return null;

  const deployment = asRecord(record["deployment"]);
  if (!deployment) return null;
  const mode = deployment["mode"];
  if (!isOneOf(mode, DEPLOYMENT_MODES)) return null;

  const supervision = asRecord(deployment["supervision"]);
  if (!supervision) return null;
  const supervised = supervision["supervised"];
  if (typeof supervised !== "boolean" && supervised !== null) return null;
  const restart = supervision["restart"];
  if (restart !== "available" && restart !== "disabled") return null;

  const editorRaw = asRecord(record["editor"]);
  if (!editorRaw) return null;
  const writable = editorRaw["writable"];
  if (typeof writable !== "boolean") return null;
  const reason = editorRaw["reason"];
  if (reason !== undefined && !isOneOf(reason, EDITOR_REASONS)) return null;
  const fileName = editorRaw["fileName"];
  if (fileName !== undefined && typeof fileName !== "string") return null;

  const editor: SystemEnvState["editor"] = { writable };
  if (reason !== undefined) editor.reason = reason;
  if (fileName !== undefined) editor.fileName = fileName;

  const entriesRaw = record["entries"];
  const entries: SystemEnvEntry[] = [];
  if (Array.isArray(entriesRaw)) {
    for (const item of entriesRaw) {
      const entry = normalizeEntry(item);
      if (entry) entries.push(entry);
    }
  }

  return {
    deployment: {
      mode,
      supervision: { supervised, restart },
    },
    editor,
    entries,
  };
}

/**
 * Normalize the `PUT /system/env` success body strictly: `updated` must be a
 * list of non-empty strings, `backupCreated` a boolean and `restartRequired`
 * literally `true`. Anything else is unreadable (`null`) so the caller shows a
 * fixed error instead of claiming a write that cannot be proven.
 */
export function normalizeEnvUpdateResult(raw: unknown): EnvUpdateResult | null {
  const record = asRecord(raw);
  if (!record) return null;
  const updatedRaw = record["updated"];
  // A 200 proves the write only through a NON-EMPTY key list: `[].every(...)`
  // is `true`, so the length guard must come before the element check.
  if (!Array.isArray(updatedRaw) || updatedRaw.length === 0) return null;
  if (!updatedRaw.every((item) => typeof item === "string" && item.length > 0)) return null;
  const backupCreated = record["backupCreated"];
  if (typeof backupCreated !== "boolean") return null;
  if (record["restartRequired"] !== true) return null;
  return { updated: [...(updatedRaw as string[])], backupCreated, restartRequired: true };
}
