// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * QdrantProvider search tests — missing collection must degrade to empty
 * results, not a fatal error. Mirrors LanceDBProvider behavior so a workspace
 * with no ingested documents does not trigger 3 wasted retries + a 500.
 */
const mockAxiosGet = jest.fn();
const mockAxiosPost = jest.fn();
const mockAxiosPut = jest.fn();
const mockAxiosDelete = jest.fn();
jest.mock("axios", () => ({
  get: (...args: any[]) => mockAxiosGet(...args),
  post: (...args: any[]) => mockAxiosPost(...args),
  put: (...args: any[]) => mockAxiosPut(...args),
  delete: (...args: any[]) => mockAxiosDelete(...args),
}));

// Mock env so the collector doesn't process.exit(1) on missing COLLECTOR_SECRET
// and getVectorStore falls back to the qdrant provider via env vars.
jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    COLLECTOR_PORT: 3210,
    COLLECTOR_URL: "http://localhost:3210",
    SERVER_URL: "http://localhost:3000",
    VECTOR_DB_PROVIDER: "qdrant",
    VECTOR_DB_URL: "http://localhost:6333",
    VECTOR_DB_API_KEY: "",
    EMBEDDING_PROVIDER: "local",
    EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
    OLLAMA_BASE_URL: "http://localhost:11434",
    STORAGE_PATH: "./storage",
    COLLECTOR_SECRET: "test-secret-for-unit-tests",
  })),
  clearEnvCache: jest.fn(),
}));

describe("QdrantProvider search on missing collection", () => {
  beforeEach(() => {
    jest.resetModules();
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
    // fetchVectorDbConfig calls axios.get — reject so we fall back to env config.
    mockAxiosGet.mockRejectedValue(new Error("test: no server available"));
  });

  it("returns [] when the collection does not exist (404)", async () => {
    // First (and only) POST /points/search → 404, collection absent.
    mockAxiosPost.mockRejectedValue({ response: { status: 404 } });

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();

    const results = await store.search("workspace_x", [0.1, 0.2, 0.3], 5, {
      workspaceId: "workspace_x",
    });

    expect(results).toEqual([]);
    // The 404 must NOT be retried — a missing collection won't appear on retry.
    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
  });

  it("propagates transient (non-404) errors after retries", async () => {
    // 500 is transient — withRetry will attempt it maxRetries+1 times before throwing.
    mockAxiosPost.mockRejectedValue({ response: { status: 500 } });

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();

    await expect(
      store.search("workspace_x", [0.1, 0.2, 0.3], 5, { workspaceId: "workspace_x" }),
    ).rejects.toThrow();

    // 1 initial + 3 retries = 4 attempts for a transient error.
    expect(mockAxiosPost).toHaveBeenCalledTimes(4);
  });
});

describe("LanceDB error-string probe", () => {
  // Captures the real error strings thrown by @lancedb/lancedb@0.31.0 for the
  // two race-relevant paths: openTable on a missing table, and createTable on
  // an already-existing table. The captured strings feed the isTableMissing /
  // isAlreadyExists predicates in LanceDBProvider.ensureTable (Task 2).
  //
  // If the native binding cannot be loaded in the test environment, both
  // tests skip and Task 2 falls back to generic substring matching
  // (includes("not found") / includes("already exists")).

  let tmpDir: string;

  beforeAll(() => {
    const os = require("os");
    const path = require("path");
    tmpDir = path.join(os.tmpdir(), "lancedb-probe-" + Date.now());
  });

  afterAll(() => {
    const fs = require("fs");
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });

  it("openTable on a nonexistent table throws a catchable error with inspectable properties", async () => {
    let connect: any;
    try {
      const lancedb = await import("@lancedb/lancedb");
      connect = lancedb.connect;
    } catch {
      console.log("openTable probe skipped: @lancedb/lancedb native binding unavailable");
      return; // skip — Task 2 falls back to generic substring matching
    }

    const db = await connect(tmpDir);
    let caught: any = null;
    try {
      await db.openTable("nonexistent_table");
    } catch (err: any) {
      caught = err;
    }

    expect(caught).not.toBeNull();
    // Log the real strings for Task 2 predicate construction.
    console.log("openTable not-found:", caught?.message, caught?.name, caught?.code);
    expect(typeof caught?.message).toBe("string");
    expect(caught.message.length).toBeGreaterThan(0);
  });

  it("createTable on an existing table throws a catchable error with inspectable properties", async () => {
    let connect: any;
    try {
      const lancedb = await import("@lancedb/lancedb");
      connect = lancedb.connect;
    } catch {
      console.log("createTable probe skipped: @lancedb/lancedb native binding unavailable");
      return; // skip — Task 2 falls back to generic substring matching
    }

    const db = await connect(tmpDir);
    // First create succeeds.
    await db.createTable("existing", [{ id: "1", vector: [0.1, 0.2] }]);

    let caught: any = null;
    try {
      // Second create races with the first → "already exists".
      await db.createTable("existing", [{ id: "2", vector: [0.3, 0.4] }]);
    } catch (err: any) {
      caught = err;
    }

    expect(caught).not.toBeNull();
    console.log("createTable already-exists:", caught?.message, caught?.name, caught?.code);
    expect(typeof caught?.message).toBe("string");
    expect(caught.message.length).toBeGreaterThan(0);
  });
});

