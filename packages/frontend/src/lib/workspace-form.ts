// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type {
  CreateWorkspaceInput,
  UpdateWorkspaceInput,
  WorkspaceAgentConfig,
  WorkspaceConstraints,
  WorkspaceParsingConfig,
  WorkspaceSummary,
} from "./workspace-types";

/** Everything the create and edit dialogs let an operator set. */
export interface WorkspaceFormState {
  projectId: string;
  name: string;
  icon: string;
  instructions: string;
  templateId: string;
  systemPrompt: string;
  skills: string[];
  constraints: WorkspaceConstraints;
  parsingConfig: WorkspaceParsingConfig;
  embeddingModel: string;
  allowMemberUploads: boolean;
  dlpDocumentScanEnabled: boolean;
  /** The workspace agent defaults, saved through the agent-config endpoint. */
  providerId: string;
  model: string;
  planMode: boolean;
  saveAsTemplate: boolean;
  templateSlug: string;
  templateDescription: string;
}

export const EMPTY_WORKSPACE_FORM: WorkspaceFormState = {
  projectId: "",
  name: "",
  icon: "",
  instructions: "",
  templateId: "",
  systemPrompt: "",
  skills: [],
  constraints: {
    localLLMOnly: false,
    hybridSearchForced: false,
    citationRequired: false,
    allowGeneralKnowledge: false,
  },
  parsingConfig: { ocrRequired: false },
  embeddingModel: "",
  allowMemberUploads: true,
  dlpDocumentScanEnabled: false,
  providerId: "",
  model: "",
  planMode: false,
  saveAsTemplate: false,
  templateSlug: "",
  templateDescription: "",
};

/**
 * Seed the edit form from the row. The agent configuration arrives parsed (or
 * `null` when unreadable): `null` keeps the form's own defaults, and the
 * caller disables the agent tabs instead of saving over values it cannot see.
 */
export function formFromWorkspace(workspace: WorkspaceSummary): WorkspaceFormState {
  const config: WorkspaceAgentConfig | null = workspace.agentConfig;
  return {
    ...EMPTY_WORKSPACE_FORM,
    projectId: workspace.projectId,
    name: workspace.name,
    icon: workspace.icon ?? "",
    instructions: workspace.instructions ?? "",
    templateId: workspace.templateId ?? "",
    systemPrompt: config?.systemPrompt ?? "",
    skills: config?.skills ?? [],
    constraints: config?.constraints ?? EMPTY_WORKSPACE_FORM.constraints,
    parsingConfig: config?.parsingConfig ?? EMPTY_WORKSPACE_FORM.parsingConfig,
    embeddingModel: workspace.embeddingModel ?? "",
    allowMemberUploads: workspace.allowMemberUploads,
    dlpDocumentScanEnabled: workspace.dlpDocumentScanEnabled,
    providerId: config?.providerId ?? "",
    model: config?.model ?? "",
    planMode: config?.planMode ?? false,
  };
}

/** The `<option>` value of one provider/model pair; `""` means the server default. */
export function formatModelSelection(providerId: string, model: string): string {
  if (providerId.length === 0 || model.length === 0) return "";
  return `${providerId}::${model}`;
}

/**
 * Splits at the FIRST `::`: provider ids are UUIDs, so everything after the
 * separator is the model name (which may itself contain slashes or colons).
 */
export function parseModelSelection(value: string): { providerId: string; model: string } | null {
  const separator = value.indexOf("::");
  if (separator <= 0) return null;
  const providerId = value.slice(0, separator);
  const model = value.slice(separator + 2);
  if (model.length === 0) return null;
  return { providerId, model };
}

/** `PUT /workspaces/:id/agent-config`, the wire body. */
export interface AgentConfigBody {
  providerId: string | null;
  model: string;
  planMode: boolean;
}

/**
 * `model` is NON-NULLABLE in the schema: the empty string is the "no pin"
 * sentinel, and null must never be sent for it.
 */
export function buildAgentConfigBody(form: WorkspaceFormState): AgentConfigBody {
  return {
    providerId: form.providerId.length > 0 ? form.providerId : null,
    model: form.model,
    planMode: form.planMode,
  };
}

