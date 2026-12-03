// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  EMPTY_WORKSPACE_FORM,
  buildAgentConfigBody,
  buildTemplateBody,
  buildWorkspaceCreateBody,
  buildWorkspaceUpdateBody,
  formatModelSelection,
  formFromWorkspace,
  parseModelSelection,
  workspaceFormProblem,
} from "@/lib/workspace-form";
import type { WorkspaceSummary } from "@/lib/workspace-types";

const WORKSPACE: WorkspaceSummary = {
  id: "w1",
  name: "Ops",
  projectId: "p1",
  projectName: "Progetto",
  instructions: "Istruzioni",
  icon: "📋",
  embeddingModel: "Xenova/all-MiniLM-L6-v2",
  templateId: "t1",
  allowMemberUploads: false,
  dlpDocumentScanEnabled: true,
  agentConfig: {
    systemPrompt: "Prompt",
    skills: ["rag_search"],
    constraints: {
      localLLMOnly: true,
      hybridSearchForced: false,
      citationRequired: true,
      allowGeneralKnowledge: true,
    },
    parsingConfig: { ocrRequired: true },
    providerId: "p1",
    model: "qwen2.5:3b",
    planMode: true,
    unreadable: false,
  },
  chatsCount: 0,
  documentsCount: 0,
  createdAt: "",
};

describe("formFromWorkspace", () => {
  it("reads the stored values", () => {
    const form = formFromWorkspace(WORKSPACE);
    expect(form.templateId).toBe("t1");
    expect(form.allowMemberUploads).toBe(false);
    expect(form.dlpDocumentScanEnabled).toBe(true);
    expect(form.constraints.localLLMOnly).toBe(true);
    expect(form.constraints.allowGeneralKnowledge).toBe(true);
  });

  it("defaults allowGeneralKnowledge to false", () => {
    expect(EMPTY_WORKSPACE_FORM.constraints.allowGeneralKnowledge).toBe(false);
  });

  it("reads the stored agent defaults", () => {
    const form = formFromWorkspace(WORKSPACE);
    expect(form.providerId).toBe("p1");
    expect(form.model).toBe("qwen2.5:3b");
    expect(form.planMode).toBe(true);
  });

  it("falls back to the defaults when the agent config is absent", () => {
    const form = formFromWorkspace({ ...WORKSPACE, agentConfig: null });
    expect(form.skills).toEqual([]);
    expect(form.constraints).toEqual(EMPTY_WORKSPACE_FORM.constraints);
    expect(form.systemPrompt).toBe("");
    expect(form.providerId).toBe("");
    expect(form.model).toBe("");
    expect(form.planMode).toBe(false);
  });
});

describe("workspaceFormProblem", () => {
  it("asks for a name and a project when creating", () => {
    expect(workspaceFormProblem(EMPTY_WORKSPACE_FORM, "create")).toBe("name");
    expect(workspaceFormProblem({ ...EMPTY_WORKSPACE_FORM, name: "Ops" }, "create")).toBe(
      "project",
    );
    expect(
      workspaceFormProblem({ ...EMPTY_WORKSPACE_FORM, name: "Ops", projectId: "p1" }, "create"),
    ).toBeNull();
  });

  it("asks for a slug only when saving a template", () => {
    const form = {
      ...EMPTY_WORKSPACE_FORM,
      name: "Ops",
      projectId: "p1",
      saveAsTemplate: true,
    };
    expect(workspaceFormProblem(form, "create")).toBe("templateSlug");
    expect(workspaceFormProblem({ ...form, templateSlug: "ops" }, "create")).toBeNull();
  });

  it("never blocks an edit", () => {
    expect(workspaceFormProblem(EMPTY_WORKSPACE_FORM, "edit")).toBeNull();
  });
});

describe("buildWorkspaceCreateBody", () => {
  it("sends the required fields and omits the empty ones", () => {
    const body = buildWorkspaceCreateBody(
      { ...EMPTY_WORKSPACE_FORM, name: " Ops ", projectId: "p1" },
      { skillsReadable: true },
    );
    expect(body).toMatchObject({
      projectId: "p1",
      name: "Ops",
      skills: [],
      allowMemberUploads: true,
      constraints: { allowGeneralKnowledge: false },
    });
    expect("instructions" in body).toBe(false);
    expect("templateId" in body).toBe(false);
    expect("systemPrompt" in body).toBe(false);
  });

  it("does not send an empty skill list when the catalog is unreadable", () => {
    const body = buildWorkspaceCreateBody(
      { ...EMPTY_WORKSPACE_FORM, name: "Ops", projectId: "p1" },
      { skillsReadable: false },
    );
    expect("skills" in body).toBe(false);
  });
});

