// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Ingest route tests — Phase 60-07
 *
 * Task 1 (W3/SC-5): `/api/ingest/query` response includes a `dimension` field
 *   derived from `embeddingProvider.getDimension()`. This unblocks
 *   `inspect-embeddings.ts` Path A (strict dim equality) so SC-5 is fully met
 *   instead of falling back to Path B (non-zero result count).
 *
 * Task 2 (W4/D-06): `POST /api/ingest/reembed` re-embeds chunk text and rewrites
 *   vectors with the shared chunk id `${documentId}-${chunkIndex}`. Idempotent
 *   (deleteByDocumentId before addDocuments), air-gap (local embedding),
 *   HTTP-only (X-Collector-Secret auth).
 *
 * Test strategy: mount the router on a real Express app, listen on an ephemeral
 * port, and use the global `fetch` (Node >= 18) to exercise the HTTP surface.
 * No `supertest` dependency is introduced (T-60-SC: zero new packages).
 *
 * quick 261027-kfn: `/ingest/query` is now secret-gated like the mutating
 * routes. Every `/query` fetch below carries `X-Collector-Secret` to reach the
 * handler; the two 401 arms in the "dimension exposure" describe prove the
 * middleware short-circuits before any embedding or vector-store work.
 */

// Mock env so `getEnv()` doesn't `process.exit(1)` on missing COLLECTOR_SECRET.
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_PORT: 3210,
    COLLECTOR_URL: "http://localhost:3210",
    SERVER_URL: "http://localhost:3000",
    EMBEDDING_PROVIDER: "local",
    EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
    OLLAMA_BASE_URL: "http://localhost:11434",
    VECTOR_DB_PROVIDER: "lancedb",
    STORAGE_PATH: "./storage",
    COLLECTOR_SECRET: "test-secret-for-unit-tests",
  })),
  clearEnvCache: jest.fn(),
}));

// Mock axios so notifyServerStatus / fetchEmbeddingConfig never hit the network.
// quick 260918-p3h: the `get` mock doubles as the cancellation poll — suites
// drive it via `mockedAxiosGet`.
const mockedAxiosPut = jest.fn();
const mockedAxiosGet = jest.fn();
jest.mock("axios", () => ({
  get: (...args: any[]) => mockedAxiosGet(...args),
  put: (...args: any[]) => mockedAxiosPut(...args),
}));

// Mock embedding provider. `getDimension()` is the source of truth for the
// `dimension` field exposed in /query and /reembed responses.
const mockEmbed = jest.fn();
const mockGetDimension = jest.fn();
const mockGetModelName = jest.fn();
jest.mock("../services/embeddings", () => ({
  getEmbeddingProvider: jest.fn(),
  // Phase 216 (D-02): the metering capture's config getter — null = local/env
  // arm (no usage payload in the completion notify these tests assert).
  getLastEmbeddingConfig: jest.fn(() => null),
}));

// Mock vector store. `search` returns VectorSearchResult[]; `deleteByDocumentId`
// and `addDocuments` are used by the reembed endpoint.
const mockSearch = jest.fn();
const mockDeleteByDocumentId = jest.fn();
const mockAddDocuments = jest.fn();
const mockGetByDocumentId = jest.fn();
jest.mock("../services/vectorStore", () => ({
  getVectorStore: jest.fn(),
}));

// 260830-ur9: mock the parser so POST /api/ingest runs without real files.
const mockParseFile = jest.fn();
jest.mock("../services/parser", () => ({
  parseFile: (...args: any[]) => mockParseFile(...args),
  parseYoutubeUrl: jest.fn(),
}));
const mockChunkText = jest.fn();
jest.mock("../services/chunker", () => ({
  chunkText: (...args: any[]) => mockChunkText(...args),
}));

import express from "express";
import cors from "cors";
import type { Server } from "http";
import ingestRoutes from "../routes/ingest";
import { getEmbeddingProvider } from "../services/embeddings";
import { parseYoutubeUrl } from "../services/parser";
import { getVectorStore } from "../services/vectorStore";
import { logger } from "../utils/logger";

const mockedGetEmbeddingProvider = getEmbeddingProvider as unknown as jest.Mock;
const mockedGetVectorStore = getVectorStore as unknown as jest.Mock;

const TEST_SECRET = "test-secret-for-unit-tests";

