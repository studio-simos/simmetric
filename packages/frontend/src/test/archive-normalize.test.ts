// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  normalizeArchive,
  normalizeArchiveConfig,
  normalizeArchivePage,
  normalizeArchives,
  normalizeArchivePages,
} from "@/lib/archive-normalize";

const archive = {
  id: "a1",
  name: "Manuale",
  slug: "manuale",
  description: null,
  createdAt: "2026-11-03T10:00:00Z",
  updatedAt: "2026-11-03T10:00:00Z",
  _count: { pages: 3 },
};

describe("normalizeArchives", () => {
  it("reads the page count from _count and defaults it to 0", () => {
    const [withCount, withoutCount] = normalizeArchives([
      archive,
      { id: "a2", name: "Senza", slug: "senza" },
    ]);
    expect(withCount?.pageCount).toBe(3);
    expect(withoutCount?.pageCount).toBe(0);
    expect(withoutCount?.description).toBeNull();
  });

  it("drops rows without an id or a name", () => {
    expect(normalizeArchives([{ name: "Senza id" }, { id: "a3" }, null, "x"])).toEqual([]);
    expect(normalizeArchive({ id: "a3", name: "   " })).toBeNull();
  });

  it("returns an empty list for a non-array payload", () => {
    expect(normalizeArchives({ items: [archive] })).toEqual([]);
  });
});

describe("normalizeArchiveConfig", () => {
  it("tratta un oggetto senza campi come config leggibile con i default legacy", () => {
    expect(normalizeArchiveConfig({ rawSourcesImmutable: true })).toEqual({
      agentPersona: "balanced",
      purpose: "",
      scope: "",
      schemaPrompt: "",
      linkingDensity: { min: 0.005, max: 0.15 },
    });
  });

  it("sovrappone ai default i campi che il server ha inviato", () => {
    expect(
      normalizeArchiveConfig({
        agentPersona: "exploratory",
        linkingDensity: { min: 1, max: 2 },
      }),
    ).toEqual({
      agentPersona: "exploratory",
      purpose: "",
      scope: "",
      schemaPrompt: "",
      linkingDensity: { min: 1, max: 2 },
    });
  });

  it("torna null solo per un payload non oggetto", () => {
    expect(normalizeArchiveConfig(null)).toBeNull();
    expect(normalizeArchiveConfig("x")).toBeNull();
    expect(normalizeArchiveConfig([])).toBeNull();
  });
});

describe("normalizeArchivePages", () => {
  const page = {
    id: "p1",
    archiveId: "a1",
    slug: "intro",
    title: "Introduzione",
    category: "concepts",
    bodyText: "# Ciao",
    createdAt: "2026-11-03T10:00:00Z",
    updatedAt: "2026-11-03T10:00:00Z",
  };

  it("keeps a valid page and accepts an empty body", () => {
    expect(normalizeArchivePage(page)?.title).toBe("Introduzione");
    expect(normalizeArchivePage({ ...page, bodyText: "" })?.bodyText).toBe("");
  });

  it("falls back to concepts for an unknown category", () => {
    expect(normalizeArchivePage({ ...page, category: "boh" })?.category).toBe("concepts");
  });

  it("drops pages missing id, slug, title or body", () => {
    expect(normalizeArchivePage({ ...page, slug: "" })).toBeNull();
    expect(normalizeArchivePage({ ...page, title: "" })).toBeNull();
    expect(normalizeArchivePage({ ...page, bodyText: 7 })).toBeNull();
    expect(normalizeArchivePages([page, 42])).toHaveLength(1);
  });
});