describe("LanceDBProvider ensureTable", () => {
  // Tests the idempotent ensureTable path in LanceDBProvider.addDocuments.
  // Mirrors QdrantProvider.ensureCollection: openTable → on "not found" →
  // createTable → on "already exists" (409 race) → openTable + add. The loser
  // of a concurrent create race must NOT drop its records.
  //
  // Mocks @lancedb/lancedb (embedded library) — no real disk I/O. The probe
  // test above captured the real error strings; these tests use those strings
  // to verify the isTableMissing / isAlreadyExists predicates match correctly.

  let mockOpenTable: jest.Mock;
  let mockCreateTable: jest.Mock;
  let mockAdd: jest.Mock;
  let mockTable: { add: jest.Mock };

  beforeEach(() => {
    jest.resetModules();

    mockAdd = jest.fn().mockResolvedValue(undefined);
    mockTable = { add: mockAdd };
    mockOpenTable = jest.fn();
    mockCreateTable = jest.fn();

    jest.doMock("@lancedb/lancedb", () => ({
      connect: jest.fn().mockResolvedValue({
        openTable: mockOpenTable,
        createTable: mockCreateTable,
      }),
    }));

    // Env: force LanceDB provider, no server config fetch.
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "lancedb",
        VECTOR_DB_URL: "",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));

    // axios.get (fetchVectorDbConfig) → reject so we fall back to env.
    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
  });

  const importStore = async () => {
    const { getVectorStore } = await import("../services/vectorStore");
    return getVectorStore();
  };

  const sampleDocs = [
    {
      id: "00000000-0000-0000-0000-000000000001",
      values: [0.1, 0.2, 0.3],
      metadata: {
        documentId: "doc-1",
        workspaceId: "ws-1",
        documentName: "race.md",
        chunkIndex: 0,
        chunkText: "hello",
      },
    },
  ];

  it("happy path: table exists → openTable + add, no createTable", async () => {
    mockOpenTable.mockResolvedValue(mockTable);

    const store = await importStore();
    await store.addDocuments("ws_1", sampleDocs);

    expect(mockOpenTable).toHaveBeenCalledTimes(1);
    expect(mockCreateTable).not.toHaveBeenCalled();
    expect(mockAdd).toHaveBeenCalledTimes(1);
    // Records are not dropped — add receives the full record set.
    expect(mockAdd).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: sampleDocs[0]!.id, documentId: "doc-1" }),
      ]),
    );
  });

  it("table missing: openTable throws 'not found' → createTable → records added", async () => {
    // Real LanceDB error string captured by the probe test.
    mockOpenTable.mockRejectedValue(
      Object.assign(new Error("Table 'ws_1' was not found  Caused by: Dataset at path ... was not found"), {
        code: "GenericFailure",
      }),
    );
    mockCreateTable.mockResolvedValue(mockTable);

    const store = await importStore();
    await store.addDocuments("ws_1", sampleDocs);

    expect(mockOpenTable).toHaveBeenCalledTimes(1);
    expect(mockCreateTable).toHaveBeenCalledTimes(1);
    // createTable receives the records (first creator wins, records stored).
    expect(mockCreateTable).toHaveBeenCalledWith(
      "ws_1",
      expect.arrayContaining([expect.objectContaining({ id: sampleDocs[0]!.id })]),
    );
  });

  it("409 race: openTable 'not found' → createTable 'already exists' → openTable + add (records NOT dropped)", async () => {
    // The loser of a concurrent create race: openTable says missing, createTable
    // says already exists (another caller won), must fall back to openTable + add.
    mockOpenTable
      .mockRejectedValueOnce(
        Object.assign(new Error("Table 'ws_1' was not found  Caused by: Dataset ... was not found"), {
          code: "GenericFailure",
        }),
      )
      .mockResolvedValueOnce(mockTable); // second openTable succeeds
    mockCreateTable.mockRejectedValue(
      Object.assign(new Error("Table 'ws_1' already exists"), { code: "GenericFailure" }),
    );

    const store = await importStore();
    await store.addDocuments("ws_1", sampleDocs);

    // openTable called twice (first fails, second succeeds after 409).
    expect(mockOpenTable).toHaveBeenCalledTimes(2);
    expect(mockCreateTable).toHaveBeenCalledTimes(1);
    // CRITICAL: the loser's records are NOT dropped — add is called on the
    // fallback openTable handle.
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: sampleDocs[0]!.id })]),
    );
  });

  it("unrelated error: openTable throws non-'not found' → ensureTable re-throws (not masked)", async () => {
    const unrelated = Object.assign(new Error("Permission denied: cannot read table"), {
      code: "GenericFailure",
    });
    mockOpenTable.mockRejectedValue(unrelated);

    const store = await importStore();
    await expect(store.addDocuments("ws_1", sampleDocs)).rejects.toThrow(/Permission denied/);

    expect(mockCreateTable).not.toHaveBeenCalled();
    expect(mockAdd).not.toHaveBeenCalled();
  });
});

/**
 * 260830-ur9 — RAG metadata filter pre-filter tests.
 * Three describe blocks below (Qdrant must-clauses, LanceDB degrade).
 * Keep the existing suites untouched (byte-identity spot checks rely on
 * the original shapes).
 */