function startApp(): Promise<{ server: Server; base: string }> {
  return new Promise((resolve) => {
    const app = express();
    // S-251-02 / S-251-03 (Phase 252): mirror the production bootstrap —
    // non-reflecting CORS and NO application-level body parser. The parsers
    // live on the routes, after `requireCollectorSecret`; a global parser here
    // would mask exactly the ordering defect the new assertions pin.
    app.use(cors({ origin: false }));
    app.use("/api", ingestRoutes);
    const server = app.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

function stopApp(server: Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function setupEmbeddingProvider(dim = 384, model = "Xenova/all-MiniLM-L6-v2") {
  mockEmbed.mockReset();
  mockGetDimension.mockReset();
  mockGetModelName.mockReset();
  mockGetDimension.mockReturnValue(dim);
  mockGetModelName.mockReturnValue(model);
  // Phase 216 (D-02): EmbedCallResult shape — { embeddings, usage? } (the
  // metering arm; local mocks omit usage — never metered).
  mockEmbed.mockImplementation(async (texts: string[]) => ({
    embeddings: texts.map(() => new Array(dim).fill(0.1)),
  }));
  mockedGetEmbeddingProvider.mockResolvedValue({
    embed: mockEmbed,
    getDimension: mockGetDimension,
    getModelName: mockGetModelName,
  });
}

function setupVectorStore(searchResults: unknown[] = []) {
  mockSearch.mockReset();
  mockDeleteByDocumentId.mockReset();
  mockAddDocuments.mockReset();
  mockGetByDocumentId.mockReset();
  mockSearch.mockResolvedValue(searchResults);
  mockDeleteByDocumentId.mockResolvedValue(undefined);
  mockAddDocuments.mockResolvedValue(undefined);
  mockGetByDocumentId.mockResolvedValue([]);
  mockedGetVectorStore.mockResolvedValue({
    search: mockSearch,
    deleteByDocumentId: mockDeleteByDocumentId,
    addDocuments: mockAddDocuments,
    getByDocumentId: mockGetByDocumentId,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  // Default poll arm: GET fails (network error) → isDocumentCancelled is
  // fail-open false — existing suites proceed unchanged.
  mockedAxiosGet.mockRejectedValue(new Error("test: no server available"));
  mockedAxiosPut.mockResolvedValue({ status: 200 });
  setupEmbeddingProvider();
  setupVectorStore();
});

describe("/api/ingest/query dimension exposure (W3/SC-5)", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  it("response body includes a numeric `dimension` field", async () => {
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ query: "hello", workspaceId: "ws-1" }),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(typeof body.dimension).toBe("number");
    expect(body.dimension).toBeGreaterThan(0);
  });

  it("`dimension` equals embeddingProvider.getDimension() for the configured model (384)", async () => {
    setupEmbeddingProvider(384, "Xenova/all-MiniLM-L6-v2");
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ query: "hello", workspaceId: "ws-1" }),
    });
    const body: any = await res.json();
    expect(body.dimension).toBe(384);
    expect(mockGetDimension).toHaveBeenCalled();
  });

  it("`dimension` is present even when vectorStore returns empty results", async () => {
    setupVectorStore([]); // empty results (table not found / no matches)
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ query: "hello", workspaceId: "ws-1" }),
    });
    const body: any = await res.json();
    expect(body.results).toEqual([]);
    expect(typeof body.dimension).toBe("number");
    expect(body.dimension).toBe(384);
  });

  // quick 261027-kfn: the collector's read routes now require the shared
  // secret. The middleware runs before the handler, so an unauthenticated
  // request never reaches the embedding provider or the vector store — the
  // expensive path is unreachable without the secret.
  it("returns 401 for a missing X-Collector-Secret and never touches the embedding provider or vector store", async () => {
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "hello", workspaceId: "ws-1" }),
    });
    expect(res.status).toBe(401);
    const body: any = await res.json();
    expect(body.error).toMatch(/collector secret/i);
    expect(mockedGetEmbeddingProvider).not.toHaveBeenCalled();
    expect(mockSearch).not.toHaveBeenCalled();
  });

  it("returns 401 for a wrong X-Collector-Secret and never touches the embedding provider or vector store", async () => {
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": "not-the-secret" },
      body: JSON.stringify({ query: "hello", workspaceId: "ws-1" }),
    });
    expect(res.status).toBe(401);
    const body: any = await res.json();
    expect(body.error).toMatch(/collector secret/i);
    expect(mockedGetEmbeddingProvider).not.toHaveBeenCalled();
    expect(mockSearch).not.toHaveBeenCalled();
  });
});

