// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeProject,
  normalizeProjects,
  normalizeWorkspace,
  normalizeWorkspaces,
  normalizeWorkspacesDetailed,
} from "@/lib/workspace-normalize";

describe("normalizeWorkspaces", () => {
  it("normalizes a workspace with its project and counters", () => {
    const [workspace] = normalizeWorkspaces([
      {
        id: "w1",
        name: "Ops",
        projectId: "p1",
        project: { name: "Azienda" },
        _count: { chats: 2, documents: 3 },
      },
    ]);
    expect(workspace?.projectName).toBe("Azienda");
    expect(workspace?.chatsCount).toBe(2);
    expect(workspace?.documentsCount).toBe(3);
  });

  it("drops rows without id or name and defaults counters", () => {
    expect(normalizeWorkspaces([{ name: "senza id" }, null, 4])).toEqual([]);
    const [workspace] = normalizeWorkspaces([{ id: "w2", name: "X", projectId: "p1" }]);
    expect(workspace?.chatsCount).toBe(0);
    expect(workspace?.documentsCount).toBe(0);
    expect(workspace?.projectName).toBeNull();
    expect(workspace?.instructions).toBeNull();
  });

  it("rejects a malformed payload", () => {
    expect(normalizeWorkspaces({ items: [] })).toEqual([]);
    expect(normalizeWorkspace("x")).toBeNull();
  });

  it("legge icona e configurazione agente dal server", () => {
    const [workspace] = normalizeWorkspaces([
      {
        id: "w1",
        name: "Ops",
        icon: "📋",
        agentConfig: {
          systemPrompt: "Sei un assistente",
          enabledSkills: '["rag_search","ws_list_files"]',
          constraints: '{"localLLMOnly":true,"citationRequired":true}',
          parsingConfig: '{"ocrRequired":true}',
        },
      },
    ]);

    expect(workspace?.icon).toBe("📋");
    expect(workspace?.agentConfig).toEqual({
      systemPrompt: "Sei un assistente",
      skills: ["rag_search", "ws_list_files"],
      constraints: {
        localLLMOnly: true,
        hybridSearchForced: false,
        citationRequired: true,
        allowGeneralKnowledge: false,
      },
      parsingConfig: { ocrRequired: true },
      providerId: null,
      model: null,
      planMode: false,
      unreadable: false,
    });
  });

  it("legge allowGeneralKnowledge solo quando è il booleano true", () => {
    const read = (constraints: string) => {
      const [workspace] = normalizeWorkspaces([
        { id: "w1", name: "Ops", agentConfig: { systemPrompt: "x", constraints } },
      ]);
      return workspace?.agentConfig?.constraints?.allowGeneralKnowledge;
    };

    expect(read('{"allowGeneralKnowledge":true}')).toBe(true);
    expect(read('{"localLLMOnly":true}')).toBe(false);
    // Non-boolean values must stay grounded (=== true idiom).
    expect(read('{"allowGeneralKnowledge":"yes"}')).toBe(false);
  });

  it("legge provider, modello e modalità piano della configurazione agente", () => {
    const [workspace] = normalizeWorkspaces([
      {
        id: "w1",
        name: "Ops",
        agentConfig: {
          systemPrompt: "x",
          enabledSkills: "[]",
          providerId: "p1",
          model: "qwen2.5:3b",
          planMode: true,
        },
      },
    ]);

    expect(workspace?.agentConfig?.providerId).toBe("p1");
    expect(workspace?.agentConfig?.model).toBe("qwen2.5:3b");
    expect(workspace?.agentConfig?.planMode).toBe(true);
    expect(workspace?.agentConfig?.unreadable).toBe(false);
  });

  it("un JSON rotto non nasconde i valori scalari leggibili", () => {
    const [workspace] = normalizeWorkspaces([
      {
        id: "w1",
        name: "Ops",
        agentConfig: {
          enabledSkills: "{not json",
          providerId: "p1",
          model: "qwen2.5:3b",
          planMode: true,
        },
      },
    ]);

    expect(workspace?.agentConfig?.unreadable).toBe(true);
    expect(workspace?.agentConfig?.providerId).toBe("p1");
    expect(workspace?.agentConfig?.model).toBe("qwen2.5:3b");
    expect(workspace?.agentConfig?.planMode).toBe(true);
  });

  it("una configurazione agente assente resta null", () => {
    const [workspace] = normalizeWorkspaces([{ id: "w1", name: "Ops" }]);
    expect(workspace?.agentConfig).toBeNull();
    expect(workspace?.icon).toBeNull();
  });

  it("una configurazione con JSON rotto è illeggibile, non vuota", () => {
    const [workspace] = normalizeWorkspaces([
      {
        id: "w1",
        name: "Ops",
        agentConfig: {
          systemPrompt: "x",
          enabledSkills: "non-json",
          constraints: '{"localLLMOnly":true}',
          parsingConfig: null,
        },
      },
    ]);

    expect(workspace?.agentConfig?.unreadable).toBe(true);
    expect(workspace?.agentConfig?.skills).toBeNull();
    // Gli altri campi restano leggibili: il danno è localizzato.
    expect(workspace?.agentConfig?.constraints?.localLLMOnly).toBe(true);
  });

  it("una configurazione con la forma sbagliata è illeggibile", () => {
    const [workspace] = normalizeWorkspaces([
      { id: "w1", name: "Ops", agentConfig: { enabledSkills: '{"a":1}' } },
    ]);
    expect(workspace?.agentConfig?.unreadable).toBe(true);
    expect(workspace?.agentConfig?.skills).toBeNull();
  });
});

describe("normalizeProjects", () => {
  it("keeps valid projects and drops nameless rows", () => {
    expect(normalizeProjects([{ id: "p1", name: "A" }, { id: "p2" }, null])).toHaveLength(1);
  });

  it("reads the description", () => {
    expect(normalizeProject({ id: "p1", name: "A", description: "d" })?.description).toBe("d");
    expect(normalizeProject({ id: "p1", name: "A" })?.description).toBeNull();
  });
});

describe("normalizeWorkspacesDetailed", () => {
  it("distingue una lista vuota da una risposta illeggibile", () => {
    expect(normalizeWorkspacesDetailed([])).toEqual({ workspaces: [], skipped: 0 });
    expect(normalizeWorkspacesDetailed({ items: [] })).toBeNull();
    expect(normalizeWorkspacesDetailed(null)).toBeNull();
    expect(normalizeWorkspacesDetailed("x")).toBeNull();
  });

  it("omette e conta le righe malformate", () => {
    const read = normalizeWorkspacesDetailed([
      { id: "w1", name: "Ops", projectId: "p1" },
      { name: "senza id" },
      null,
    ]);
    expect(read).toEqual({
      workspaces: [
        {
          id: "w1",
          name: "Ops",
          projectId: "p1",
          projectName: null,
          instructions: null,
          icon: null,
          embeddingModel: null,
          templateId: null,
          allowMemberUploads: true,
          dlpDocumentScanEnabled: false,
          agentConfig: null,
          chatsCount: 0,
          documentsCount: 0,
          createdAt: "",
        },
      ],
      skipped: 2,
    });
  });
});
