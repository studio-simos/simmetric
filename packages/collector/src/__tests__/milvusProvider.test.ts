// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MilvusProvider unit tests (Phase 223) — mocked @zilliz/milvus2-sdk-node.
 * Verifies the VectorStoreProvider contract (Qdrant parity) without any
 * gRPC network access — the suite runs green under NETWORK_EGRESS_BLOCKED=1.
 *
 * Pins (must_haves truths, CONTEXT.md D-04..D-08):
 * - air-gap construction: NO trace, telemetry explicitly disabled (SDK 3.0.x
 *   defaults client telemetry to enabled), token mapping;
 * - fail-loud initialize (unhealthy / unreachable — real error, mai
 *   fail-silent; message carries the URL, never the token);
 * - upsert PK = logical chunk id + metadata JSON round-trip;
 * - ensure-collection race (already-exists idempotent) + dim from first batch;
 * - search: consistency Strong, workspaceId MANDATORY filter arm,
 *   exprValues-parameterized values (no raw interpolation), score polarity
 *   (COSINE higher=better, as-is), missing-collection → [];
 * - delete: expression-arm idempotency (missing collection = success);
 * - getByDocumentId: both narrowing arms + neutral score + [] on missing;
 * - load lifecycle: loadCollectionSync on first miss, memoized after.
 */