describe("POST /api/ingest/reembed (W4/D-06)", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  const DOC_ID = "11111111-1111-4111-8111-111111111111";
  const validBody = {
    documentId: DOC_ID,
    workspaceId: "ws-1",
    chunks: [{ chunkIndex: 0, chunkText: "hello world" }],
    embeddingModel: "Xenova/all-MiniLM-L6-v2",
  };

  it("200 with { documentId, chunkCount, embeddingModel, dimension } for a valid body", async () => {
    const res = await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify(validBody),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.documentId).toBe(DOC_ID);
    expect(body.chunkCount).toBe(1);
    expect(body.embeddingModel).toBe("Xenova/all-MiniLM-L6-v2");
    expect(body.dimension).toBe(384);
  });

  it("calls deleteByDocumentId BEFORE addDocuments (idempotency order)", async () => {
    const callOrder: string[] = [];
    mockDeleteByDocumentId.mockReset();
    mockAddDocuments.mockReset();
    mockDeleteByDocumentId.mockImplementation(async () => {
      callOrder.push("delete");
      return undefined;
    });
    mockAddDocuments.mockImplementation(async () => {
      callOrder.push("add");
      return undefined;
    });
    mockedGetVectorStore.mockResolvedValue({
      search: mockSearch,
      deleteByDocumentId: mockDeleteByDocumentId,
      addDocuments: mockAddDocuments,
      getByDocumentId: mockGetByDocumentId,
    });

    const res = await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify(validBody),
    });
    expect(res.status).toBe(200);
    expect(callOrder).toEqual(["delete", "add"]);
  });

  it("new vectors use shared chunk id `${documentId}-${chunkIndex}`", async () => {
    mockAddDocuments.mockReset();
    mockAddDocuments.mockImplementation(async (_table: string, docs: any[]) => {
      expect(docs[0].id).toBe(`${DOC_ID}-0`);
      return undefined;
    });
    mockedGetVectorStore.mockResolvedValue({
      search: mockSearch,
      deleteByDocumentId: mockDeleteByDocumentId,
      addDocuments: mockAddDocuments,
      getByDocumentId: mockGetByDocumentId,
    });

    const res = await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        ...validBody,
        chunks: [
          { chunkIndex: 0, chunkText: "first chunk" },
          { chunkIndex: 2, chunkText: "third chunk" },
        ],
      }),
    });
    expect(res.status).toBe(200);
    expect(mockAddDocuments).toHaveBeenCalledTimes(1);
    const passedDocs = (mockAddDocuments as jest.Mock).mock.calls[0][1] as any[];
    expect(passedDocs[0].id).toBe(`${DOC_ID}-0`);
    expect(passedDocs[1].id).toBe(`${DOC_ID}-2`);
  });

  it("400 when body is missing documentId", async () => {
    const { documentId: _omit, ...noDocId } = validBody;
    const res = await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify(noDocId),
    });
    expect(res.status).toBe(400);
    const body: any = await res.json();
    expect(body.error).toMatch(/invalid reembed request/i);
  });

  it("200 with chunkCount: 0 for empty chunks (no-op idempotent)", async () => {
    const res = await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ ...validBody, chunks: [] }),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.chunkCount).toBe(0);
    expect(body.documentId).toBe(DOC_ID);
    // deleteByDocumentId must NOT be called for a no-op (nothing to delete/rewrite)
    expect(mockDeleteByDocumentId).not.toHaveBeenCalled();
    expect(mockAddDocuments).not.toHaveBeenCalled();
  });

  it("401 when X-Collector-Secret header is missing (auth boundary)", async () => {
    const res = await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validBody),
    });
    expect(res.status).toBe(401);
    const body: any = await res.json();
    expect(body.error).toMatch(/collector secret/i);
  });
});