describe("QdrantProvider search metadata pre-filters (260830-ur9)", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "qdrant",
        VECTOR_DB_URL: "http://localhost:6333",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));
    jest.doMock("axios", () => ({
      get: (...args: any[]) => mockAxiosGet(...args),
      post: (...args: any[]) => mockAxiosPost(...args),
      put: (...args: any[]) => mockAxiosPut(...args),
    }));
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
    mockAxiosPut.mockReset();
    mockAxiosGet.mockRejectedValue(new Error("test: no server available"));
  });

  const importQdrantStore = async () => {
    const { getVectorStore } = await import("../services/vectorStore");
    return getVectorStore();
  };

  it("documentTypes -> one must clause with match.any", async () => {
    mockAxiosPost.mockResolvedValue({ data: { result: [] } });

    const store = await importQdrantStore();
    await store.search("ws_x", [0.1, 0.2, 0.3], 5, {
      workspaceId: "ws_x",
      documentTypes: ["pdf", "md"],
      dateFromMs: 1700000000000,
      dateToMs: 1735689600000,
    });

    expect(mockAxiosPost).toHaveBeenCalledTimes(1);
    const body = mockAxiosPost.mock.calls[0][1];
    const must = body.filter.must;
    expect(must).toContainEqual({ key: "workspaceId", match: { value: "ws_x" } });
    expect(must).toContainEqual({ key: "documentType", match: { any: ["pdf", "md"] } });
    // One numeric range clause covering both bounds.
    const rangeClauses = must.filter((c: any) => c.range !== undefined);
    expect(rangeClauses).toHaveLength(1);
    expect(rangeClauses[0].key).toBe("documentCreatedAtMs");
    expect(rangeClauses[0].range).toEqual({ gte: 1700000000000, lte: 1735689600000 });
  });

  it("dateFrom alone -> numeric range with only gte; dateTo alone -> only lte", async () => {
    mockAxiosPost.mockResolvedValue({ data: { result: [] } });

    const store = await importQdrantStore();
    await store.search("ws_x", [0.1, 0.2, 0.3], 5, {
      workspaceId: "ws_x",
      dateFromMs: 1700000000000,
    });

    let body = mockAxiosPost.mock.calls[0][1];
    expect(body.filter.must).toContainEqual({
      key: "documentCreatedAtMs",
      range: { gte: 1700000000000 },
    });

    mockAxiosPost.mockClear();
    await store.search("ws_x", [0.1, 0.2, 0.3], 5, {
      workspaceId: "ws_x",
      dateToMs: 1735689600000,
    });
    body = mockAxiosPost.mock.calls[0][1];
    expect(body.filter.must).toContainEqual({
      key: "documentCreatedAtMs",
      range: { lte: 1735689600000 },
    });
  });

  it("non-finite *Ms values do NOT add range clauses (guard)", async () => {
    mockAxiosPost.mockResolvedValue({ data: { result: [] } });

    const store = await importQdrantStore();
    await store.search("ws_x", [0.1, 0.2, 0.3], 5, {
      workspaceId: "ws_x",
      dateFromMs: Number.NaN,
      dateToMs: undefined,
    });

    const body = mockAxiosPost.mock.calls[0][1];
    const must = body.filter.must;
    expect(must).not.toContainEqual(expect.objectContaining({ range: expect.anything() }));
  });

  it("no filters -> body.filter shape identical to today (workspaceId must only)", async () => {
    mockAxiosPost.mockResolvedValue({ data: { result: [] } });

    const store = await importQdrantStore();
    await store.search("ws_x", [0.1, 0.2, 0.3], 5, { workspaceId: "ws_x" });

    const body = mockAxiosPost.mock.calls[0][1];
    expect(body.filter.must).toEqual([{ key: "workspaceId", match: { value: "ws_x" } }]);
    expect(body.filter.must.some((c: any) => c.key === "documentId")).toBe(false);
  });

  // ─── Phase 278 (RBAC-04, D-10): documentIds allowlist ─────────────────────

  it("documentIds -> documentId match.any clause + post-filter drops non-allowed results", async () => {
    const { logger } = await import("../utils/logger");
    const debugSpy = jest.spyOn(logger, "debug").mockImplementation((() => logger) as never);
    mockAxiosPost.mockResolvedValue({
      data: {
        result: [
          {
            id: "p1",
            score: 0.9,
            payload: { chunkId: "c1", documentId: "doc-a", workspaceId: "ws_x", documentName: "a", chunkIndex: 0, chunkText: "alpha" },
          },
          {
            id: "p2",
            score: 0.8,
            payload: { chunkId: "c2", documentId: "doc-denied", workspaceId: "ws_x", documentName: "b", chunkIndex: 0, chunkText: "SECRET_CHUNK" },
          },
          {
            id: "p3",
            score: 0.7,
            payload: { chunkId: "c3", documentId: "doc-b", workspaceId: "ws_x", documentName: "c", chunkIndex: 0, chunkText: "beta" },
          },
        ],
      },
    });

    const store = await importQdrantStore();
    const results = await store.search("ws_x", [0.1, 0.2, 0.3], 2, {
      workspaceId: "ws_x",
      documentIds: ["doc-a", "doc-b"],
    });

    const body = mockAxiosPost.mock.calls[0][1];
    expect(body.filter.must).toContainEqual({ key: "workspaceId", match: { value: "ws_x" } });
    expect(body.filter.must).toContainEqual({ key: "documentId", match: { any: ["doc-a", "doc-b"] } });
    expect(results.map((r: any) => r.id)).toEqual(["c1", "c3"]);

    const logCall = debugSpy.mock.calls.find((c: any[]) => c[0] === "Collector retrieval filter") as any[] | undefined;
    expect(logCall).toBeDefined();
    expect(logCall![1]).toMatchObject({
      provider: "qdrant",
      filterPresent: true,
      filterEmpty: false,
      fallbackUsed: false,
      resultCount: 2,
    });
    expect(typeof (logCall![1] as any).durationMs).toBe("number");
    expect(JSON.stringify(logCall)).not.toContain("SECRET_CHUNK");
    debugSpy.mockRestore();
  });

  it("empty documentIds returns [] without calling Qdrant", async () => {
    mockAxiosPost.mockResolvedValue({ data: { result: [] } });
    const store = await importQdrantStore();
    const results = await store.search("ws_x", [0.1, 0.2, 0.3], 5, {
      workspaceId: "ws_x",
      documentIds: [],
    });
    expect(results).toEqual([]);
    expect(mockAxiosPost).not.toHaveBeenCalled();
  });
});