const mockClient = {
  connectPromise: Promise.resolve(),
  checkHealth: jest.fn(),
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

let lastClientConfig: Record<string, unknown> | undefined;

jest.mock("@zilliz/milvus2-sdk-node", () => {
  return {
    MilvusClient: jest.fn().mockImplementation((config: Record<string, unknown>) => {
      lastClientConfig = config;
      return mockClient;
    }),
    ErrorCode: {
      SUCCESS: "Success",
      CollectionNotExists: "CollectionNotExists",
      UnexpectedError: "UnexpectedError",
    },
    LoadState: {
      LoadStateNotExist: "LoadStateNotExist",
      LoadStateNotLoad: "LoadStateNotLoad",
      LoadStateLoading: "LoadStateLoading",
      LoadStateLoaded: "LoadStateLoaded",
    },
  };
});

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { MilvusProvider } from "../services/milvusProvider";
import type { VectorDocument } from "../services/vectorStore";
import { logger } from "../utils/logger";

const OK_STATUS = { error_code: "Success", reason: "" };
const NOT_OK = (reason: string) => ({ error_code: "UnexpectedError", reason });

function doc(id: string, values: number[], overrides: Record<string, unknown> = {}): VectorDocument {
  return {
    id,
    values,
    metadata: {
      documentId: "doc-1",
      workspaceId: "ws-1",
      documentName: "test.pdf",
      chunkIndex: Number(id.split("-").pop() ?? 0),
      documentType: "policy",
      documentCreatedAtMs: 1756800000000,
      ...(overrides as any),
    },
  };
}

beforeEach(() => {
  for (const mockFn of Object.values(mockClient) as unknown[]) {
    if (typeof mockFn === "function" && typeof (mockFn as jest.Mock).mockReset === "function") {
      (mockFn as jest.Mock).mockReset();
    }
  }
  mockClient.connectPromise = Promise.resolve();
  mockClient.checkHealth.mockResolvedValue({ isHealthy: true, reasons: [] });
  // read-arm default (Phase 223 UAT): search/getByDocumentId pre-check existence —
  // per-test stubs override when the ghost arm is under test.
  mockClient.hasCollection.mockResolvedValue({ error_code: "Success", reason: "", value: true });
  lastClientConfig = undefined;
});

function provider(apiKey?: string): MilvusProvider {
  return new MilvusProvider("http://milvus:19530", apiKey);
}

describe("MilvusProvider construction (air-gap posture — D-08)", () => {
  it("constructs the SDK client with telemetry explicitly disabled and no trace (no egress channels)", async () => {
    const p = provider("user:pass-token");
    await p.initialize();
    expect(lastClientConfig).toBeDefined();
    expect(lastClientConfig!.address).toBe("http://milvus:19530");
    // token rides the runtime-config apiKey — and NEVER lands in a log line
    expect(lastClientConfig!.token).toBe("user:pass-token");
    // air-gap pins: no trace key, and SDK 3.0.x client telemetry (enabled by
    // default) is explicitly turned off — no heartbeat egress to the endpoint
    expect("trace" in lastClientConfig!).toBe(false);
    expect(lastClientConfig!.telemetry).toEqual({ enabled: false });
    expect((lastClientConfig!.telemetry as { enabled?: boolean }).enabled).toBe(false);
  });

  it("normalizes a trailing-slash URL and initializes only once (memoized connectPromise)", async () => {
    const p = new MilvusProvider("http://milvus:19530/");
    await Promise.all([p.initialize(), p.initialize()]);
    // single client construction despite concurrent initialize calls
    expect(lastClientConfig!.address).toBe("http://milvus:19530");
  });

  it("fails LOUD when the server is unhealthy (checkHealth isHealthy=false — mai fail-silent)", async () => {
    mockClient.checkHealth.mockResolvedValue({ isHealthy: false, reasons: ["proxy down"] });
    await expect(provider().initialize()).rejects.toThrow(/unhealthy server.*proxy down/);
  });

  it("fails LOUD when unreachable — message carries the URL, never the token", async () => {
    mockClient.connectPromise = Promise.reject(new Error("14 UNAVAILABLE: connect ECONNREFUSED"));
    const p = new MilvusProvider("http://milvus:19530", "user:secret-password");
    await expect(p.initialize()).rejects.toThrow(
      /Milvus provider unreachable at http:\/\/milvus:19530.*ECONNREFUSED/,
    );
    let message = "";
    try {
      await new MilvusProvider("http://milvus:19530", "user:secret-password").initialize();
    } catch (err: any) {
      message = err.message;
    }
    expect(message).not.toContain("secret-password");
  });
});

describe("MilvusProvider addDocuments (upsert parity — D-04/D-05)", () => {
  it("empty input is a no-op — no ensureCollection, no upsert", async () => {
    const p = provider();
    await p.addDocuments("ws-1", []);
    expect(mockClient.hasCollection).not.toHaveBeenCalled();
    expect(mockClient.upsert).not.toHaveBeenCalled();
  });

  it("creates the collection with logical-chunk-id PK + JSON metadata + HNSW COSINE index, then upserts", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: false });
    mockClient.createCollection.mockResolvedValue(OK_STATUS);
    mockClient.loadCollectionSync.mockResolvedValue(OK_STATUS);
    mockClient.upsert.mockResolvedValue(OK_STATUS);
    const p = provider();
    await p.addDocuments("ws-1", [doc("doc-1-0", [0.1, 0.2])]);

    const create = mockClient.createCollection.mock.calls[0][0];
    expect(create.collection_name).toBe("ws-1");
    expect(create.enable_dynamic_field).toBe(false);
    const pkField = create.fields.find((f: any) => f.name === "id");
    expect(pkField.is_primary_key).toBe(true);
    expect(pkField.autoID).toBe(false);
    expect(pkField.max_length).toBe(256);
    expect(pkField.data_type).toBe("VarChar");
    const vectorField = create.fields.find((f: any) => f.name === "vector");
    expect(vectorField.dim).toBe(2); // dim from the FIRST batch (no stale check)
    expect(create.fields.some((f: any) => f.name === "metadata")).toBe(true);
    expect(create.index_params[0]).toMatchObject({
      field_name: "vector",
      index_type: "HNSW",
      metric_type: "COSINE",
    });

    const upsert = mockClient.upsert.mock.calls[0][0];
    expect(upsert.collection_name).toBe("ws-1");
    expect(upsert.data[0].id).toBe("doc-1-0"); // PK = logical chunk id (NO uuidv5)
    expect(upsert.data[0].metadata).toMatchObject({ chunkId: "doc-1-0", workspaceId: "ws-1" });
  });

  it("createCollection 'already exist' race is idempotent success (ensure-collection parity)", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: false });
    mockClient.createCollection.mockRejectedValue(
      new Error("already exist collection=ws-1"),
    );
    mockClient.upsert.mockResolvedValue(OK_STATUS);
    const p = provider();
    // does NOT throw — the race loser's records are still upserted
    await p.addDocuments("ws-1", [doc("doc-1-0", [0.1])]);
    expect(mockClient.upsert).toHaveBeenCalledTimes(1);
  });

  it("existing collection skips createCollection entirely (schema-check at write)", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.upsert.mockResolvedValue(OK_STATUS);
    const p = provider();
    await p.addDocuments("ws-1", [doc("doc-1-0", [0.1])]);
    expect(mockClient.createCollection).not.toHaveBeenCalled();
    expect(mockClient.upsert).toHaveBeenCalledTimes(1);
  });

  it("re-ingesting the same chunk id is an upsert on the SAME pk (adjacency — no duplicate)", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.upsert.mockResolvedValue(OK_STATUS);
    const p = provider();
    await p.addDocuments("ws-1", [doc("doc-1-0", [0.1]), doc("doc-1-1", [0.2])]);
    await p.addDocuments("ws-1", [doc("doc-1-0", [0.3])]); // re-ingest chunk 0
    const pks = mockClient.upsert.mock.calls.flatMap((c: any[]) => c[0].data.map((r: any) => r.id));
    expect(pks.filter((x: string) => x === "doc-1-0").length).toBe(2);
  });
});

