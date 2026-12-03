// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * RRF reference-function unit tests (Task 1 of the WASM RRF plan).
 *
 * These pin the exact TS semantics that Task 2 ports to Rust and Task 3
 * compares against through the native napi addon. The fixtures deliberately
 * cover the drift-sensitive corners:
 *   - exact scores 1/(k + rank + 1) (array index, NOT the FTSResult.rank field)
 *   - source flag accumulation vector/fts → "both"
 *   - duplicate chunkIds across legs (create-once fields; score accumulates)
 *   - documentName/chunkText first-non-empty fill from the FTS leg
 *   - D-05 tiebreaker: score DESC, documentId ASC, chunkIndex ASC
 *   - empty inputs
 *   - per-workspace corpus-size normalization, including the `|| 1` guard for
 *     missing / 0 / NaN sizes
 *   - sourceWorkspaceId = first workspace that produced the chunk
 */

// The extracted functions are pure, but importing hybridSearchService loads
// db/collector dependencies at module scope. Mirror the established mock
// skeleton from hybridSearchService.rrfGuard.test.ts so the suite stays
// Postgres-free and network-free.
jest.mock("../ftsService", () => ({
  ftsSearch: jest.fn(),
  initPostgreSQLFTS: jest.fn(),
}));

jest.mock("../../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    COLLECTOR_URL: "http://localhost:3210",
  })),
}));

jest.mock("../systemConfigService", () => ({
  getSetting: jest.fn().mockResolvedValue({ value: undefined }),
}));