describe("LanceDBProvider metadata-filter degrade (260830-ur9)", () => {
  let mockWhere: jest.Mock;

  beforeEach(() => {
    jest.resetModules();
    // Chainable query mock: tbl.search(v).limit(n).where(sql).toArray().
    mockWhere = jest.fn().mockImplementation(function (this: any) { return this; });
    const toArray = jest.fn().mockResolvedValue([]);
    const makeChain = () => ({
      limit: jest.fn().mockReturnThis(),
      where: mockWhere,
      toArray,
    });
    const mockTbl = { search: jest.fn(() => makeChain()) };

    jest.doMock("@lancedb/lancedb", () => ({
      connect: jest.fn().mockResolvedValue({
        openTable: jest.fn().mockResolvedValue(mockTbl),
        createTable: jest.fn(),
      }),
    }));

    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "lancedb",
        VECTOR_DB_URL: "",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));

    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
  });

  it("filter with new keys: no error, where NOT called with new keys, workspace where preserved", async () => {
    const { logger } = await import("../utils/logger");
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation((() => logger) as never);
    warnSpy.mockClear();

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();

    await expect(
      store.search("ws_x", [0.1, 0.2, 0.3], 5, {
        workspaceId: "ws_x",
        documentTypes: ["pdf"],
        dateFrom: "2025-01-15",
        dateTo: "2025-06-01",
      }),
    ).resolves.toEqual([]);

    // Only the workspaceId where-clause, exactly as today; the new keys are ignored.
    expect(mockWhere).toHaveBeenCalledTimes(1);
    expect(String(mockWhere.mock.calls[0][0])).toContain("workspaceId = 'ws_x'");
    expect(String(mockWhere.mock.calls[0][0])).not.toContain("documentTypes");
    expect(String(mockWhere.mock.calls[0][0])).not.toContain("dateFrom");

    // Exactly one degrade warn signals the design (unrelated warns from
    // fetchVectorDbConfig/registerTypes may also fire — count only ours).
    const degradeWarns = warnSpy.mock.calls.filter((c: any[]) =>
      String(c[0]).includes("LanceDB does not support metadata filters"),
    );
    expect(degradeWarns).toHaveLength(1);
    warnSpy.mockRestore();
  });
});

describe("LanceDBProvider documentIds allowlist (Phase 278, D-10)", () => {
  let mockWhere: jest.Mock;
  let mockSearchCall: jest.Mock;
  let mockOpenTable: jest.Mock;
  let toArray: jest.Mock;

  beforeEach(() => {
    jest.resetModules();
    mockWhere = jest.fn().mockImplementation(function (this: any) { return this; });
    toArray = jest.fn().mockResolvedValue([]);
    mockSearchCall = jest.fn();
    const makeChain = () => ({
      limit: jest.fn().mockReturnThis(),
      where: mockWhere,
      toArray,
    });
    const mockTbl = { search: (v: any) => { mockSearchCall(v); return makeChain(); } };
    mockOpenTable = jest.fn().mockResolvedValue(mockTbl);

    jest.doMock("@lancedb/lancedb", () => ({
      connect: jest.fn().mockResolvedValue({
        openTable: mockOpenTable,
        createTable: jest.fn(),
      }),
    }));

    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "lancedb",
        VECTOR_DB_URL: "",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));

    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
  });

  const importStore = async () => {
    const { getVectorStore } = await import("../services/vectorStore");
    return getVectorStore();
  };

  it("documentIds non-empty -> escaped documentId IN SQL + post-filter drops non-allowed rows", async () => {
    const { logger } = await import("../utils/logger");
    const debugSpy = jest.spyOn(logger, "debug").mockImplementation((() => logger) as never);
    toArray.mockResolvedValue([
      { id: "c1", _distance: 0.1, documentId: "doc-a", workspaceId: "ws_x", documentName: "a", chunkIndex: 0, chunkText: "alpha" },
      { id: "c2", _distance: 0.2, documentId: "doc-denied", workspaceId: "ws_x", documentName: "b", chunkIndex: 0, chunkText: "SECRET_CHUNK" },
      { id: "c3", _distance: 0.3, documentId: "doc-b", workspaceId: "ws_x", documentName: "c", chunkIndex: 0, chunkText: "beta" },
    ]);

    const store = await importStore();
    const results = await store.search("ws_x", [0.1, 0.2, 0.3], 2, {
      workspaceId: "ws_x",
      documentIds: ["doc-a", "doc'b", "doc-b"],
    });

    const clauses = mockWhere.mock.calls.map((c: any[]) => String(c[0]));
    expect(clauses).toContain("workspaceId = 'ws_x'");
    expect(clauses).toContain("documentId IN ('doc-a','doc''b','doc-b')");
    expect(results.map((r: any) => r.id)).toEqual(["c1", "c3"]);

    const logCall = debugSpy.mock.calls.find((c: any[]) => c[0] === "Collector retrieval filter") as any[] | undefined;
    expect(logCall).toBeDefined();
    expect(logCall![1]).toMatchObject({
      provider: "lancedb",
      filterPresent: true,
      filterEmpty: false,
      fallbackUsed: false,
      resultCount: 2,
    });
    expect(JSON.stringify(logCall)).not.toContain("SECRET_CHUNK");
    debugSpy.mockRestore();
  });

  it("empty documentIds returns [] without opening or querying the table", async () => {
    const store = await importStore();
    const results = await store.search("ws_x", [0.1], 5, {
      workspaceId: "ws_x",
      documentIds: [],
    });
    expect(results).toEqual([]);
    expect(mockOpenTable).not.toHaveBeenCalled();
    expect(mockSearchCall).not.toHaveBeenCalled();
  });

  it("absent documentIds keeps the previous where shape (workspaceId only)", async () => {
    const store = await importStore();
    await store.search("ws_x", [0.1], 5, { workspaceId: "ws_x" });
    const clauses = mockWhere.mock.calls.map((c: any[]) => String(c[0]));
    expect(clauses).toEqual(["workspaceId = 'ws_x'"]);
  });
});

