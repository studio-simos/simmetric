// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeAgentSkills } from "@/lib/skill-normalize";

describe("normalizeAgentSkills", () => {
  it("legge nome, etichetta, descrizione e tipo", () => {
    expect(
      normalizeAgentSkills([
        {
          name: "rag_search",
          displayName: "Ricerca RAG",
          description: "Cerca nei documenti",
          type: "builtin",
        },
      ]),
    ).toEqual([
      {
        name: "rag_search",
        displayName: "Ricerca RAG",
        description: "Cerca nei documenti",
        type: "builtin",
      },
    ]);
  });

  it("omette le righe senza nome e riempie i campi facoltativi", () => {
    expect(
      normalizeAgentSkills([
        { name: "ws_list_files", displayName: "Elenca file" },
        { name: "", displayName: "Senza nome" },
        { displayName: "Senza id" },
        null,
      ]),
    ).toEqual([
      { name: "ws_list_files", displayName: "Elenca file", description: "", type: "other" },
    ]);
  });

  it("una risposta che non è un array è illeggibile", () => {
    expect(normalizeAgentSkills({ skills: [] })).toBeNull();
    expect(normalizeAgentSkills(null)).toBeNull();
  });
});