export type WorkspaceFormProblem = "name" | "project" | "templateSlug" | null;

export function workspaceFormProblem(
  form: WorkspaceFormState,
  mode: "create" | "edit",
): WorkspaceFormProblem {
  if (mode === "create") {
    if (form.name.trim().length === 0) return "name";
    if (form.projectId.trim().length === 0) return "project";
    if (form.saveAsTemplate && form.templateSlug.trim().length === 0) return "templateSlug";
  }
  return null;
}

export interface CreateBodyOptions {
  /** `false` when the skill catalog could not be read: the list is not sent. */
  skillsReadable: boolean;
}

/**
 * `POST /workspaces`. Only the values the operator actually set are sent: an
 * absent key lets the server keep its default, while an empty list would
 * overwrite it.
 */
export function buildWorkspaceCreateBody(
  form: WorkspaceFormState,
  options: CreateBodyOptions,
): CreateWorkspaceInput {
  const instructions = form.instructions.trim();
  const icon = form.icon.trim();
  const systemPrompt = form.systemPrompt.trim();
  return {
    projectId: form.projectId,
    name: form.name.trim(),
    ...(instructions.length > 0 ? { instructions } : {}),
    ...(form.templateId.length > 0 ? { templateId: form.templateId } : {}),
    ...(icon.length > 0 ? { icon } : {}),
    ...(form.embeddingModel.length > 0 ? { embeddingModel: form.embeddingModel } : {}),
    ...(systemPrompt.length > 0 ? { systemPrompt } : {}),
    ...(options.skillsReadable ? { skills: form.skills } : {}),
    constraints: form.constraints,
    parsingConfig: form.parsingConfig,
    allowMemberUploads: form.allowMemberUploads,
  };
}

export interface UpdateBodyOptions {
  /** `false` when the stored agent JSON could not be read: never overwrite it. */
  agentReadable: boolean;
  /** `false` for a caller who may not touch the DLP column at all. */
  includeDlp: boolean;
}

/**
 * `PUT /workspaces/:id`. `instructions` is nullable on the server, so an empty
 * field is sent as `null` (the way to clear it); the agent blobs are sent only
 * when they could be read.
 */
export function buildWorkspaceUpdateBody(
  form: WorkspaceFormState,
  options: UpdateBodyOptions,
): Omit<UpdateWorkspaceInput, "id"> {
  const instructions = form.instructions.trim();
  const icon = form.icon.trim();
  return {
    instructions: instructions.length === 0 ? null : instructions,
    icon,
    ...(form.embeddingModel.length > 0 ? { embeddingModel: form.embeddingModel } : {}),
    ...(form.templateId.length > 0 ? { templateId: form.templateId } : {}),
    allowMemberUploads: form.allowMemberUploads,
    ...(options.includeDlp ? { dlpDocumentScanEnabled: form.dlpDocumentScanEnabled } : {}),
    ...(options.agentReadable
      ? {
          systemPrompt: form.systemPrompt.trim(),
          skills: form.skills,
          constraints: form.constraints,
          parsingConfig: form.parsingConfig,
        }
      : {}),
  };
}

export interface WorkspaceTemplateBody {
  slug: string;
  name: string;
  systemPrompt: string;
  description: string | null;
  icon: string | null;
  skills: string[];
  constraints: WorkspaceConstraints;
  parsingConfig: WorkspaceParsingConfig;
  embeddingModel: string | null;
  persistToDisk: boolean;
}

/** The template fields, for the "save as template" step of a create. */
export function buildTemplateBody(form: WorkspaceFormState): WorkspaceTemplateBody | null {
  if (!form.saveAsTemplate) return null;
  const slug = form.templateSlug.trim();
  if (slug.length === 0) return null;
  const description = form.templateDescription.trim();
  return {
    slug,
    name: form.name.trim(),
    description: description.length > 0 ? description : null,
    icon: form.icon.trim().length > 0 ? form.icon.trim() : null,
    systemPrompt: form.systemPrompt.trim(),
    skills: form.skills,
    constraints: form.constraints,
    parsingConfig: form.parsingConfig,
    embeddingModel: form.embeddingModel.length > 0 ? form.embeddingModel : null,
    persistToDisk: true,
  };
}