describe("QdrantProvider addDocuments on concurrent create", () => {
  beforeEach(() => {
    jest.resetModules();
    // Restore the file-level hoisted mocks (the LanceDBProvider ensureTable
    // describe above uses jest.doMock to override axios/env/lancedb; those
    // overrides persist across describe blocks, so re-establish the Qdrant
    // env + axios mock wiring here).
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "qdrant",
        VECTOR_DB_URL: "http://localhost:6333",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));
    jest.doMock("axios", () => ({
      get: (...args: any[]) => mockAxiosGet(...args),
      post: (...args: any[]) => mockAxiosPost(...args),
      put: (...args: any[]) => mockAxiosPut(...args),
    }));
    mockAxiosGet.mockReset();
    mockAxiosPost.mockReset();
    mockAxiosPut.mockReset();
    // fetchVectorDbConfig calls axios.get — reject so we fall back to env config.
    mockAxiosGet.mockRejectedValue(new Error("test: no server available"));
  });

  it("treats a 409 on collection create as idempotent success (concurrent upload race)", async () => {
    // Reproduces the real failure: several .md uploads hit the same workspace
    // concurrently. Each ensureCollection() GET sees 404, then all race to PUT
    // /collections/{table}; the losers get 409 "already exists". That 409 must
    // NOT be retried forever — the collection exists, so we proceed to upsert.
    const table = "ws_elegregio_9a334821";
    const qdrantError = (status: number) =>
      Object.assign(new Error(`Request failed with status code ${status}`), {
        response: { status },
      });

    // GET /collections/{table} → 404 (collection not yet created from this
    // caller's viewpoint; the winner created it between our GET and our PUT).
    mockAxiosGet.mockRejectedValue(qdrantError(404));

    // PUT /collections/{table} (create) → always 409: a concurrent caller
    // already created it. PUT /collections/{table}/points (upsert) → success.
    mockAxiosPut.mockImplementation(async (url: string) => {
      if (url === `${"http://localhost:6333"}/collections/${table}`) {
        throw qdrantError(409);
      }
      return { data: { result: { operation_id: 0, status: "completed" } } };
    });

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();

    await expect(
      store.addDocuments(table, [
        {
          id: "00000000-0000-0000-0000-000000000001",
          values: [0.1, 0.2, 0.3],
          metadata: {
            documentId: "doc-1",
            workspaceId: table,
            documentName: "race.md",
            chunkIndex: 0,
            chunkText: "hello",
          },
        },
      ]),
    ).resolves.toBeUndefined();

    // The create-collection PUT must be attempted exactly once (no retries on
    // an idempotent 409), and the points upsert must follow → 2 PUTs total.
    expect(mockAxiosPut).toHaveBeenCalledTimes(2);
  });
});
describe("LanceDBProvider embedding-dimension guard (wiki-search incident 2026-10-30)", () => {
  // Root cause of the 2026-10-30 wiki-search incident: the shared `wiki_pages`
  // table was created while the deployment embedded at 768 dims and was never
  // rebuilt after the switch to a 384-dim model. LanceDB then answered every
  // query with the raw "No vector column found to match with the query vector
  // dimension: 384" error, and (probe-verified) silently ZERO-PADS mismatched
  // writes instead of rejecting them.
  //
  // The guard must (a) translate the read failure into an actionable
  // "reindex required after embedding-model change" error carrying the
  // expected/observed dimensions, and (b) refuse a mismatched write BEFORE it
  // is silently padded.

  const DIM_MISMATCH_MESSAGE =
    "Failed to execute query stream: GenericFailure, Invalid input, No vector column found to match with the query vector dimension: 384";

  let mockOpenTable: jest.Mock;
  let mockSchema: jest.Mock;
  let mockAdd: jest.Mock;
  let mockToArray: jest.Mock;

  const arrowSchema = (listSize: number) => ({
    fields: [{ name: "vector", type: { listSize } }],
  });

  beforeEach(() => {
    jest.resetModules();

    mockAdd = jest.fn().mockResolvedValue(undefined);
    mockSchema = jest.fn().mockResolvedValue(arrowSchema(768));
    mockToArray = jest.fn().mockResolvedValue([]);
    const tbl = {
      add: mockAdd,
      schema: mockSchema,
      search: jest.fn(() => ({
        limit: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        toArray: mockToArray,
      })),
      query: jest.fn(() => ({ where: jest.fn().mockReturnThis(), toArray: mockToArray })),
      delete: jest.fn().mockResolvedValue(undefined),
    };
    mockOpenTable = jest.fn().mockResolvedValue(tbl);

    jest.doMock("@lancedb/lancedb", () => ({
      connect: jest.fn().mockResolvedValue({
        openTable: mockOpenTable,
        createTable: jest.fn(),
      }),
    }));

    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "lancedb",
        VECTOR_DB_URL: "",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));

    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
  });

  const importStore = async () => {
    const { getVectorStore } = await import("../services/vectorStore");
    return getVectorStore();
  };

  const sampleDocs = (dim: number) => [
    {
      id: "00000000-0000-0000-0000-000000000001",
      values: Array.from({ length: dim }, () => 0.1),
      metadata: {
        documentId: "page-1",
        workspaceId: "archive:abc",
        documentName: "page.md",
        chunkIndex: 0,
        chunkText: "hello",
      },
    },
  ];

  it("search: raw LanceDB dimension error becomes an actionable error with expected/observed dims", async () => {
    mockToArray.mockRejectedValue(new Error(DIM_MISMATCH_MESSAGE));

    const store = await importStore();
    const query = await store.search("wiki_pages", Array.from({ length: 384 }, () => 0.1), 5, {
      workspaceId: "archive:abc",
    }).catch((err: Error) => err);

    expect(query).toBeInstanceOf(Error);
    expect((query as Error).message).toContain("different embedding dimension");
    expect((query as Error).message).toContain("reindex required after embedding-model change");
    expect((query as Error).message).toContain("expected 768, observed 384");
    // The raw LanceDB phrasing must not be the whole story anymore.
    expect((query as Error).message).not.toContain("Failed to execute query stream");
  });

  it("search: unrelated errors still propagate unchanged (no false translation)", async () => {
    mockToArray.mockRejectedValue(new Error("GenericFailure: dataset is corrupt"));

    const store = await importStore();
    await expect(
      store.search("wiki_pages", Array.from({ length: 384 }, () => 0.1), 5, { workspaceId: "archive:abc" }),
    ).rejects.toThrow(/dataset is corrupt/);
  });

  it("search: schema unavailable → actionable error still raised, without an invented expected dim", async () => {
    mockSchema.mockRejectedValue(new Error("schema unavailable"));
    mockToArray.mockRejectedValue(new Error(DIM_MISMATCH_MESSAGE));

    const store = await importStore();
    const err = await store
      .search("wiki_pages", Array.from({ length: 384 }, () => 0.1), 5, { workspaceId: "archive:abc" })
      .catch((e: Error) => e);

    expect((err as Error).message).toContain("different embedding dimension");
    expect((err as Error).message).toContain("observed 384");
    expect((err as Error).message).not.toContain("expected");
  });

  it("addDocuments: a mismatched write is REFUSED before LanceDB pads it silently", async () => {
    // LanceDB accepts (and zero-pads) this write — the guard must stop it.
    const store = await importStore();
    await expect(store.addDocuments("wiki_pages", sampleDocs(384))).rejects.toThrow(
      /different embedding dimension.*reindex required after embedding-model change.*expected 768, observed 384/,
    );
    expect(mockAdd).not.toHaveBeenCalled();
  });

  it("addDocuments: matching dimensions write normally", async () => {
    const store = await importStore();
    await expect(store.addDocuments("wiki_pages", sampleDocs(768))).resolves.toBeUndefined();
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });
});