// 260830-ur9 — metadata stamping: /ingest stamps documentType +
// documentCreatedAt (+Ms) into every chunk's VectorMetadata; /ingest/query
// passes filters into the provider filter object; /ingest/reembed re-stamps
// when the body carries documentType/documentCreatedAt.
describe("metadata stamping + query filters (260830-ur9)", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  const DOC_ID = "22222222-2222-4222-8222-222222222222";

  function setupStampingMocks() {
    mockParseFile.mockResolvedValue({ text: "hello world", metadata: {} });
    mockChunkText.mockImplementation(async (text: string, docId: string) => [
      { text: "chunk0", metadata: { paragraph: 0, charStart: 0, charEnd: 6 } },
      { text: "chunk1", metadata: { paragraph: 1, charStart: 6, charEnd: 11 } },
    ]);
    setupEmbeddingProvider();
    setupVectorStore();
    mockAddDocuments.mockResolvedValue(undefined);
  }

  it("/ingest stamps documentType + documentCreatedAt + documentCreatedAtMs into every chunk's metadata", async () => {
    setupStampingMocks();
    const before = Date.now();

    // Build a multipart form body (mirrors the server's upload path).
    const form = new FormData();
    form.append("file", new Blob(["hello world"], { type: "text/markdown" }), "notes.md");
    form.append("documentId", DOC_ID);
    form.append("workspaceId", "ws-1");
    form.append("embeddingModel", "Xenova/all-MiniLM-L6-v2");
    form.append("docType", "md");

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: form,
    });
    expect(res.status).toBe(200);
    expect(mockAddDocuments).toHaveBeenCalledTimes(1);

    const after = Date.now();
    const passedDocs = mockAddDocuments.mock.calls[0][1] as any[];
    expect(passedDocs).toHaveLength(2);
    for (const doc of passedDocs) {
      expect(doc.metadata.documentType).toBe("md");
      // documentCreatedAt is a full ISO string within the request window.
      expect(typeof doc.metadata.documentCreatedAt).toBe("string");
      expect(new Date(doc.metadata.documentCreatedAt).toISOString()).toBe(doc.metadata.documentCreatedAt);
      const stamped = new Date(doc.metadata.documentCreatedAt).getTime();
      expect(stamped).toBeGreaterThanOrEqual(before);
      expect(stamped).toBeLessThanOrEqual(after);
      // documentCreatedAtMs matches documentCreatedAt (epoch ms).
      expect(doc.metadata.documentCreatedAtMs).toBe(stamped);
    }
  });

  it("/ingest/query with filters passes documentTypes/dateFrom/dateTo into the provider filter object", async () => {
    setupStampingMocks();
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        query: "hello",
        workspaceId: "ws-1",
        filters: { documentTypes: ["pdf", "md"], dateFrom: "2025-01-15T00:00:00.000Z", dateTo: "2025-06-01T23:59:59.999Z" },
      }),
    });
    expect(res.status).toBe(200);

    const filter = mockSearch.mock.calls[0][3];
    expect(filter.workspaceId).toBe("ws-1");
    expect(filter.documentTypes).toEqual(["pdf", "md"]);
    expect(filter.dateFrom).toBe("2025-01-15T00:00:00.000Z");
    expect(filter.dateTo).toBe("2025-06-01T23:59:59.999Z");
  });

  it("/ingest/query without filters keeps the provider filter object exactly { workspaceId } (byte-identical)", async () => {
    setupStampingMocks();
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ query: "hello", workspaceId: "ws-1" }),
    });
    expect(res.status).toBe(200);

    const filter = mockSearch.mock.calls[0][3];
    expect(filter).toEqual({ workspaceId: "ws-1" });
    expect(Object.keys(filter)).toEqual(["workspaceId"]);
    expect(filter).not.toHaveProperty("documentIds");
  });

  // ─── Phase 278 (RBAC-04, D-10): documentIds allowlist forwarding ─────────

  it("/ingest/query forwards a non-empty documentIds allowlist into the provider filter and logs a content-free outcome", async () => {
    setupStampingMocks();
    const debugSpy = jest.spyOn(logger, "debug").mockImplementation((() => logger) as never);
    mockSearch.mockResolvedValue([
      {
        id: "chunk-1",
        score: 0.9,
        metadata: { documentId: "doc-a", workspaceId: "ws-1" },
        text: "TOP_SECRET_CHUNK_TEXT",
      },
    ]);

    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        query: "TOP_SECRET_QUERY_TEXT",
        workspaceId: "ws-1",
        filters: { documentIds: ["doc-a", "doc-b"] },
      }),
    });
    expect(res.status).toBe(200);

    const filter = mockSearch.mock.calls[0][3];
    expect(filter.workspaceId).toBe("ws-1");
    expect(filter.documentIds).toEqual(["doc-a", "doc-b"]);

    const logCall = debugSpy.mock.calls.find((c: any[]) => c[0] === "Collector retrieval filter") as any[] | undefined;
    expect(logCall).toBeDefined();
    const meta = logCall![1] as any;
    expect(typeof meta.provider).toBe("string");
    expect(meta.filterPresent).toBe(true);
    expect(meta.filterEmpty).toBe(false);
    expect(meta.fallbackUsed).toBe(false);
    expect(meta.resultCount).toBe(1);
    expect(typeof meta.durationMs).toBe("number");
    // Never logs query text or chunk text.
    const serialized = JSON.stringify(logCall);
    expect(serialized).not.toContain("TOP_SECRET_CHUNK_TEXT");
    expect(serialized).not.toContain("TOP_SECRET_QUERY_TEXT");
    debugSpy.mockRestore();
  });

  it("/ingest/query with documentIds [] returns zero results with zero embed and zero search calls (fail-closed)", async () => {
    setupStampingMocks();
    const debugSpy = jest.spyOn(logger, "debug").mockImplementation((() => logger) as never);
    mockEmbed.mockClear();

    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        query: "hello",
        workspaceId: "ws-1",
        filters: { documentIds: [] },
      }),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body).toEqual({ results: [], dimension: 384 });
    expect(mockEmbed).not.toHaveBeenCalled();
    expect(mockSearch).not.toHaveBeenCalled();

    const logCall = debugSpy.mock.calls.find((c: any[]) => c[0] === "Collector retrieval filter") as any[] | undefined;
    expect(logCall).toBeDefined();
    const meta = logCall![1] as any;
    expect(typeof meta.provider).toBe("string");
    expect(meta.filterPresent).toBe(true);
    expect(meta.filterEmpty).toBe(true);
    expect(meta.fallbackUsed).toBe(false);
    expect(meta.resultCount).toBe(0);
    expect(typeof meta.durationMs).toBe("number");
    debugSpy.mockRestore();
  });

  it("/ingest/query rejects an invalid documentIds element with 400", async () => {
    setupStampingMocks();
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        query: "hello",
        workspaceId: "ws-1",
        filters: { documentIds: ["not a valid id!"] },
      }),
    });
    expect(res.status).toBe(400);
    expect(mockSearch).not.toHaveBeenCalled();
  });

  it("/ingest/query still requires workspaceId when documentIds is supplied", async () => {
    setupStampingMocks();
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        query: "hello",
        filters: { documentIds: ["doc-a"] },
      }),
    });
    expect(res.status).toBe(400);
    expect(mockSearch).not.toHaveBeenCalled();
  });

  it("/reembed re-stamps documentType/documentCreatedAt(+Ms) when the body provides them; omits fields when absent", async () => {
    setupStampingMocks();

    // With stamp fields: re-stamped on all chunks, Ms derived from documentCreatedAt.
    await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        documentId: DOC_ID,
        workspaceId: "ws-1",
        documentType: "pdf",
        documentCreatedAt: "2025-03-10T08:00:00.000Z",
        chunks: [{ chunkIndex: 0, chunkText: "hello world" }],
        embeddingModel: "Xenova/all-MiniLM-L6-v2",
      }),
    });
    let passedDocs = mockAddDocuments.mock.calls[0][1] as any[];
    expect(passedDocs[0].metadata.documentType).toBe("pdf");
    expect(passedDocs[0].metadata.documentCreatedAt).toBe("2025-03-10T08:00:00.000Z");
    expect(passedDocs[0].metadata.documentCreatedAtMs).toBe(new Date("2025-03-10T08:00:00.000Z").getTime());

    // Without stamp fields: current metadata shape (fields omitted entirely).
    mockAddDocuments.mockClear();
    await fetch(`${base}/api/ingest/reembed`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        documentId: DOC_ID,
        workspaceId: "ws-1",
        chunks: [{ chunkIndex: 0, chunkText: "hello world" }],
        embeddingModel: "Xenova/all-MiniLM-L6-v2",
      }),
    });
    passedDocs = mockAddDocuments.mock.calls[0][1] as any[];
    expect(passedDocs[0].metadata).not.toHaveProperty("documentType");
    expect(passedDocs[0].metadata).not.toHaveProperty("documentCreatedAt");
    expect(passedDocs[0].metadata).not.toHaveProperty("documentCreatedAtMs");
  });
});
// quick 260918-p3h — progress reporting + cooperative cancellation in the
// ingest pipeline (D-2, D-3 collector leg).
//
// Contract under test:
//   (a) cancelled-at-first-check → responds {status:"cancelled"}, embed
//       never called, NO "failed" notify.
//   (b) cancelled mid-embed-slice → no addDocuments, cancelled response.
//   (c) happy path → progress notifies observed in order 25→40→…→95
//       (monotonically non-decreasing), completion notify unchanged.
//   (d) poll endpoint unreachable → ingest proceeds normally (fail-open pin).
//   (e) after-add cancellation triggers the purge call (deleteByDocumentId).
describe("quick 260918-p3h — ingest progress + cooperative cancellation", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  const DOC_ID = "33333333-3333-4333-8333-333333333333";

  function setupHappyMocks(chunkCount = 2) {
    mockParseFile.mockResolvedValue({ text: "hello world", metadata: {} });
    mockChunkText.mockImplementation(async () =>
      Array.from({ length: chunkCount }, (_, i) => ({
        text: `chunk${i}`,
        metadata: { paragraph: i, charStart: 0, charEnd: 5 },
      })),
    );
    setupEmbeddingProvider();
    setupVectorStore();
    mockAddDocuments.mockResolvedValue(undefined);
    mockDeleteByDocumentId.mockResolvedValue(undefined);
  }

  function makeForm(dispatchId?: string) {
    const form = new FormData();
    form.append("file", new Blob(["hello world"], { type: "text/markdown" }), "notes.md");
    form.append("documentId", DOC_ID);
    form.append("workspaceId", "ws-1");
    form.append("embeddingModel", "Xenova/all-MiniLM-L6-v2");
    form.append("docType", "md");
    if (dispatchId !== undefined) form.append("dispatchId", dispatchId);
    return form;
  }

  it("(a) cancelled before parse → 200 {status:'cancelled'}, embed never called, NO failed notify", async () => {
    setupHappyMocks();
    // Every poll reports cancelled.
    mockedAxiosGet.mockResolvedValue({ data: { status: "cancelled", progress: 0 } });

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: makeForm(),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("cancelled");
    expect(body.documentId).toBe(DOC_ID);

    // No work happened past the first boundary.
    expect(mockEmbed).not.toHaveBeenCalled();
    expect(mockAddDocuments).not.toHaveBeenCalled();

    // NO failed notify overwrote the user's cancelled status.
    const failedNotifies = mockedAxiosPut.mock.calls.filter(
      (c: any[]) => c[1]?.status === "failed",
    );
    expect(failedNotifies).toHaveLength(0);
  });

  it("(b) cancelled mid-embed-slice → no addDocuments, cancelled response", async () => {
    setupHappyMocks(2);
    // Poll sequence for a 2-chunk doc: pre-parse(1), post-parse(2),
    // post-chunk(3) → not cancelled; the first embed-slice check (4th poll)
    // → cancelled → embed must have been STARTED? No — the check runs BEFORE
    // embed(slice) throws before any embed call. So the pin here is: no
    // addDocuments, cancelled response, and the cancelled throw came from
    // the slice boundary (parse/chunk progress notifies already happened).
    let pollCount = 0;
    mockedAxiosGet.mockImplementation(async () => {
      pollCount++;
      if (pollCount <= 3) return { data: { status: "processing", progress: 0 } };
      return { data: { status: "cancelled", progress: 50 } };
    });

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: makeForm(),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("cancelled");

    // Storage never happened (the slice check threw before embed ran).
    expect(mockEmbed).not.toHaveBeenCalled();
    expect(mockAddDocuments).not.toHaveBeenCalled();

    // NO failed notify.
    const failedNotifies = mockedAxiosPut.mock.calls.filter(
      (c: any[]) => c[1]?.status === "failed",
    );
    expect(failedNotifies).toHaveLength(0);
  });

  it("(c) happy path → progress notifies 25→40→…→95 monotonically non-decreasing + completion notify unchanged", async () => {
    // 130 chunks → 3 embed slices (64+64+2) → per-slice progress between
    // 40 and 90 is observable.
    setupHappyMocks(130);
    mockedAxiosGet.mockResolvedValue({ data: { status: "processing", progress: 0 } });

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: makeForm(),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("processed");

    const progressArgs = mockedAxiosPut.mock.calls
      .map((c: any[]) => c[1]?.progress)
      .filter((p: any) => typeof p === "number");
    expect(progressArgs.length).toBeGreaterThanOrEqual(4);
    // Boundary pins: 25 after parse, 40 after chunk, 95 after store.
    expect(progressArgs[0]).toBe(25);
    expect(progressArgs[1]).toBe(40);
    expect(progressArgs[progressArgs.length - 1]).toBe(95);
    // Monotonically non-decreasing.
    for (let i = 1; i < progressArgs.length; i++) {
      expect(progressArgs[i]!).toBeGreaterThanOrEqual(progressArgs[i - 1]!);
    }

    // Terminal completion notify unchanged (status completed, chunkCount).
    const completion = mockedAxiosPut.mock.calls.find(
      (c: any[]) => c[1]?.status === "completed",
    );
    expect(completion).toBeDefined();
    expect(completion![1].chunkCount).toBe(130);
  });

  it("(d) poll endpoint unreachable → ingest proceeds normally (fail-open pin)", async () => {
    setupHappyMocks();
    // Every poll errors (axios.get rejects) — the default beforeEach arm.
    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: makeForm(),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("processed");
    expect(mockAddDocuments).toHaveBeenCalledTimes(1);
  });

  it("(f) MONEY-07: a valid UUID dispatchId on the ingest form is echoed on the terminal completed notify only", async () => {
    setupHappyMocks();
    mockedAxiosGet.mockResolvedValue({ data: { status: "processing", progress: 0 } });
    const dispatchId = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: makeForm(dispatchId),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("processed");

    const completion = mockedAxiosPut.mock.calls.find(
      (c: any[]) => c[1]?.status === "completed",
    );
    expect(completion).toBeDefined();
    expect(completion![1].dispatchId).toBe(dispatchId);

    // Processing notifies keep their current shape (no dispatchId).
    const processing = mockedAxiosPut.mock.calls.filter(
      (c: any[]) => c[1]?.status === "processing",
    );
    expect(processing.length).toBeGreaterThan(0);
    for (const call of processing) {
      expect(call[1]).not.toHaveProperty("dispatchId");
    }
  });

  it("(g) MONEY-07: without a dispatchId the terminal completed notify body has no dispatchId key", async () => {
    setupHappyMocks();
    mockedAxiosGet.mockResolvedValue({ data: { status: "processing", progress: 0 } });

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: makeForm(),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("processed");

    const completion = mockedAxiosPut.mock.calls.find(
      (c: any[]) => c[1]?.status === "completed",
    );
    expect(completion).toBeDefined();
    expect(completion![1]).not.toHaveProperty("dispatchId");
  });

  it("(e) after-add cancellation triggers the purge call (deleteByDocumentId)", async () => {
    setupHappyMocks();
    // Poll sequence for a 2-chunk doc: pre-parse(1), post-parse(2),
    // post-chunk(3), first-slice check(4) → all not cancelled; the post-add
    // poll (5th) → cancelled.
    mockedAxiosGet.mockImplementation(async () => {
      const callIndex = mockedAxiosGet.mock.calls.length;
      if (callIndex <= 4) return { data: { status: "processing", progress: 0 } };
      return { data: { status: "cancelled", progress: 90 } };
    });

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: makeForm(),
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.status).toBe("cancelled");

    // addDocuments ran, then the purge deleted the just-written vectors.
    expect(mockAddDocuments).toHaveBeenCalledTimes(1);
    expect(mockDeleteByDocumentId).toHaveBeenCalledTimes(1);
    const deletedDocId = mockDeleteByDocumentId.mock.calls[0][1] as string;
    expect(deletedDocId).toBe(DOC_ID);
  });
});

