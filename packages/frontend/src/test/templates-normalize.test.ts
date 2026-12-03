// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeTemplates } from "@/lib/templates-normalize";

const LEGAL = {
  id: "t1",
  slug: "legal",
  name: "Legal Case",
  description: "Legal work",
  icon: "⚖️",
  systemPrompt: "You are a legal assistant.",
  skills: ["rag_search", "workspace_memory"],
  constraints: {
    localLLMOnly: false,
    hybridSearchForced: true,
    citationRequired: false,
    allowGeneralKnowledge: false,
  },
  parsingConfig: { ocrRequired: true },
  embeddingModel: null,
  isBuiltIn: true,
};

describe("normalizeTemplates", () => {
  it("legge un catalogo completo", () => {
    expect(normalizeTemplates([LEGAL])).toEqual({ templates: [LEGAL], skipped: 0 });
  });

  it("descrizione, icona e modello di embedding assenti valgono null", () => {
    const { description: _description, icon: _icon, embeddingModel: _embedding, ...rest } = LEGAL;
    expect(normalizeTemplates([rest])).toEqual({
      templates: [{ ...rest, description: null, icon: null, embeddingModel: null }],
      skipped: 0,
    });
  });

  it("legge allowGeneralKnowledge con l'idioma === true", () => {
    const read = (constraints: Record<string, unknown>) =>
      normalizeTemplates([{ ...LEGAL, constraints }])?.templates[0]?.constraints
        ?.allowGeneralKnowledge;

    expect(read({ ...LEGAL.constraints, allowGeneralKnowledge: true })).toBe(true);
    expect(read({ localLLMOnly: false })).toBe(false);
    expect(read({ ...LEGAL.constraints, allowGeneralKnowledge: "yes" })).toBe(false);
  });

  it("un blob di vincoli malformato resta leggibile come null", () => {
    expect(
      normalizeTemplates([{ ...LEGAL, constraints: "rotto", parsingConfig: [] }])?.templates[0],
    ).toMatchObject({
      constraints: null,
      parsingConfig: null,
    });
  });

  it("una riga senza id, slug, nome, prompt o isBuiltIn si scarta", () => {
    expect(normalizeTemplates([{ ...LEGAL, id: "" }])).toEqual({ templates: [], skipped: 1 });
    expect(normalizeTemplates([{ ...LEGAL, slug: undefined }])).toEqual({
      templates: [],
      skipped: 1,
    });
    expect(normalizeTemplates([{ ...LEGAL, systemPrompt: 42 }])).toEqual({
      templates: [],
      skipped: 1,
    });
    expect(normalizeTemplates([{ ...LEGAL, isBuiltIn: "sì" }])).toEqual({
      templates: [],
      skipped: 1,
    });
  });

  it("campi opzionali vuoti valgono null", () => {
    expect(
      normalizeTemplates([{ ...LEGAL, description: "", icon: "", embeddingModel: "" }]),
    ).toEqual({
      templates: [{ ...LEGAL, description: null, icon: null, embeddingModel: null }],
      skipped: 0,
    });
  });

  it("un campo opzionale del tipo sbagliato scarta la riga", () => {
    expect(normalizeTemplates([{ ...LEGAL, description: 42 }])).toEqual({
      templates: [],
      skipped: 1,
    });
    expect(normalizeTemplates([{ ...LEGAL, icon: 42 }])).toEqual({ templates: [], skipped: 1 });
    expect(normalizeTemplates([{ ...LEGAL, embeddingModel: 42 }])).toEqual({
      templates: [],
      skipped: 1,
    });
  });

  it("skills deve essere un array di stringhe", () => {
    expect(normalizeTemplates([{ ...LEGAL, skills: ["ok", 2] }])).toEqual({
      templates: [],
      skipped: 1,
    });
    expect(normalizeTemplates([{ ...LEGAL, skills: "rag" }])).toEqual({
      templates: [],
      skipped: 1,
    });
  });

  it("un catalogo misto tiene i validi e conta gli scarti", () => {
    expect(normalizeTemplates([LEGAL, { name: "rotto" }])).toEqual({
      templates: [LEGAL],
      skipped: 1,
    });
  });

  it("una risposta che non è un elenco non è «nessun modello»", () => {
    expect(normalizeTemplates({ templates: [] })).toBeNull();
    expect(normalizeTemplates("ok")).toBeNull();
    expect(normalizeTemplates(null)).toBeNull();
  });
});