describe("LanceDBProvider missing-table log volume (one-shot warn)", () => {
  // A table that has never been written is an ORDINARY state (it is created on
  // the first add). Repeating the same warn on every search produced the
  // 2026-10-30 warn storm; the first miss must still be visible, but once per
  // table — and genuine open failures must keep warning every time.

  let mockOpenTable: jest.Mock;

  beforeEach(() => {
    jest.resetModules();
    mockOpenTable = jest.fn();

    jest.doMock("@lancedb/lancedb", () => ({
      connect: jest.fn().mockResolvedValue({
        openTable: mockOpenTable,
        createTable: jest.fn(),
      }),
    }));

    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "lancedb",
        VECTOR_DB_URL: "",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));

    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
  });

  const missingTableError = () =>
    Object.assign(new Error("Table 'wiki_pages' was not found  Caused by: Dataset at path ... was not found"), {
      code: "GenericFailure",
    });

  it("warns once per table, then degrades to debug (repeated searches)", async () => {
    const { logger } = await import("../utils/logger");
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation((() => logger) as never);
    const debugSpy = jest.spyOn(logger, "debug").mockImplementation((() => logger) as never);
    warnSpy.mockClear();
    debugSpy.mockClear();

    mockOpenTable.mockRejectedValue(missingTableError());

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();

    await store.search("wiki_pages", [0.1, 0.2], 5, { workspaceId: "archive:abc" });
    await store.search("wiki_pages", [0.1, 0.2], 5, { workspaceId: "archive:abc" });
    await store.search("wiki_pages", [0.1, 0.2], 5, { workspaceId: "archive:abc" });

    const missingWarns = warnSpy.mock.calls.filter((c: any[]) =>
      String(c[0]).includes('Table "wiki_pages" not found during search'),
    );
    expect(missingWarns).toHaveLength(1);
    // The first warn keeps the operator hint (it is expected, created on write).
    expect(String(missingWarns[0]![0])).toContain("created on the first add");

    const stillMissingDebugs = debugSpy.mock.calls.filter((c: any[]) =>
      String(c[0]).includes('Table "wiki_pages" still missing'),
    );
    expect(stillMissingDebugs).toHaveLength(2);

    warnSpy.mockRestore();
    debugSpy.mockRestore();
  });

  it("a genuine open failure keeps warning on EVERY call (the one-shot must not hide it)", async () => {
    const { logger } = await import("../utils/logger");
    const warnSpy = jest.spyOn(logger, "warn").mockImplementation((() => logger) as never);
    warnSpy.mockClear();

    mockOpenTable.mockRejectedValue(new Error("Permission denied: cannot read table"));

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();

    await store.search("wiki_pages", [0.1, 0.2], 5, { workspaceId: "archive:abc" });
    await store.search("wiki_pages", [0.1, 0.2], 5, { workspaceId: "archive:abc" });

    const genuineWarns = warnSpy.mock.calls.filter((c: any[]) =>
      String(c[0]).includes('Table "wiki_pages" could not be opened during search'),
    );
    expect(genuineWarns).toHaveLength(2);

    warnSpy.mockRestore();
  });
});