// =========================================================================
// Phase 211 (DOCS-01, D-09) — documentName pass-through at the /ingest
// citation stamp: the server-sent field IS the row's display name (seam
// re-validated, no re-sanitization); callers that do not send the field
// keep the byte-identical sanitizeFileName(originalname) fallback
// (quick 260808-vzm).
// =========================================================================
describe("Phase 211 (DOCS-01, D-09) — documentName pass-through + fallback", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  function setupNamingMocks() {
    mockParseFile.mockResolvedValue({ text: "hello world", metadata: {} });
    mockChunkText.mockImplementation(async (text: string, docId: string) => [
      { text: "chunk0", metadata: { paragraph: 0, charStart: 0, charEnd: 6 } },
    ]);
    setupEmbeddingProvider();
    setupVectorStore();
    mockAddDocuments.mockResolvedValue(undefined);
  }

  it("stamps documentName from the server-sent field verbatim (seam re-validation, no re-sanitization)", async () => {
    setupNamingMocks();

    const form = new FormData();
    form.append("file", new Blob(["hello world"], { type: "text/markdown" }), "notes.md");
    form.append("documentId", "22222222-2222-4222-8222-222222222222");
    form.append("workspaceId", "ws-1");
    form.append("embeddingModel", "Xenova/all-MiniLM-L6-v2");
    form.append("docType", "md");
    // Phase 211 (D-09): the row's exact display name.
    form.append("documentName", "Bilancio 2024.pdf");

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: form,
    });
    expect(res.status).toBe(200);
    expect(mockAddDocuments).toHaveBeenCalledTimes(1);

    const passedDocs = mockAddDocuments.mock.calls[0][1] as any[];
    for (const doc of passedDocs) {
      expect(doc.metadata.documentName).toBe("Bilancio 2024.pdf");
    }
  });

  it("stamps documentName from the server-sent field with control chars neutralized by the seam (T-211-02)", async () => {
    setupNamingMocks();

    const form = new FormData();
    form.append("file", new Blob(["hello world"], { type: "text/markdown" }), "notes.md");
    form.append("documentId", "22222222-2222-4222-8222-222222222222");
    form.append("workspaceId", "ws-1");
    form.append("embeddingModel", "Xenova/all-MiniLM-L6-v2");
    form.append("docType", "md");
    form.append("documentName", "Rapporto\nFinale.pdf");

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: form,
    });
    expect(res.status).toBe(200);

    const passedDocs = mockAddDocuments.mock.calls[0][1] as any[];
    for (const doc of passedDocs) {
      // seam re-validation: control chars → single space, single line.
      expect(doc.metadata.documentName).toBe("Rapporto Finale.pdf");
      expect((doc.metadata.documentName as string).includes("\n")).toBe(false);
    }
  });

  it("falls back to sanitizeFileName(originalname) when the field is absent (legacy byte-identical)", async () => {
    setupNamingMocks();

    const form = new FormData();
    form.append("file", new Blob(["hello world"], { type: "text/plain" }), "My Report (final).txt");
    form.append("documentId", "22222222-2222-4222-8222-222222222222");
    form.append("workspaceId", "ws-1");
    form.append("embeddingModel", "Xenova/all-MiniLM-L6-v2");
    form.append("docType", "txt");
    // NO documentName field — the legacy caller shape.

    const res = await fetch(`${base}/api/ingest`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET },
      body: form,
    });
    expect(res.status).toBe(200);

    const passedDocs = mockAddDocuments.mock.calls[0][1] as any[];
    for (const doc of passedDocs) {
      expect(doc.metadata.documentName).toBe("My-Report-final.txt");
    }
  });
});

