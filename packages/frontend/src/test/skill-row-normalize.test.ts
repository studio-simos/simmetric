// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeSkillCatalog } from "@/lib/skill-row-normalize";

const ROW = {
  id: "s1",
  slug: "riassumi",
  name: "Riassumi",
  description: "Riassume un documento",
  scope: "personal",
  isEnabled: true,
  workspaceId: null,
  userId: "u1",
  createdBy: "u1",
  config: { template: "Riassumi {{titolo}}", defaultParams: { titolo: "contratto" } },
  inputSchema: { properties: { titolo: { type: "string" } }, required: ["titolo"] },
};

describe("normalizeSkillCatalog", () => {
  it("legge builtin, custom e accessibili", () => {
    const read = normalizeSkillCatalog({
      builtin: [
        { name: "rag_search", displayName: "Ricerca RAG", description: "d", type: "builtin" },
      ],
      custom: [ROW],
      accessible: [{ ...ROW, id: "s2", userId: "u2" }],
    });
    expect(read?.builtin).toHaveLength(1);
    expect(read?.custom[0]).toMatchObject({
      slug: "riassumi",
      scope: "personal",
      template: "Riassumi {{titolo}}",
      defaultParams: { titolo: "contratto" },
    });
    expect(read?.accessible).toHaveLength(1);
  });

  it("omette le righe senza id, slug, nome o template", () => {
    const read = normalizeSkillCatalog({
      builtin: [],
      custom: [ROW, { ...ROW, id: "" }, { ...ROW, slug: "" }, { ...ROW, config: {} }, null],
      accessible: [],
    });
    expect(read?.custom).toHaveLength(1);
  });

  it("un involucro non valido è illeggibile", () => {
    expect(normalizeSkillCatalog({ custom: [] })).toBeNull();
    expect(normalizeSkillCatalog([])).toBeNull();
    expect(normalizeSkillCatalog(null)).toBeNull();
  });
});
