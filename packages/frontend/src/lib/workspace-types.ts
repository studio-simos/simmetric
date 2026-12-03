// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Wire model of projects and workspaces (`/projects`, `/workspaces`).
 * A workspace belongs to exactly one project and holds chats and documents.
 */

export interface Project {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
}

export interface WorkspaceConstraints {
  localLLMOnly: boolean;
  hybridSearchForced: boolean;
  citationRequired: boolean;
  /** quick 261116-q9e: declared general-knowledge fallback (default off). */
  allowGeneralKnowledge: boolean;
}

export interface WorkspaceParsingConfig {
  ocrRequired: boolean;
}

/**
 * The agent configuration attached to a workspace (`agentConfig` in the list
 * reply). The server stores skills, constraints and parsing config as JSON
 * **strings**; `unreadable` says one of them could not be parsed — the caller
 * must not present that as "no skills", because saving over it would erase
 * them.
 */
export interface WorkspaceAgentConfig {
  systemPrompt: string | null;
  skills: string[] | null;
  constraints: WorkspaceConstraints | null;
  parsingConfig: WorkspaceParsingConfig | null;
  /** The workspace's pinned provider; `null` = no pin. */
  providerId: string | null;
  /**
   * The workspace's pinned model name. `""` is the "no pin" sentinel — the
   * column is non-nullable, so null is never a stored value and must never be
   * written back.
   */
  model: string | null;
  /** Whether the agent drafts a plan before answering. */
  planMode: boolean;
  unreadable: boolean;
}

/** The configuration fields the create/edit calls share. */
export interface WorkspaceConfigInput {
  templateId?: string;
  embeddingModel?: string;
  systemPrompt?: string;
  icon?: string;
  skills?: string[];
  constraints?: WorkspaceConstraints;
  parsingConfig?: WorkspaceParsingConfig;
  allowMemberUploads?: boolean;
  /** Update-only on the server; the create call never sends it. */
  dlpDocumentScanEnabled?: boolean;
}

export interface CreateWorkspaceInput extends WorkspaceConfigInput {
  projectId: string;
  name: string;
  instructions?: string;
}

export interface UpdateWorkspaceInput extends WorkspaceConfigInput {
  id: string;
  name?: string;
  instructions?: string | null;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  projectId: string;
  /** `project.name` when the server includes the relation. */
  projectName: string | null;
  instructions: string | null;
  icon: string | null;
  /** Per-workspace embedding model; `null` = the server's default. */
  embeddingModel: string | null;
  /** The template the workspace was created from (edit re-applies one). */
  templateId: string | null;
  /** Whether members may upload documents into this workspace. */
  allowMemberUploads: boolean;
  /** Per-workspace document scan; only ever true after the DLP eval passed. */
  dlpDocumentScanEnabled: boolean;
  agentConfig: WorkspaceAgentConfig | null;
  chatsCount: number;
  documentsCount: number;
  createdAt: string;
}