// =========================================================================
// Phase 211 (DOCS-02, D-06) — the dormant /ingest/youtube arm stamps its
// citation name through the seam: transcript-derived (first sentence /
// truncation), never the legacy literal. Naming contract ONLY — no new
// server route/UI/dispatch (repo keeps zero server callers).
// =========================================================================
describe("Phase 211 (DOCS-02, D-06) — /ingest/youtube transcript-derived documentName", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  const mockedParseYoutubeUrl = parseYoutubeUrl as unknown as jest.Mock;

  function setupYoutubeMocks() {
    mockParseFile.mockResolvedValue({ text: "", metadata: {} });
    mockChunkText.mockImplementation(async (text: string, docId: string) => [
      { text: "chunk0", metadata: { paragraph: 0, charStart: 0, charEnd: 6 } },
    ]);
    setupEmbeddingProvider();
    setupVectorStore();
    mockAddDocuments.mockResolvedValue(undefined);
  }

  it("stamps documentName from the transcript text (first sentence) — never the legacy literal", async () => {
    setupYoutubeMocks();
    mockedParseYoutubeUrl.mockResolvedValue({
      text: "Benvenuti al corso di fisica quantistica. Oggi parliamo dei qubit.",
      metadata: { youtubeVideoId: "abc123" },
    });

    const res = await fetch(`${base}/api/ingest/youtube`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET, "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://youtube.com/watch?v=abc123",
        documentId: "33333333-3333-4333-8333-333333333333",
        workspaceId: "ws-1",
        workspaceName: "Test Workspace",
        embeddingModel: "Xenova/all-MiniLM-L6-v2",
      }),
    });
    expect(res.status).toBe(200);
    expect(mockAddDocuments).toHaveBeenCalledTimes(1);

    const passedDocs = mockAddDocuments.mock.calls[0][1] as any[];
    for (const doc of passedDocs) {
      expect(doc.metadata.documentName).toBe("Benvenuti al corso di fisica quantistica.");
      expect((doc.metadata.documentName as string).match(/^YouTube: /)).toBeNull();
    }
  });

  it("422 no-transcript arm stays byte-identical (empty transcript → 422)", async () => {
    setupYoutubeMocks();
    mockedParseYoutubeUrl.mockResolvedValue({
      text: "   ",
      metadata: { youtubeVideoId: "abc123" },
    });

    const res = await fetch(`${base}/api/ingest/youtube`, {
      method: "POST",
      headers: { "X-Collector-Secret": TEST_SECRET, "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://youtube.com/watch?v=abc123",
        documentId: "33333333-3333-4333-8333-333333333333",
        workspaceId: "ws-1",
        workspaceName: "Test Workspace",
        embeddingModel: "Xenova/all-MiniLM-L6-v2",
      }),
    });
    expect(res.status).toBe(422);
    expect(mockAddDocuments).not.toHaveBeenCalled();
  });
});