describe("getVectorStore milvus switch arm (Phase 223)", () => {
  const milvusEnv = (overrides: Record<string, string>) => ({
    COLLECTOR_PORT: 3210,
    COLLECTOR_URL: "http://localhost:3210",
    SERVER_URL: "http://localhost:3000",
    EMBEDDING_PROVIDER: "local",
    EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
    OLLAMA_BASE_URL: "http://localhost:11434",
    STORAGE_PATH: "./storage",
    COLLECTOR_SECRET: "test-secret-for-unit-tests",
    ...overrides,
  });

  const mockMilvusClientInstance = {
    connectPromise: Promise.resolve(),
    checkHealth: jest.fn().mockResolvedValue({ isHealthy: true, reasons: [] }),
    hasCollection: jest.fn(),
    createCollection: jest.fn(),
    loadCollectionSync: jest.fn(),
    getLoadState: jest.fn(),
    upsert: jest.fn(),
    delete: jest.fn(),
    search: jest.fn(),
    query: jest.fn(),
    closeConnection: jest.fn(),
    releaseCollection: jest.fn(),
    dropCollection: jest.fn(),
  };
  let lastMilvusConfig: Record<string, unknown> | undefined;

  beforeEach(() => {
    jest.resetModules();
    lastMilvusConfig = undefined;
    jest.doMock("@zilliz/milvus2-sdk-node", () => ({
      MilvusClient: jest.fn().mockImplementation((config: Record<string, unknown>) => {
        lastMilvusConfig = config;
        return mockMilvusClientInstance;
      }),
      ErrorCode: { SUCCESS: "Success" },
      LoadState: { LoadStateLoaded: "LoadStateLoaded" },
    }));
  });

  it("throws a CLEAR error naming the keys when no URL is configured anywhere (mai fail-silent)", async () => {
    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() =>
        milvusEnv({ VECTOR_DB_PROVIDER: "milvus", VECTOR_DB_URL: "", VECTOR_DB_API_KEY: "", MILVUS_URL: "" }),
      ),
      clearEnvCache: jest.fn(),
    }));

    const { getVectorStore } = await import("../services/vectorStore");
    await expect(getVectorStore()).rejects.toThrow(
      /Milvus provider requires VECTOR_DB_URL.*MILVUS_URL/,
    );
    expect(lastMilvusConfig).toBeUndefined(); // no client ever constructed
  });

  it("falls back to the MILVUS_URL env alias when VECTOR_DB_URL is unset (D-02 chain)", async () => {
    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() =>
        milvusEnv({ VECTOR_DB_PROVIDER: "milvus", VECTOR_DB_URL: "", VECTOR_DB_API_KEY: "", MILVUS_URL: "http://alias:19530" }),
      ),
      clearEnvCache: jest.fn(),
    }));

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();
    expect(lastMilvusConfig!.address).toBe("http://alias:19530"); // initialized fail-loud + passed
    expect(store).toBeDefined();
  });

  it("runtime-config wins over the env alias (DB > ENV precedence, fetchVectorDbConfig)", async () => {
    jest.doMock("axios", () => ({
      get: jest.fn().mockResolvedValue({
        data: { provider: "milvus", url: "http://runtime-config:19530", apiKey: "tok" },
      }),
      post: jest.fn(),
      put: jest.fn(),
    }));
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() =>
        milvusEnv({ VECTOR_DB_PROVIDER: "milvus", VECTOR_DB_URL: "http://env:19530", VECTOR_DB_API_KEY: "", MILVUS_URL: "http://alias:19530" }),
      ),
      clearEnvCache: jest.fn(),
    }));

    const { getVectorStore } = await import("../services/vectorStore");
    await getVectorStore();
    expect(lastMilvusConfig!.address).toBe("http://runtime-config:19530");
    expect(lastMilvusConfig!.token).toBe("tok");
  });

  it("caches the singleton — the second call returns the SAME instance (no re-initialize)", async () => {
    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
    }));
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() =>
        milvusEnv({ VECTOR_DB_PROVIDER: "milvus", VECTOR_DB_URL: "", VECTOR_DB_API_KEY: "", MILVUS_URL: "http://alias:19530" }),
      ),
      clearEnvCache: jest.fn(),
    }));

    const { getVectorStore } = await import("../services/vectorStore");
    const a = await getVectorStore();
    const b = await getVectorStore();
    expect(a).toBe(b);
  });
});

