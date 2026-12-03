// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeSynthesisRun, normalizeSynthesisRuns } from "@/lib/synthesis-normalize";

const run = {
  id: "r1",
  archiveId: "a1",
  name: "Prima sintesi",
  status: "COMPLETED",
  pagesRead: 4,
  pagesWritten: 2,
  tokensUsed: 1200,
  llmCallsUsed: 3,
  contradictionsFound: 1,
  previewJson: {
    changes: [
      {
        pageSlug: "intro",
        action: "create",
        category: "concepts",
        title: "Introduzione",
        proposedContent: "# Ciao",
        confidence: "HIGH",
        sources: [{ fileName: "doc.pdf", ingestDate: "2026-11-01" }],
        approved: false,
      },
    ],
    contradictions: [
      {
        pageSlug: "intro",
        claimA: { text: "A", source: "doc1.pdf", date: "2026-11-01" },
        claimB: { text: "B", source: "doc2.pdf", date: "2026-11-02" },
        confidence: "HIGH",
      },
    ],
    budgetUsed: { pagesRead: 4, pagesWritten: 2, tokensUsed: 1200, llmCallsUsed: 3 },
  },
  createdAt: "2026-11-03T10:00:00Z",
  archive: { slug: "manuale", name: "Manuale" },
};

describe("normalizeSynthesisRun", () => {
  it("normalizes a run with its preview and archive name", () => {
    const normalized = normalizeSynthesisRun(run);
    expect(normalized?.status).toBe("COMPLETED");
    expect(normalized?.archiveName).toBe("Manuale");
    expect(normalized?.preview?.changes[0]?.action).toBe("create");
    expect(normalized?.preview?.contradictions[0]?.claimB.text).toBe("B");
    expect(normalized?.counts.pagesWritten).toBe(2);
  });

  it("falls back for unknown status, action and confidence", () => {
    const normalized = normalizeSynthesisRun({
      ...run,
      status: "BOH",
      previewJson: {
        ...run.previewJson,
        changes: [{ ...run.previewJson.changes[0], action: "rewrite", confidence: "CERTA" }],
      },
    });
    expect(normalized?.status).toBe("PENDING");
    expect(normalized?.preview?.changes[0]?.action).toBe("skip");
    expect(normalized?.preview?.changes[0]?.confidence).toBe("UNVERIFIED");
  });

  it("accepts previewJson as a JSON string and nulls a broken one", () => {
    expect(
      normalizeSynthesisRun({ ...run, previewJson: JSON.stringify(run.previewJson) })?.preview
        ?.changes,
    ).toHaveLength(1);
    expect(normalizeSynthesisRun({ ...run, previewJson: "{nope" })?.preview).toBeNull();
    expect(normalizeSynthesisRun({ ...run, previewJson: null })?.preview).toBeNull();
  });

  it("drops invalid runs and invalid changes", () => {
    expect(normalizeSynthesisRuns([{ archiveId: "a1" }, null, 7])).toEqual([]);
    const normalized = normalizeSynthesisRun({
      ...run,
      previewJson: {
        ...run.previewJson,
        changes: [{ title: "Senza slug" }, run.previewJson.changes[0]],
      },
    });
    expect(normalized?.preview?.changes).toHaveLength(1);
    expect(normalized?.preview?.changes[0]?.sources[0]?.fileName).toBe("doc.pdf");
  });

  it("defaults counters to zero", () => {
    const normalized = normalizeSynthesisRun({ ...run, pagesRead: "molte", tokensUsed: -1 });
    expect(normalized?.counts.pagesRead).toBe(0);
    expect(normalized?.counts.tokensUsed).toBe(0);
  });

  it("keeps the run error text", () => {
    expect(normalizeSynthesisRun({ ...run, error: "boom" })?.error).toBe("boom");
  });
});