// quick 261027-kfn: GET /ingest/chunks/:documentId was the third ungated read
// route and had no route test. The middleware now runs before the CR-01
// documentId validation, so the 400 arm below proves the gate passes first and
// the boundary validation still executes.
describe("GET /api/ingest/chunks/:documentId (quick 261027-kfn)", () => {
  let server: Server;
  let base: string;
  const DOC_ID = "11111111-1111-4111-8111-111111111111";

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  beforeEach(() => {
    mockGetByDocumentId.mockResolvedValue([
      { id: "c0", score: 1, text: "", metadata: { chunkIndex: 0, chunkText: "first", paragraph: 1, charStart: 0, charEnd: 5 } },
      { id: "c1", score: 1, text: "", metadata: { chunkIndex: 1, chunkText: "second", paragraph: 2, charStart: 6, charEnd: 13 } },
    ]);
  });

  it("returns the mapped chunks for a valid UUID + workspaceId when the secret is present", async () => {
    const res = await fetch(`${base}/api/ingest/chunks/${DOC_ID}?workspaceId=ws-1`, {
      headers: { "X-Collector-Secret": TEST_SECRET },
    });
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.documentId).toBe(DOC_ID);
    expect(body.chunkCount).toBe(2);
    expect(body.chunks).toEqual([
      { chunkIndex: 0, chunkText: "first", paragraph: 1, charStart: 0, charEnd: 5 },
      { chunkIndex: 1, chunkText: "second", paragraph: 2, charStart: 6, charEnd: 13 },
    ]);
  });

  it("returns 401 for a missing X-Collector-Secret without querying the vector store", async () => {
    const res = await fetch(`${base}/api/ingest/chunks/${DOC_ID}?workspaceId=ws-1`);
    expect(res.status).toBe(401);
    const body: any = await res.json();
    expect(body.error).toMatch(/collector secret/i);
    expect(mockGetByDocumentId).not.toHaveBeenCalled();
  });

  it("returns 401 for a wrong X-Collector-Secret without querying the vector store", async () => {
    const res = await fetch(`${base}/api/ingest/chunks/${DOC_ID}?workspaceId=ws-1`, {
      headers: { "X-Collector-Secret": "not-the-secret" },
    });
    expect(res.status).toBe(401);
    const body: any = await res.json();
    expect(body.error).toMatch(/collector secret/i);
    expect(mockGetByDocumentId).not.toHaveBeenCalled();
  });

  it("still rejects an invalid documentId with 400 once the secret has passed (CR-01 boundary intact)", async () => {
    const res = await fetch(`${base}/api/ingest/chunks/x'%20OR%20'1'='1?workspaceId=ws-1`, {
      headers: { "X-Collector-Secret": TEST_SECRET },
    });
    expect(res.status).toBe(400);
    const body: any = await res.json();
    expect(body.error).toMatch(/invalid documentid/i);
    expect(mockGetByDocumentId).not.toHaveBeenCalled();
  });
});