// ─── Audit fix: workspace rename moves the vector collection ────────────────

describe("collection rename (workspace rename)", () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it("LanceDBProvider.renameTable renames the table and treats a missing source as a noop", async () => {
    const mockRename = jest.fn().mockResolvedValue(undefined);
    jest.doMock("@lancedb/lancedb", () => ({
      connect: jest.fn().mockResolvedValue({
        renameTable: mockRename,
        openTable: jest.fn(),
        createTable: jest.fn(),
      }),
    }));
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "lancedb",
        VECTOR_DB_URL: "",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));
    jest.doMock("axios", () => ({
      get: jest.fn().mockRejectedValue(new Error("test: no server available")),
      post: jest.fn(),
      put: jest.fn(),
      delete: jest.fn(),
    }));

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();
    await store.renameTable("ws_old_aaaaaaaa", "ws_new_aaaaaaaa");
    expect(mockRename).toHaveBeenCalledWith("ws_old_aaaaaaaa", "ws_new_aaaaaaaa");

    mockRename.mockRejectedValueOnce(new Error("Table 'ws_gone_aaaaaaaa' was not found"));
    await expect(
      store.renameTable("ws_gone_aaaaaaaa", "ws_next_aaaaaaaa"),
    ).resolves.toBeUndefined();
  });

  it("QdrantProvider.renameTable copies every point to the new collection then deletes the old one", async () => {
    const axiosGet = jest.fn().mockImplementation((url: string) => {
      if (url.includes("vector-db-config")) return Promise.reject(new Error("test: no server available"));
      if (url.includes("/collections/ws_old_aaaaaaaa")) {
        return Promise.resolve({
          data: { result: { config: { params: { vectors: { size: 3 } } } } },
        });
      }
      const notFound = Object.assign(new Error("not found"), { response: { status: 404 } });
      return Promise.reject(notFound);
    });
    const axiosPost = jest.fn().mockImplementation((url: string) => {
      if (url.endsWith("/points/scroll")) {
        return Promise.resolve({
          data: {
            result: {
              points: [
                { id: 1, vector: [0.1, 0.2, 0.3], payload: { chunkId: "c1", workspaceId: "ws-old" } },
              ],
              next_page_offset: null,
            },
          },
        });
      }
      return Promise.resolve({ data: { result: {} } });
    });
    const axiosPut = jest.fn().mockResolvedValue({});
    const axiosDelete = jest.fn().mockResolvedValue({});
    jest.doMock("axios", () => ({
      get: axiosGet,
      post: axiosPost,
      put: axiosPut,
      delete: axiosDelete,
    }));
    jest.doMock("../config/env", () => ({
      getEnv: jest.fn(() => ({
        COLLECTOR_PORT: 3210,
        COLLECTOR_URL: "http://localhost:3210",
        SERVER_URL: "http://localhost:3000",
        VECTOR_DB_PROVIDER: "qdrant",
        VECTOR_DB_URL: "http://localhost:6333",
        VECTOR_DB_API_KEY: "",
        EMBEDDING_PROVIDER: "local",
        EMBEDDING_MODEL: "Xenova/all-MiniLM-L6-v2",
        OLLAMA_BASE_URL: "http://localhost:11434",
        STORAGE_PATH: "./storage",
        COLLECTOR_SECRET: "test-secret-for-unit-tests",
      })),
      clearEnvCache: jest.fn(),
    }));

    const { getVectorStore } = await import("../services/vectorStore");
    const store = await getVectorStore();
    await store.renameTable("ws_old_aaaaaaaa", "ws_new_aaaaaaaa");

    // Target collection created with the source vector size.
    expect(axiosPut).toHaveBeenCalledWith(
      "http://localhost:6333/collections/ws_new_aaaaaaaa",
      { vectors: { size: 3, distance: "Cosine" } },
      expect.anything(),
    );
    // Every point copied with its payload.
    expect(axiosPut).toHaveBeenCalledWith(
      "http://localhost:6333/collections/ws_new_aaaaaaaa/points",
      {
        points: [
          { id: 1, vector: [0.1, 0.2, 0.3], payload: { chunkId: "c1", workspaceId: "ws-old" } },
        ],
      },
      expect.anything(),
    );
    // Source collection dropped.
    expect(axiosDelete).toHaveBeenCalledWith(
      "http://localhost:6333/collections/ws_old_aaaaaaaa",
      expect.anything(),
    );
  });
});