jest.mock("../../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("axios", () => ({
  post: jest.fn(),
  get: jest.fn(),
  create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock("../../utils/prisma", () => ({
  __esModule: true,
  default: {
    workspace: { findUnique: jest.fn() },
    document: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  },
}));

jest.mock("../rerankService", () => ({
  rerankCandidates: jest.fn(),
}));

import {
  rrfFuse,
  rrfFuseWorkspaces,
  compareFusedResults,
  deriveChunkIndex,
  type HybridSearchResult,
  type VectorSearchResult,
} from "../hybridSearchService";
import type { FTSResult } from "../ftsService";

const K = 60;

/** Exact RRF contribution for a 0-based array rank. */
function s(rank: number, k: number = K): number {
  return 1 / (k + rank + 1);
}

function vectorResult(
  id: string,
  metadata?: Record<string, unknown>,
  text?: string,
): VectorSearchResult {
  return { id, score: 0.9, text, metadata };
}

function ftsResult(
  overrides: Partial<FTSResult> & Pick<FTSResult, "chunkId" | "documentId">,
): FTSResult {
  return {
    workspaceId: "ws-test",
    documentName: "Doc",
    chunkText: "fts text",
    rank: 0,
    ...overrides,
  };
}

function workspaceResult(
  overrides: Partial<HybridSearchResult> &
    Pick<HybridSearchResult, "chunkId" | "documentId">,
): HybridSearchResult {
  return {
    documentName: "Doc",
    chunkText: "text",
    score: 0,
    source: "fts",
    chunkIndex: 0,
    metadata: {},
    ...overrides,
  };
}

describe("rrfFuse", () => {
  it("returns [] for empty legs", () => {
    expect(rrfFuse([], [], K)).toEqual([]);
  });

  it("scores vector-only results 1/(k+rank+1) using the array index as rank", () => {
    const out = rrfFuse(
      [
        vectorResult("doc-a-0", { documentId: "doc-a", documentName: "Doc A" }, "va"),
        vectorResult("doc-b-0", { documentId: "doc-b", documentName: "Doc B" }, "vb"),
        vectorResult("doc-c-0", { documentId: "doc-c", documentName: "Doc C" }, "vc"),
      ],
      [],
      K,
    );

    expect(out.map((e) => e.chunkId)).toEqual(["doc-a-0", "doc-b-0", "doc-c-0"]);
    expect(out.map((e) => e.score)).toEqual([s(0), s(1), s(2)]);
    expect(out.map((e) => e.source)).toEqual(["vector", "vector", "vector"]);
    expect(out[0]).toMatchObject({
      chunkId: "doc-a-0",
      documentId: "doc-a",
      documentName: "Doc A",
      chunkText: "va",
      chunkIndex: 0,
    });
  });

  it("scores fts-only results by array index and ignores the FTSResult.rank field", () => {
    const out = rrfFuse(
      [],
      [
        ftsResult({ chunkId: "doc-a-0", documentId: "doc-a", documentName: "Doc A", chunkText: "fa", rank: 99 }),
        ftsResult({ chunkId: "doc-b-0", documentId: "doc-b", documentName: "Doc B", chunkText: "fb", rank: 42 }),
      ],
      K,
    );

    expect(out.map((e) => e.chunkId)).toEqual(["doc-a-0", "doc-b-0"]);
    expect(out.map((e) => e.score)).toEqual([s(0), s(1)]);
    expect(out.map((e) => e.source)).toEqual(["fts", "fts"]);
  });

  it("sums contributions for a chunk present in both legs and flags it 'both'", () => {
    const out = rrfFuse(
      [vectorResult("doc-a-0", { documentId: "doc-a", documentName: "Doc A" }, "vector text")],
      [ftsResult({ chunkId: "doc-a-0", documentId: "doc-a", documentName: "Doc A", chunkText: "fts text" })],
      K,
    );

    expect(out).toHaveLength(1);
    expect(out[0]!.score).toBeCloseTo(s(0) + s(0), 12);
    expect(out[0]!.source).toBe("both");
    // First leg (vector) values win for chunkText; documentName already set.
    expect(out[0]!.chunkText).toBe("vector text");
    expect(out[0]!.documentName).toBe("Doc A");
  });

  it("accumulates duplicate chunkIds across legs at their respective ranks", () => {
    // vector: chunk-x rank 0, chunk-y rank 1
    // fts:    chunk-y rank 0, chunk-x rank 1
    // Each chunk receives s(0) + s(1) → equal scores; tiebreak documentId ASC.
    const out = rrfFuse(
      [
        vectorResult("doc-x-0", { documentId: "doc-x", documentName: "Doc X" }, "x"),
        vectorResult("doc-y-0", { documentId: "doc-y", documentName: "Doc Y" }, "y"),
      ],
      [
        ftsResult({ chunkId: "doc-y-0", documentId: "doc-y", documentName: "Doc Y", chunkText: "y" }),
        ftsResult({ chunkId: "doc-x-0", documentId: "doc-x", documentName: "Doc X", chunkText: "x" }),
      ],
      K,
    );

    expect(out.map((e) => e.chunkId)).toEqual(["doc-x-0", "doc-y-0"]);
    expect(out[0]!.score).toBeCloseTo(s(0) + s(1), 12);
    expect(out[1]!.score).toBeCloseTo(s(0) + s(1), 12);
    expect(out.map((e) => e.source)).toEqual(["both", "both"]);
  });

  it("fills a missing documentName and empty chunkText from the FTS leg", () => {
    const out = rrfFuse(
      // documentName "" is normalized to undefined; no text → chunkText "".
      [vectorResult("doc-a-0", { documentId: "doc-a", documentName: "" }, undefined)],
      [
        ftsResult({
          chunkId: "doc-a-0",
          documentId: "doc-a",
          documentName: "Resolved From FTS",
          chunkText: "fts text",
        }),
      ],
      K,
    );

    expect(out[0]!.documentName).toBe("Resolved From FTS");
    expect(out[0]!.chunkText).toBe("fts text");
  });

  it("keeps the first non-empty documentName (vector wins over FTS)", () => {
    const out = rrfFuse(
      [vectorResult("doc-a-0", { documentId: "doc-a", documentName: "Vector Name" }, "v")],
      [ftsResult({ chunkId: "doc-a-0", documentId: "doc-a", documentName: "Fts Name", chunkText: "f" })],
      K,
    );

    expect(out[0]!.documentName).toBe("Vector Name");
  });

  it("derives documentId from metadata and falls back to empty string", () => {
    const out = rrfFuse(
      [vectorResult("doc-a-0", { chunkText: "from metadata" }, undefined)],
      [],
      K,
    );

    expect(out[0]!.documentId).toBe("");
    expect(out[0]!.chunkText).toBe("from metadata");
  });

  it("orders ties by documentId ASC then chunkIndex ASC", () => {
    // Distinct chunkIds, same score (one vector rank 0 vs one fts rank 0),
    // same documentId → chunkIndex decides: doc-a-1 before doc-a-2.
    const out = rrfFuse(
      [vectorResult("doc-a-2", { documentId: "doc-a", documentName: "Doc A" }, "two")],
      [ftsResult({ chunkId: "doc-a-1", documentId: "doc-a", documentName: "Doc A", chunkText: "one" })],
      K,
    );

    expect(out.map((e) => e.chunkId)).toEqual(["doc-a-1", "doc-a-2"]);
    expect(out[0]!.score).toBeCloseTo(s(0), 12);
    expect(out[1]!.score).toBeCloseTo(s(0), 12);
  });
});

describe("rrfFuseWorkspaces", () => {
  it("returns [] for empty inputs", () => {
    expect(rrfFuseWorkspaces([], [], new Map(), K)).toEqual([]);
  });

  it("divides each contribution by its workspace corpus size and marks 'both' + first workspace", () => {
    const perWorkspace = [
      [workspaceResult({ chunkId: "doc-a-0", documentId: "doc-a", documentName: "Doc A", chunkText: "v", source: "vector", metadata: { tag: "first" } })],
      [workspaceResult({ chunkId: "doc-a-0", documentId: "doc-a", documentName: "Doc A", chunkText: "f", source: "fts", metadata: { tag: "second" } })],
    ];
    const corpusSizes = new Map<string, number>([
      ["ws-1", 10],
      ["ws-2", 4],
    ]);

    const out = rrfFuseWorkspaces(perWorkspace, ["ws-1", "ws-2"], corpusSizes, K);

    expect(out).toHaveLength(1);
    expect(out[0]!.score).toBeCloseTo(s(0) / 10 + s(0) / 4, 12);
    expect(out[0]!.source).toBe("both");
    expect(out[0]!.sourceWorkspaceId).toBe("ws-1");
    // Create-once fields keep the first occurrence's values.
    expect(out[0]!.chunkText).toBe("v");
    expect(out[0]!.documentName).toBe("Doc A");
  });

  it("uses || 1 for missing, zero and NaN corpus sizes", () => {
    const perWorkspace = [
      [workspaceResult({ chunkId: "doc-a-0", documentId: "doc-a", source: "vector" })],
      [workspaceResult({ chunkId: "doc-b-0", documentId: "doc-b", source: "fts" })],
      [workspaceResult({ chunkId: "doc-c-0", documentId: "doc-c", source: "vector" })],
    ];
    const corpusSizes = new Map<string, number>([
      ["ws-zero", 0],
      ["ws-nan", Number.NaN],
    ]);

    const out = rrfFuseWorkspaces(
      perWorkspace,
      ["ws-missing", "ws-zero", "ws-nan"],
      corpusSizes,
      K,
    );

    expect(out).toHaveLength(3);
    for (const entry of out) {
      expect(entry.score).toBeCloseTo(s(0) / 1, 12);
    }
  });

  it("uses per-workspace array rank for the score and keeps the first sourceWorkspaceId", () => {
    const perWorkspace = [
      // ws-B appears first in workspaceIds even though the chunk also lands in ws-A.
      [workspaceResult({ chunkId: "doc-a-0", documentId: "doc-a", source: "vector" })],
      [
        workspaceResult({ chunkId: "doc-a-0", documentId: "doc-a", source: "fts" }),
        workspaceResult({ chunkId: "doc-b-0", documentId: "doc-b", source: "fts" }),
      ],
    ];
    const corpusSizes = new Map<string, number>([
      ["ws-b", 2],
      ["ws-a", 1],
    ]);

    const out = rrfFuseWorkspaces(perWorkspace, ["ws-b", "ws-a"], corpusSizes, K);

    const byId = new Map(out.map((e) => [e.chunkId, e]));
    expect(byId.get("doc-a-0")!.score).toBeCloseTo(s(0) / 2 + s(0) / 1, 12);
    expect(byId.get("doc-a-0")!.sourceWorkspaceId).toBe("ws-b");
    // rank 1 in ws-a → s(1) / 1
    expect(byId.get("doc-b-0")!.score).toBeCloseTo(s(1) / 1, 12);
    expect(byId.get("doc-b-0")!.sourceWorkspaceId).toBe("ws-a");
  });

  it("maps source flags the same way as single-workspace fusion (archive-only falls back to 'fts')", () => {
    const perWorkspace = [
      [workspaceResult({ chunkId: "doc-a-0", documentId: "doc-a", source: "archive" })],
    ];

    const out = rrfFuseWorkspaces(perWorkspace, ["ws-1"], new Map(), K);

    expect(out[0]!.source).toBe("fts");
  });

  it("applies the D-05 tiebreaker across workspaces", () => {
    const perWorkspace = [
      [
        workspaceResult({ chunkId: "doc-b-0", documentId: "doc-b", source: "vector" }),
        workspaceResult({ chunkId: "doc-a-2", documentId: "doc-a", source: "vector" }),
      ],
      [workspaceResult({ chunkId: "doc-a-1", documentId: "doc-a", source: "fts" })],
    ];

    const out = rrfFuseWorkspaces(perWorkspace, ["ws-1", "ws-2"], new Map(), K);

    // Scores: doc-b-0 s(0), doc-a-2 s(1), doc-a-1 s(0).
    // Score DESC: doc-b-0 & doc-a-1 tie at s(0) → documentId ASC → doc-a-1 first.
    expect(out.map((e) => e.chunkId)).toEqual(["doc-a-1", "doc-b-0", "doc-a-2"]);
  });
});

describe("compareFusedResults", () => {
  it("orders score DESC, then documentId ASC, then chunkIndex ASC", () => {
    const high = { score: 0.5, documentId: "z", chunkIndex: 9 };
    const low = { score: 0.1, documentId: "a", chunkIndex: 0 };
    expect(compareFusedResults(high, low)).toBeLessThan(0);
    expect(compareFusedResults(low, high)).toBeGreaterThan(0);

    const docA = { score: 0.5, documentId: "a", chunkIndex: 9 };
    const docB = { score: 0.5, documentId: "b", chunkIndex: 0 };
    expect(compareFusedResults(docA, docB)).toBeLessThan(0);

    const chunk1 = { score: 0.5, documentId: "a", chunkIndex: 1 };
    const chunk2 = { score: 0.5, documentId: "a", chunkIndex: 2 };
    expect(compareFusedResults(chunk1, chunk2)).toBeLessThan(0);
    expect(compareFusedResults(chunk2, chunk1)).toBeGreaterThan(0);
    expect(compareFusedResults(chunk1, chunk1)).toBe(0);
  });
});

describe("deriveChunkIndex", () => {
  it("parses the numeric suffix after the last dash", () => {
    expect(deriveChunkIndex("550e8400-e29b-41d4-a716-446655440000-12")).toBe(12);
    expect(deriveChunkIndex("doc-0")).toBe(0);
  });

  it("returns 0 when there is no dash or the suffix is non-numeric", () => {
    expect(deriveChunkIndex("nodash")).toBe(0);
    expect(deriveChunkIndex("doc-notanumber")).toBe(0);
    expect(deriveChunkIndex("doc-")).toBe(0);
  });
});
