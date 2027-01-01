// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Audit fix — workspace rename moves the vector collection.
 *
 * `buildCollectionName(workspaceId, workspaceName)` embeds the sanitized
 * workspace name, so a rename used to orphan every vector written before it.
 * The server calls POST /api/ingest/workspace-rename with old/new names; the
 * collector resolves both through the SAME buildCollectionName the
 * ingest/query routes use and asks the provider to rename.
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

jest.mock("../services/embeddings", () => ({
  getEmbeddingProvider: jest.fn(),
  getLastEmbeddingConfig: jest.fn(() => null),
}));

const mockRenameTable = jest.fn();
jest.mock("../services/vectorStore", () => ({
  getVectorStore: jest.fn(async () => ({ renameTable: mockRenameTable })),
}));

import express from "express";
import type { Server } from "http";
import ingestRoutes from "../routes/ingest";

const TEST_SECRET = "test-secret-for-unit-tests";
const WS = "aaaaaaaa-1111-4111-8111-111111111111";

let server: Server;
let base: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    const app = express();
    app.use("/api", ingestRoutes);
    server = app.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      base = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  jest.clearAllMocks();
  mockRenameTable.mockReset().mockResolvedValue(undefined);
});

function renameUrl(): string {
  return `${base}/api/ingest/workspace-rename`;
}

describe("POST /api/ingest/workspace-rename", () => {
  it("calls renameTable with the old and new name-derived collection names", async () => {
    const res = await fetch(renameUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ workspaceId: WS, oldName: "Old Workspace", newName: "New Workspace" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "renamed",
      oldTable: "ws_old-workspace_aaaaaaaa",
      newTable: "ws_new-workspace_aaaaaaaa",
    });
    expect(mockRenameTable).toHaveBeenCalledWith(
      "ws_old-workspace_aaaaaaaa",
      "ws_new-workspace_aaaaaaaa",
    );
  });

  it("is a no-op when both names sanitize to the same collection name", async () => {
    const res = await fetch(renameUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ workspaceId: WS, oldName: "Team A", newName: "team-a" }),
    });

    expect(res.status).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe("unchanged");
    expect(mockRenameTable).not.toHaveBeenCalled();
  });

  it("rejects an invalid body with 400", async () => {
    const res = await fetch(renameUrl(), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Collector-Secret": TEST_SECRET },
      body: JSON.stringify({ workspaceId: "bad id!", oldName: "A", newName: "B" }),
    });

    expect(res.status).toBe(400);
    expect(mockRenameTable).not.toHaveBeenCalled();
  });
});
