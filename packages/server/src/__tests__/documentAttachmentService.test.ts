// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 261205-hp8 (D-01/D-06) — multi-document attachment service unit tests.
 * Mocks ONLY ../utils/prisma — proves the workspace-scoped silent filter
 * (T-261205-hp8-01: no cross-workspace/soft-deleted leak), the dedupe and
 * 5-id cap (T-261205-hp8-02), the order-preserving projection and the
 * ragContext composition contract (chunks, per-file notice, separator). No
 * live DB required.
 */
// @ts-nocheck
import {
  resolveAttachedDocuments,
  buildAttachedDocumentsContext,
  type ResolvedAttachedDocument,
} from "../services/documentAttachmentService";
import { buildAttachmentNoticeChunk } from "../utils/attachmentNotice";

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: {
    document: {
      findMany: jest.fn(),
    },
  },
}));

const prisma = require("../utils/prisma").default;
const mockFindMany = prisma.document.findMany as jest.Mock;

const WORKSPACE = "11111111-1111-1111-1111-111111111111";
const D1 = "d1d1d1d1-1111-1111-1111-111111111111";
const D2 = "d2d2d2d2-2222-2222-2222-222222222222";
const D3 = "d3d3d3d3-3333-3333-3333-333333333333";

function row(id: string, chunks: string[], overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `${id}.pdf`,
    status: "completed",
    progress: 100,
    chunks: chunks.map((chunkText) => ({ chunkText })),
    ...overrides,
  };
}

describe("resolveAttachedDocuments (D-06 workspace-scoped silent filter)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindMany.mockResolvedValue([]);
  });

  it("short-circuits empty input to [] with NO findMany call", async () => {
    const result = await resolveAttachedDocuments([], WORKSPACE);
    expect(result).toEqual([]);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("queries workspace-scoped and excludes soft-deleted documents", async () => {
    mockFindMany.mockResolvedValue([row(D1, ["uno"])]);
    const result = await resolveAttachedDocuments([D1], WORKSPACE);
    expect(mockFindMany).toHaveBeenCalledWith({
      where: { id: { in: [D1] }, workspaceId: WORKSPACE, deletedAt: null },
      select: {
        id: true,
        name: true,
        status: true,
        progress: true,
        chunks: { select: { chunkText: true } },
      },
    });
    expect(result.map((doc) => doc.id)).toEqual([D1]);
  });

  it("dedupes duplicate requested IDs before the query", async () => {
    mockFindMany.mockResolvedValue([row(D1, [])]);
    await resolveAttachedDocuments([D1, D1, D1], WORKSPACE);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: [D1] } }) }),
    );
  });

  it("slices defensively to the 5-id wire cap (T-261205-hp8-02)", async () => {
    const ids = [D1, D2, D3, "d4", "d5", "d6"];
    await resolveAttachedDocuments(ids, WORKSPACE);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { in: ids.slice(0, 5) } }) }),
    );
  });

  it("silently drops unknown and cross-workspace IDs (no error, no 4xx)", async () => {
    // Only D1 belongs to the caller: D2/D3 are excluded by the scoped WHERE.
    mockFindMany.mockResolvedValue([row(D1, [])]);
    const result = await resolveAttachedDocuments([D1, D2, D3], WORKSPACE);
    expect(result.map((doc) => doc.id)).toEqual([D1]);
  });

  it("silently drops soft-deleted documents", async () => {
    mockFindMany.mockResolvedValue([]);
    const result = await resolveAttachedDocuments([D1], WORKSPACE);
    expect(result).toEqual([]);
  });

  it("preserves the caller's order in the resolved subset", async () => {
    mockFindMany.mockResolvedValue([row(D2, []), row(D1, [])]);
    const result = await resolveAttachedDocuments([D2, D1], WORKSPACE);
    expect(result.map((doc) => doc.id)).toEqual([D2, D1]);
  });

  it("concatenates a document's chunk texts with a blank line", async () => {
    mockFindMany.mockResolvedValue([row(D1, ["primo", "secondo"])]);
    const [doc] = await resolveAttachedDocuments([D1], WORKSPACE);
    expect(doc?.chunks).toBe("primo\n\nsecondo");
  });

  it("returns a zero-chunk document with an empty chunks string", async () => {
    mockFindMany.mockResolvedValue([row(D1, [], { status: "processing", progress: 40 })]);
    const [doc] = await resolveAttachedDocuments([D1], WORKSPACE);
    expect(doc).toEqual({
      id: D1,
      name: `${D1}.pdf`,
      status: "processing",
      progress: 40,
      chunks: "",
    });
  });
});

describe("buildAttachedDocumentsContext (D-06 ragContext composition)", () => {
  const doc = (
    overrides: Partial<ResolvedAttachedDocument> = {},
  ): ResolvedAttachedDocument => ({
    id: D1,
    name: "Manuale.pdf",
    status: "completed",
    progress: 100,
    chunks: "contenuto uno",
    ...overrides,
  });

  it("returns the existing context unchanged when no document resolved", () => {
    expect(buildAttachedDocumentsContext("contesto", [])).toBe("contesto");
    expect(buildAttachedDocumentsContext(undefined, [])).toBeUndefined();
  });

  it("returns the document chunks when there is no existing context", () => {
    expect(buildAttachedDocumentsContext(undefined, [doc()])).toBe("contenuto uno");
  });

  it("appends the document block after a non-empty existing context (never replaces)", () => {
    expect(buildAttachedDocumentsContext("widget context", [doc()])).toBe(
      "widget context\n\ncontenuto uno",
    );
  });

  it("uses the per-file notice for a document with no chunks yet", () => {
    const notice = buildAttachmentNoticeChunk({
      name: "Manuale.pdf",
      status: "processing",
      progress: 30,
    });
    expect(
      buildAttachedDocumentsContext(undefined, [
        doc({ status: "processing", progress: 30, chunks: "" }),
      ]),
    ).toBe(notice);
    // The notice names the still-ingesting document.
    expect(notice).toContain("Manuale.pdf");
  });

  it("joins multiple documents with the separator", () => {
    const result = buildAttachedDocumentsContext("premessa", [
      doc({ id: D1, name: "A.pdf", chunks: "A-text" }),
      doc({ id: D2, name: "B.pdf", chunks: "B-text" }),
    ]);
    expect(result).toBe("premessa\n\nA-text\n\n---\n\nB-text");
  });
});
