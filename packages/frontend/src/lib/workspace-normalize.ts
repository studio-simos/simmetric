// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type {
  Project,
  WorkspaceAgentConfig,
  WorkspaceConstraints,
  WorkspaceParsingConfig,
  WorkspaceSummary,
} from "./workspace-types";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function readRequired(value: unknown): string | null {
  const text = readString(value);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function readCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function normalizeProject(raw: unknown): Project | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = readRequired(record["id"]);
  const name = readRequired(record["name"]);
  if (id === null || name === null) return null;
  return {
    id,
    name,
    description: readRequired(record["description"]),
    createdAt: readString(record["createdAt"]) ?? "",
  };
}

export function normalizeProjects(raw: unknown): Project[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const project = normalizeProject(item);
    return project ? [project] : [];
  });
}

export function normalizeWorkspace(raw: unknown): WorkspaceSummary | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = readRequired(record["id"]);
  const name = readRequired(record["name"]);
  if (id === null || name === null) return null;

  const project = asRecord(record["project"]);
  const counts = asRecord(record["_count"]);
  return {
    id,
    name,
    projectId: readString(record["projectId"]) ?? "",
    projectName: readRequired(project?.["name"]),
    instructions: readString(record["instructions"]),
    icon: readRequired(record["icon"]),
    embeddingModel: readRequired(record["embeddingModel"]),
    templateId: readRequired(record["templateId"]),
    // The column defaults to true: only an explicit `false` turns it off, so
    // a missing field (an older reply) must not silently forbid uploads.
    allowMemberUploads: record["allowMemberUploads"] !== false,
    dlpDocumentScanEnabled: record["dlpDocumentScanEnabled"] === true,
    agentConfig: normalizeAgentConfig(record["agentConfig"]),
    chatsCount: readCount(counts?.["chats"]),
    documentsCount: readCount(counts?.["documents"]),
    createdAt: readString(record["createdAt"]) ?? "",
  };
}

/** `null` when the workspace has no config row; `unreadable` when the JSON strings inside it do not parse. */
function normalizeAgentConfig(raw: unknown): WorkspaceAgentConfig | null {
  if (raw === undefined || raw === null) return null;
  const record = asRecord(raw);
  if (!record) {
    return {
      systemPrompt: null,
      skills: null,
      constraints: null,
      parsingConfig: null,
      providerId: null,
      model: null,
      planMode: false,
      unreadable: true,
    };
  }

  let unreadable = false;
  const skills = parseJson<string[]>(record["enabledSkills"], (value) => {
    if (!Array.isArray(value)) return null;
    const names = value.filter((item): item is string => typeof item === "string" && item !== "");
    return names.length === value.length ? names : null;
  });
  const constraints = parseJson<WorkspaceConstraints>(record["constraints"], (value) => {
    const object = asRecord(value);
    if (!object) return null;
    return {
      localLLMOnly: object["localLLMOnly"] === true,
      hybridSearchForced: object["hybridSearchForced"] === true,
      citationRequired: object["citationRequired"] === true,
      allowGeneralKnowledge: object["allowGeneralKnowledge"] === true,
    };
  });
  const parsingConfig = parseJson<WorkspaceParsingConfig>(record["parsingConfig"], (value) => {
    const object = asRecord(value);
    if (!object) return null;
    return { ocrRequired: object["ocrRequired"] === true };
  });

  if (skills === undefined || constraints === undefined || parsingConfig === undefined) {
    unreadable = true;
  }

  return {
    systemPrompt: readString(record["systemPrompt"]),
    skills: skills ?? null,
    constraints: constraints ?? null,
    parsingConfig: parsingConfig ?? null,
    // Scalar columns, read independently of the JSON-string parse above: a
    // broken `enabledSkills` must not hide a readable pin.
    providerId: readRequired(record["providerId"]),
    model: readRequired(record["model"]),
    planMode: record["planMode"] === true,
    unreadable,
  };
}

/**
 * Parses one JSON-string column. `undefined` means "present but unreadable"
 * (the caller turns it into `unreadable`), `null` means "absent".
 */
function parseJson<T>(raw: unknown, read: (value: unknown) => T | null): T | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") return undefined;
  try {
    const parsed = read(JSON.parse(raw));
    return parsed === null ? undefined : parsed;
  } catch {
    return undefined;
  }
}

export function normalizeWorkspaces(raw: unknown): WorkspaceSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const workspace = normalizeWorkspace(item);
    return workspace ? [workspace] : [];
  });
}

export interface WorkspaceListRead {
  workspaces: WorkspaceSummary[];
  /** Rows the reply named but that could not be read. */
  skipped: number;
}

/**
 * The admin list read. `null` means the reply was not a list at all — "no
 * workspaces" and "I could not read the reply" must not collapse into one.
 */
export function normalizeWorkspacesDetailed(raw: unknown): WorkspaceListRead | null {
  if (!Array.isArray(raw)) return null;
  const workspaces: WorkspaceSummary[] = [];
  let skipped = 0;
  for (const item of raw) {
    const workspace = normalizeWorkspace(item);
    if (workspace) workspaces.push(workspace);
    else skipped += 1;
  }
  return { workspaces, skipped };
}
