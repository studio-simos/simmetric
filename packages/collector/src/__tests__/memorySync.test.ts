// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Audit fix — memory semantic index sync + reader/writer collection parity.
 *
 * Contract under test:
 *   (a) POST /api/ingest/memory/sync embeds every memory content and rebuilds
 *       the `user_memory_<userId>_<workspaceId>` collection (deleteByWorkspaceId
 *       then addDocuments) with the metadata the readers map (type, path,
 *       sensitivity, chunkText, documentId/workspaceId).
 *   (b) an empty memory set only clears the collection (no embed, no add).
 *   (c) POST /api/ingest/query with the same namespace targets the SAME
 *       collection name (buildCollectionName keeps `user_memory_` verbatim),
 *       so the recall hook / memory_search actually find what was written.
 */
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

jest.mock("axios", () => ({
  get: jest.fn(),
  put: jest.fn(),
  post: jest.fn(),
}));

const mockEmbed = jest.fn();
jest.mock("../services/embeddings", () => ({
  getEmbeddingProvider: jest.fn(),
  getLastEmbeddingConfig: jest.fn(() => null),
}));

const mockSearch = jest.fn();
const mockDeleteByDocumentId = jest.fn();
const mockDeleteByWorkspaceId = jest.fn();
const mockAddDocuments = jest.fn();
const mockGetByDocumentId = jest.fn();
jest.mock("../services/vectorStore", () => ({
  getVectorStore: jest.fn(),
}));

import express from "express";
import type { Server } from "http";
import ingestRoutes from "../routes/ingest";
import { getEmbeddingProvider } from "../services/embeddings";
import { getVectorStore } from "../services/vectorStore";

const mockedGetEmbeddingProvider = getEmbeddingProvider as unknown as jest.Mock;
const mockedGetVectorStore = getVectorStore as unknown as jest.Mock;

const TEST_SECRET = "test-secret-for-unit-tests";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const WS_ID = "22222222-2222-4222-8222-222222222222";
const MEM_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MEM_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const COLLECTION = `user_memory_${USER_ID}_${WS_ID}`;

function startApp(): Promise<{ server: Server; base: string }> {
  return new Promise((resolve) => {
    const app = express();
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

beforeEach(() => {
  jest.clearAllMocks();
  mockEmbed.mockReset();
  mockEmbed.mockImplementation(async (texts: string[]) => ({
    embeddings: texts.map(() => new Array(4).fill(0.1)),
  }));
  mockedGetEmbeddingProvider.mockResolvedValue({
    embed: mockEmbed,
    getDimension: () => 4,
    getModelName: () => "test-model",
  });
  mockSearch.mockReset().mockResolvedValue([]);
  mockDeleteByDocumentId.mockReset().mockResolvedValue(undefined);
  mockDeleteByWorkspaceId.mockReset().mockResolvedValue(undefined);
  mockAddDocuments.mockReset().mockResolvedValue(undefined);
  mockGetByDocumentId.mockReset().mockResolvedValue([]);
  mockedGetVectorStore.mockResolvedValue({
    search: mockSearch,
    deleteByDocumentId: mockDeleteByDocumentId,
    deleteByWorkspaceId: mockDeleteByWorkspaceId,
    addDocuments: mockAddDocuments,
    getByDocumentId: mockGetByDocumentId,
  });
});

function syncUrl(): string {
  return `${base}/api/ingest/memory/sync`;
}

describe("POST /api/ingest/memory/sync", () => {
  it("(a) embeds contents and rebuilds the user_memory collection with reader metadata", async () => {
    const res = await fetch(syncUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({
        userId: USER_ID,
        workspaceId: WS_ID,
        memories: [
          { id: MEM_A, type: "user", path: "preferences.theme", content: "prefers dark mode", sensitivity: "low" },
          { id: MEM_B, type: "context", path: null, content: "works on project X", sensitivity: "medium" },
        ],
      }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "completed", indexed: 2 });

    expect(mockEmbed).toHaveBeenCalledWith(["prefers dark mode", "works on project X"]);
    expect(mockDeleteByWorkspaceId).toHaveBeenCalledWith(COLLECTION, COLLECTION);
    expect(mockAddDocuments).toHaveBeenCalledTimes(1);
    const [table, docs] = mockAddDocuments.mock.calls[0] as [string, any[]];
    expect(table).toBe(COLLECTION);
    expect(docs.map((d) => d.id)).toEqual([MEM_A, MEM_B]);
    expect(docs[0].metadata).toMatchObject({
      documentId: MEM_A,
      workspaceId: COLLECTION,
      chunkText: "prefers dark mode",
      type: "user",
      path: "preferences.theme",
      sensitivity: "low",
    });
    expect(docs[1].metadata).toMatchObject({
      documentId: MEM_B,
      workspaceId: COLLECTION,
      type: "context",
      path: null,
      sensitivity: "medium",
    });
  });

  it("(b) an empty memory set clears the collection without embedding or adding", async () => {
    const res = await fetch(syncUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ userId: USER_ID, workspaceId: WS_ID, memories: [] }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "completed", indexed: 0 });
    expect(mockDeleteByWorkspaceId).toHaveBeenCalledWith(COLLECTION, COLLECTION);
    expect(mockEmbed).not.toHaveBeenCalled();
    expect(mockAddDocuments).not.toHaveBeenCalled();
  });

  it("rejects an invalid body with 400", async () => {
    const res = await fetch(syncUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ userId: "not-a-uuid", workspaceId: WS_ID, memories: [] }),
    });

    expect(res.status).toBe(400);
    expect(mockDeleteByWorkspaceId).not.toHaveBeenCalled();
  });

  it("(c) the query endpoint targets the same collection name the sync writes", async () => {
    const res = await fetch(`${base}/api/ingest/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ query: "what do I prefer", workspaceId: COLLECTION }),
    });

    expect(res.status).toBe(200);
    expect(mockSearch).toHaveBeenCalledWith(
      COLLECTION,
      expect.any(Array),
      expect.any(Number),
      expect.objectContaining({ workspaceId: COLLECTION }),
    );
  });
});