describe("MilvusProvider search (Strong + mandatory workspace arm — D-06/D-07)", () => {
  function setupLoaded() {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.getLoadState.mockResolvedValue({ ...OK_STATUS, state: "LoadStateLoaded" });
    mockClient.search.mockResolvedValue({
      ...OK_STATUS,
      results: [
        { id: "doc-1-0", score: 0.92, metadata: { chunkId: "doc-1-0", chunkText: "alpha" } },
        { id: "doc-1-1", score: 0.51, metadata: { chunkId: "doc-1-1", chunkText: "beta" } },
      ],
    });
  }

  it("searches with Strong consistency + mandatory workspaceId arm + parameterized exprValues", async () => {
    setupLoaded();
    const p = provider();
    const res = await p.search("ws-1", [0.1], 5, { workspaceId: "ws-1" });

    const call = mockClient.search.mock.calls[0][0];
    expect(call.consistency_level).toBe("Strong"); // read-after-write pin
    expect(call.filter).toContain("workspaceId == {wsId}"); // template arm
    expect(call.filter).not.toContain("ws-1"); // value NEVER interpolated raw
    expect(call.exprValues).toMatchObject({ wsId: "ws-1" });
    expect(call.limit).toBe(5);
    expect(call.output_fields).toContain("metadata");

    // score polarity: COSINE higher=better, passed through AS-IS (no flip)
    expect(res.map((r) => r.score)).toEqual([0.92, 0.51]);
    expect(res[0]!.metadata).toMatchObject({ chunkId: "doc-1-0" });
  });

  it("throws without workspaceId — the narrowing arm can never widen (T-260830-03)", async () => {
    setupLoaded();
    const p = provider();
    await expect(p.search("ws-1", [0.1], 5, {})).rejects.toThrow(/workspaceId/);
    await expect(p.search("ws-1", [0.1], 5)).rejects.toThrow(/workspaceId/);
    expect(mockClient.search).not.toHaveBeenCalled();
  });

  it("builds IN + range arms parameterized: hostile values live in exprValues only", async () => {
    setupLoaded();
    const p = provider();
    await p.search("ws-1", [0.1], 5, {
      workspaceId: "ws-1' OR '1'='1",
      documentTypes: ["policy", "wiki"],
      dateFromMs: 1000,
      dateToMs: 2000,
    });
    const call = mockClient.search.mock.calls[0][0];
    expect(call.filter).toContain("documentType IN {docTypes}");
    expect(call.filter).toContain("documentCreatedAtMs >= {dateFromMs}");
    expect(call.filter).toContain("documentCreatedAtMs <= {dateToMs}");
    expect(call.filter).not.toContain("OR '1'='1"); // no raw interpolation
    expect(call.exprValues.wsId).toBe("ws-1' OR '1'='1");
    expect(call.exprValues.docTypes).toEqual(["policy", "wiki"]);
  });

  it("returns [] on a collection-not-exists search response (404-arm parity) and [] on empty hits", async () => {
    // ghost-collection arm: getLoadState reports Loaded so the search runs and
    // its RESPONSE carries the not-exists reason → [] mapped, no throw
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.getLoadState.mockResolvedValue({ ...OK_STATUS, state: "LoadStateLoaded" });
    mockClient.search.mockResolvedValue(NOT_OK("collection not found: [collection=ws-1]"));
    const p = provider();
    expect(await p.search("ws-1", [0.1], 5, { workspaceId: "ws-1" })).toEqual([]);

    // empty-hits arm
    mockClient.search.mockResolvedValue({ ...OK_STATUS, results: [] });
    expect(await p.search("ws-1", [0.1], 5, { workspaceId: "ws-1" })).toEqual([]);
  });

  it("load lifecycle: loadCollectionSync on first miss, memoized afterwards (D-07)", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.getLoadState
      .mockResolvedValueOnce({ ...OK_STATUS, state: "LoadStateNotLoad" })
      .mockResolvedValueOnce({ ...OK_STATUS, state: "LoadStateLoaded" });
    mockClient.loadCollectionSync.mockResolvedValue(OK_STATUS);
    mockClient.search.mockResolvedValue({ ...OK_STATUS, results: [] });
    const p = provider();
    await p.search("ws-1", [0.1], 5, { workspaceId: "ws-1" });
    expect(mockClient.loadCollectionSync).toHaveBeenCalledTimes(1);
    await p.search("ws-1", [0.1], 5, { workspaceId: "ws-1" });
    expect(mockClient.loadCollectionSync).toHaveBeenCalledTimes(1); // memoized
  });

  // ─── Phase 278 (RBAC-04, D-10): documentIds allowlist ─────────────────────

  it("documentIds -> documentId IN {docIds} template arm and post-filter drops denied rows", async () => {
    (logger.debug as jest.Mock).mockClear();
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.getLoadState.mockResolvedValue({ ...OK_STATUS, state: "LoadStateLoaded" });
    mockClient.search.mockResolvedValue({
      ...OK_STATUS,
      results: [
        { id: "doc-1-0", score: 0.9, metadata: { chunkId: "doc-1-0", documentId: "doc-1", chunkText: "alpha" } },
        { id: "doc-denied-0", score: 0.8, metadata: { chunkId: "doc-denied-0", documentId: "doc-denied", chunkText: "SECRET_CHUNK" } },
        { id: "doc-2-0", score: 0.7, metadata: { chunkId: "doc-2-0", documentId: "doc-2", chunkText: "beta" } },
      ],
    });
    const p = provider();
    const res = await p.search("ws-1", [0.1], 2, {
      workspaceId: "ws-1",
      documentIds: ["doc-1", "doc-2"],
    });

    const call = mockClient.search.mock.calls[0][0];
    expect(call.filter).toContain("documentId IN {docIds}");
    expect(call.exprValues.docIds).toEqual(["doc-1", "doc-2"]);
    expect(call.filter).not.toContain("doc-1"); // values live in exprValues only
    expect(res.map((r) => r.id)).toEqual(["doc-1-0", "doc-2-0"]);

    const logCall = (logger.debug as jest.Mock).mock.calls.find(
      (c: any[]) => c[0] === "Collector retrieval filter",
    );
    expect(logCall).toBeDefined();
    expect(logCall![1]).toMatchObject({
      provider: "milvus",
      filterPresent: true,
      filterEmpty: false,
      fallbackUsed: false,
      resultCount: 2,
    });
    expect(JSON.stringify((logger.debug as jest.Mock).mock.calls)).not.toContain("SECRET_CHUNK");
  });

  it("empty documentIds returns [] with zero Milvus calls", async () => {
    (logger.debug as jest.Mock).mockClear();
    const p = provider();
    const res = await p.search("ws-1", [0.1], 5, {
      workspaceId: "ws-1",
      documentIds: [],
    });
    expect(res).toEqual([]);
    expect(mockClient.hasCollection).not.toHaveBeenCalled();
    expect(mockClient.search).not.toHaveBeenCalled();

    const logCall = (logger.debug as jest.Mock).mock.calls.find(
      (c: any[]) => c[0] === "Collector retrieval filter",
    );
    expect(logCall).toBeDefined();
    expect(logCall![1]).toMatchObject({
      provider: "milvus",
      filterPresent: true,
      filterEmpty: true,
      fallbackUsed: false,
      resultCount: 0,
    });
  });

  it("absent documentIds keeps the old filter template (no documentId IN arm)", async () => {
    setupLoaded();
    const p = provider();
    await p.search("ws-1", [0.1], 5, { workspaceId: "ws-1" });
    const call = mockClient.search.mock.calls[0][0];
    expect(call.filter).not.toContain("documentId IN");
    expect(call.exprValues.docIds).toBeUndefined();
  });
});

