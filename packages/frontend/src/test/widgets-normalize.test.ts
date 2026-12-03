// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeWidgetSummaries } from "@/lib/widgets-normalize";

const ROW = {
  id: "w1",
  name: "Supporto",
  isActive: true,
  position: "bottom-right",
  primaryColor: "#123456",
  logoUrl: null,
  botName: "Simmetric",
  costAttributionUserId: null,
};

describe("normalizeWidgetSummaries", () => {
  it("legge le righe che servono allo snippet", () => {
    expect(normalizeWidgetSummaries([ROW])).toEqual({ widgets: [ROW], skipped: 0 });
  });

  it("un campo di branding assente o vuoto vale null", () => {
    const bare = { ...ROW, primaryColor: "", logoUrl: undefined, botName: null };
    delete (bare as { logoUrl?: unknown }).logoUrl;
    expect(normalizeWidgetSummaries([bare])?.widgets[0]).toMatchObject({
      primaryColor: null,
      logoUrl: null,
      botName: null,
    });
  });

  it("l'attribuzione di spesa assente vale null e un tipo sbagliato è malformato", () => {
    const bare = { ...ROW };
    delete (bare as { costAttributionUserId?: unknown }).costAttributionUserId;
    expect(normalizeWidgetSummaries([bare])?.widgets[0]?.costAttributionUserId).toBeNull();
    expect(normalizeWidgetSummaries([{ ...ROW, costAttributionUserId: 7 }])).toEqual({
      widgets: [],
      skipped: 1,
    });
    expect(
      normalizeWidgetSummaries([{ ...ROW, costAttributionUserId: "u9" }])?.widgets[0],
    ).toMatchObject({ costAttributionUserId: "u9" });
  });

  it("omette e conta le righe malformate", () => {
    expect(
      normalizeWidgetSummaries([
        ROW,
        { ...ROW, id: "" },
        { ...ROW, name: 42 },
        { ...ROW, isActive: "true" },
        { ...ROW, position: "top" },
        { ...ROW, primaryColor: 7 },
        null,
      ]),
    ).toEqual({ widgets: [ROW], skipped: 6 });
  });

  it("nasconde i widget cancellati senza contarli come illeggibili", () => {
    expect(
      normalizeWidgetSummaries([ROW, { ...ROW, id: "w2", deletedAt: "2026-10-01T00:00:00Z" }]),
    ).toEqual({ widgets: [ROW], skipped: 0 });
  });

  it("un deletedAt di tipo sbagliato è una riga malformata", () => {
    expect(normalizeWidgetSummaries([{ ...ROW, deletedAt: 3 }])).toEqual({
      widgets: [],
      skipped: 1,
    });
  });

  it("una risposta che non è un array è illeggibile", () => {
    expect(normalizeWidgetSummaries({ widgets: [] })).toBeNull();
    expect(normalizeWidgetSummaries(null)).toBeNull();
  });
});
