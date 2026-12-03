// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { linkifyWikilinks } from "@/lib/wikilinks";

describe("linkifyWikilinks", () => {
  const known = new Set(["intro", "clienti"]);

  it("links known slugs with their label", () => {
    const out = linkifyWikilinks(
      "Vedi [[intro|l'inizio]] e [[clienti]].",
      known,
      (slug) => `wikilink:${slug}`,
    );
    expect(out).toContain("[l'inizio](wikilink:intro)");
    expect(out).toContain("[clienti](wikilink:clienti)");
  });

  it("marks unknown slugs without linking them to a page", () => {
    const out = linkifyWikilinks(
      "Vedi [[boh]] e [[altro|quello]].",
      known,
      (slug) => `#wikilink-${slug}`,
    );
    expect(out).toContain("[\\[\\[boh\\]\\]](#wikilink-missing-boh)");
    expect(out).toContain("[\\[\\[altro|quello\\]\\]](#wikilink-missing-altro)");
    expect(out).not.toContain("(#wikilink-boh)");
  });

  it("trims the slug and the label", () => {
    const out = linkifyWikilinks("[[ intro | inizio ]]", known, (slug) => `wikilink:${slug}`);
    expect(out).toBe("[inizio](wikilink:intro)");
  });

  it("does not touch text without wikilinks", () => {
    expect(linkifyWikilinks("Nessun link.", known, (slug) => slug)).toBe("Nessun link.");
  });
});
