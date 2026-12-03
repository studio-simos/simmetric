// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeFilterPlugins } from "@/lib/filters-normalize";

const DLP = {
  name: "dlp",
  priority: -1,
  enabled: true,
  hasInlet: true,
  hasOutlet: true,
  outletStreaming: true,
  description: "DLP PII redaction",
};

describe("normalizeFilterPlugins", () => {
  it("legge un elenco completo", () => {
    expect(normalizeFilterPlugins([DLP])).toEqual({ plugins: [DLP], skipped: 0 });
  });

  it("una descrizione assente è vuota, non il testo undefined", () => {
    const { description: _description, ...rest } = DLP;
    expect(normalizeFilterPlugins([rest])).toEqual({
      plugins: [{ ...rest, description: "" }],
      skipped: 0,
    });
  });

  it("una voce senza nome, priorità o enabled non si indovina: si scarta e si conta", () => {
    expect(normalizeFilterPlugins([{ ...DLP, name: "" }])).toEqual({ plugins: [], skipped: 1 });
    expect(normalizeFilterPlugins([{ ...DLP, priority: "prima" }])).toEqual({
      plugins: [],
      skipped: 1,
    });
    expect(normalizeFilterPlugins([{ ...DLP, enabled: undefined }])).toEqual({
      plugins: [],
      skipped: 1,
    });
  });

  it("le presenze inlet/outlet/streaming devono essere booleane", () => {
    expect(normalizeFilterPlugins([{ ...DLP, hasInlet: "sì" }])).toEqual({
      plugins: [],
      skipped: 1,
    });
  });

  it("un elenco misto tiene i validi e conta gli scarti", () => {
    expect(normalizeFilterPlugins([DLP, { name: "rotto" }])).toEqual({
      plugins: [DLP],
      skipped: 1,
    });
  });

  it("una risposta che non è un elenco non è «nessun plugin»", () => {
    expect(normalizeFilterPlugins({ plugins: [] })).toBeNull();
    expect(normalizeFilterPlugins("ok")).toBeNull();
    expect(normalizeFilterPlugins(null)).toBeNull();
  });
});