describe("MilvusProvider delete arms (idempotency — D-07)", () => {
  it("deletes by documentId via expression template (value in exprValues, never raw)", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.delete.mockResolvedValue(OK_STATUS);
    const p = provider();
    await p.deleteByDocumentId("ws-1", "doc with ' quote");
    const call = mockClient.delete.mock.calls[0][0];
    expect(call.filter).toBe("documentId == {docId}");
    expect(call.filter).not.toContain("'");
    expect(call.exprValues.docId).toBe("doc with ' quote");
  });

  it("delete executed TWICE is idempotent success (missing collection = success, 404-arm parity)", async () => {
    mockClient.hasCollection
      .mockResolvedValueOnce({ ...OK_STATUS, value: true })
      .mockResolvedValueOnce({ ...OK_STATUS, value: false });
    mockClient.delete.mockResolvedValue(OK_STATUS);
    const p = provider();
    await p.deleteByDocumentId("ws-1", "doc-1"); // → delete called
    await p.deleteByDocumentId("ws-1", "doc-1"); // → collection gone: NO delete, no throw
    expect(mockClient.delete).toHaveBeenCalledTimes(1);
  });

  it("deleteByWorkspaceId uses the workspaceId arm", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.delete.mockResolvedValue(OK_STATUS);
    const p = provider();
    await p.deleteByWorkspaceId("ws-1", "ws-1");
    expect(mockClient.delete.mock.calls[0][0].filter).toBe("workspaceId == {wsId}");
  });
});