// S-251-02 / S-251-03 (Phase 252): the body parser runs only after the secret,
// and the CORS predicate reflects no origin. The over-limit body below is the
// discriminator: with a global parser it would be rejected as 413/500 before
// the secret check; with the per-route parser the secret answers 401 and the
// body is never read.
describe("S-251-02 / S-251-03 — per-route body parser and non-reflecting CORS", () => {
  let server: Server;
  let base: string;

  // 2.5 MB — above the 2 MB `/ingest/query` limit, far below the old global
  // 50 MB one, so this only fails if the parser precedes the secret.
  const OVERSIZE_BODY = JSON.stringify({
    query: "x".repeat(2.5 * 1024 * 1024),
    workspaceId: "global",
  });

  beforeAll(async () => {
    const handle = await startApp();
    server = handle.server;
    base = handle.base;
  });

  afterAll(async () => {
    await stopApp(server);
  });

  it("returns 401 (not 413) for an unauthenticated body over the route limit — the parser never runs", async () => {
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: OVERSIZE_BODY,
    });

    expect(res.status).toBe(401);
    const body: any = await res.json();
    expect(body.error).toMatch(/collector secret/i);
    // The handler (and therefore the body-consuming code path) was never reached.
    expect(mockSearch).not.toHaveBeenCalled();
    expect(mockEmbed).not.toHaveBeenCalled();
  });

  it("reads the body normally on the authenticated path (the parser is present, just ordered after the secret)", async () => {
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ query: "what is RAG?", workspaceId: "global" }),
    });

    expect(res.status).toBe(200);
    expect(mockSearch).toHaveBeenCalledTimes(1);
  });

  it("emits no CORS header for an arbitrary Origin", async () => {
    const res = await fetch(`${base}/api/health`, {
      headers: { Origin: "https://attacker.example" },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
  });
});