describe("buildWorkspaceUpdateBody", () => {
  it("clears instructions with null and keeps the icon", () => {
    const body = buildWorkspaceUpdateBody(
      { ...EMPTY_WORKSPACE_FORM, instructions: "   ", icon: "📋" },
      { agentReadable: true, includeDlp: true },
    );
    expect(body.instructions).toBeNull();
    expect(body.icon).toBe("📋");
    expect(body.dlpDocumentScanEnabled).toBe(false);
  });

  it("forwards allowGeneralKnowledge when the agent blobs were readable", () => {
    const body = buildWorkspaceUpdateBody(formFromWorkspace(WORKSPACE), {
      agentReadable: true,
      includeDlp: false,
    });
    expect(body.constraints).toMatchObject({ allowGeneralKnowledge: true });
  });

  it("never sends the agent blobs it could not read", () => {
    const body = buildWorkspaceUpdateBody(formFromWorkspace(WORKSPACE), {
      agentReadable: false,
      includeDlp: false,
    });
    expect(body).not.toHaveProperty("skills");
    expect(body).not.toHaveProperty("constraints");
    expect(body).not.toHaveProperty("parsingConfig");
    expect(body).not.toHaveProperty("systemPrompt");
    expect(body).not.toHaveProperty("dlpDocumentScanEnabled");
  });
});

describe("buildAgentConfigBody", () => {
  it("manda null per un provider assente e la stringa vuota per il modello", () => {
    expect(buildAgentConfigBody(EMPTY_WORKSPACE_FORM)).toEqual({
      providerId: null,
      model: "",
      planMode: false,
    });
  });

  it("conserva una selezione impostata", () => {
    const body = buildAgentConfigBody({
      ...EMPTY_WORKSPACE_FORM,
      providerId: "p1",
      model: "qwen2.5:3b",
      planMode: true,
    });
    expect(body).toEqual({ providerId: "p1", model: "qwen2.5:3b", planMode: true });
    // The model column is non-nullable: "" is the sentinel, never null.
    expect(
      buildAgentConfigBody({ ...EMPTY_WORKSPACE_FORM, providerId: "p1", model: "" }).model,
    ).toBe("");
  });
});

describe("formatModelSelection / parseModelSelection", () => {
  it("non produce una selezione se una delle due parti manca", () => {
    expect(formatModelSelection("", "qwen2.5:3b")).toBe("");
    expect(formatModelSelection("p1", "")).toBe("");
  });

  it("fa il round-trip e divide al primo ::", () => {
    const value = formatModelSelection("p1", "org/model:7b");
    expect(value).toBe("p1::org/model:7b");
    expect(parseModelSelection(value)).toEqual({ providerId: "p1", model: "org/model:7b" });
    expect(parseModelSelection("p1::a::b")).toEqual({ providerId: "p1", model: "a::b" });
  });

  it("un valore vuoto o senza separatore diventa null", () => {
    expect(parseModelSelection("")).toBeNull();
    expect(parseModelSelection("senza-separatore")).toBeNull();
    expect(parseModelSelection("::modello")).toBeNull();
    expect(parseModelSelection("p1::")).toBeNull();
  });
});

describe("buildTemplateBody", () => {
  it("is null unless the operator asked for a template with a slug", () => {
    expect(buildTemplateBody(EMPTY_WORKSPACE_FORM)).toBeNull();
    expect(
      buildTemplateBody({ ...EMPTY_WORKSPACE_FORM, name: "Ops", saveAsTemplate: true }),
    ).toBeNull();
  });

  it("sends the configuration being built", () => {
    const body = buildTemplateBody(formFromWorkspace(WORKSPACE));
    expect(body).toBeNull();

    const saved = buildTemplateBody({
      ...formFromWorkspace(WORKSPACE),
      saveAsTemplate: true,
      templateSlug: "ops",
      templateDescription: "Descrizione",
    });
    expect(saved).toMatchObject({
      slug: "ops",
      name: "Ops",
      description: "Descrizione",
      skills: ["rag_search"],
      embeddingModel: "Xenova/all-MiniLM-L6-v2",
      constraints: { allowGeneralKnowledge: true },
    });
  });
});