describe("MilvusProvider getByDocumentId (metadata-only retrieval — Qdrant twin parity)", () => {
  it("queries both narrowing arms with values in exprValues; neutral score; metadata round-trip", async () => {
    mockClient.hasCollection.mockResolvedValue({ ...OK_STATUS, value: true });
    mockClient.query.mockResolvedValue({
      ...OK_STATUS,
      data: [
        { id: "doc-1-0", metadata: { chunkId: "doc-1-0", chunkText: "alpha" } },
        { id: "doc-1-1", metadata: { chunkId: "doc-1-1", chunkText: "beta" } },
      ],
    });
    const p = provider();
    const res = await p.getByDocumentId("ws-1", "doc-1", "ws-1");
    const call = mockClient.query.mock.calls[0][0];
    expect(call.filter).toContain("workspaceId == {wsId}");
    expect(call.filter).toContain("documentId == {docId}");
    expect(call.exprValues).toMatchObject({ wsId: "ws-1", docId: "doc-1" });
    expect(call.consistency_level).toBe("Strong");
    expect(res.map((r) => r.id)).toEqual(["doc-1-0", "doc-1-1"]);
    expect(res.map((r) => r.score)).toEqual([0, 0]); // neutral (metadata-only)
    expect(res[0]!.text).toBe("alpha");
  });

  it("returns [] when the collection does not exist (query response arm — no throw)", async () => {
    mockClient.query.mockResolvedValue(NOT_OK("collection not found [collection=ws-1]"));
    const p = provider();
    expect(await p.getByDocumentId("ws-1", "doc-1", "ws-1")).toEqual([]);
  });

  it("returns [] when the query throws collection-not-exists (catch arm — no throw)", async () => {
    mockClient.query.mockRejectedValue(new Error("collection does not exist"));
    const p = provider();
    expect(await p.getByDocumentId("ws-1", "doc-1", "ws-1")).toEqual([]);
  });
});