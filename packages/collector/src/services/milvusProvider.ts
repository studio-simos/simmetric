// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * MilvusProvider — Phase 223. The 4th provider of the collector's
 * vector-store strategy (`getVectorStore` switch in vectorStore.ts), placed
 * in a dedicated file like PgVectorProvider (a provider whose client is a
 * heavy SDK).
 *
 * Contract parity with QdrantProvider (the semantic twin):
 * - collections per workspace (the `table` argument IS the collection name);
 * - primary key = the logical chunk id (`${documentId}-${chunkIndex}`) as a
 *   VarChar — NO uuidv5 mapping (Milvus accepts string PKs directly);
 * - upsert semantics (same chunk id re-ingested replaces the point);
 * - delete by expression (documentId / workspaceId) — collection missing is
 *   an idempotent success, mirroring the Qdrant 404 sentinel arm;
 * - metadata filters only NARROW (T-260830-03): the workspaceId arm is
 *   MANDATORY, documentTypes → IN, date bounds → range on the *Ms mirror.
 *
 * Air-gap posture:
 * - the collector uses the 3.0.x SDK line, which HAS client telemetry and
 *   defaults it to ENABLED (`config.enabled ?? true` in ClientTelemetry.js);
 *   we explicitly pass `telemetry: { enabled: false }` so no heartbeat leaves
 *   for the Milvus endpoint, and the client is constructed WITHOUT `trace`
 *   (trace truthy would add an OTel interceptor) so no outbound channel
 *   exists beyond the Milvus endpoint; pinned by a unit test asserting the
 *   construction args.
 * - read-after-write uses per-request `consistency_level: "Strong"`
 *   (search/query/get) — the Bounded default can hide freshly inserted rows;
 * - load lifecycle: loadCollection on first miss (loaded-set memoized per
 *   instance) and after createCollection; no flush in the hot path.
 *
 * Injection safety: filter values ride SDK template values (`exprValues` →
 * `expr_template_values`), never string interpolation.
 */
import type {
  VectorStoreProvider,
  VectorDocument,
  VectorSearchResult,
} from "./vectorStore";
import { logger } from "../utils/logger";
import { withRetry } from "../utils/retry";

/** PK field cap — chunk ids are `${documentId}-${chunkIndex}` where
 * documentId is a UUID-style id; 256 chars is generous and matches the
 * repo's identifier scale. */
const PK_MAX_LENGTH = 256;
const PK_FIELD = "id";
/** Collection name cap (Milvus limit is 255 chars); workspace `table`
 * values are `ws-<uuid>`-style ids well under it. */
const COLLECTION_NAME_MAX_LENGTH = 255;
/** The metadata JSON field name carrying the full VectorMetadata blob. */
const METADATA_FIELD = "metadata";
// Scalar fields mirrored out of the metadata blob so Milvus filter
// expressions (and their indexes) use them: workspaceId, documentId,
// documentType, documentCreatedAtMs (+ the PK `id` + the `vector` field).
/** getByDocumentId fetch cap — a document's chunks are bounded by the
 * chunker; 4096 is a safe ceiling (matches Milvus default max query limit). */
const GET_BY_DOCUMENT_LIMIT = 4096;
const RETRY_OPTIONS = { maxRetries: 3, baseDelayMs: 500 } as const;

/** Minimal structural mirrors of the SDK types we consume (kept local so the
 * provider's public surface stays independent of the SDK's type file). */
interface MilvusResStatus {
  error_code: string | number;
  reason: string;
}
interface MilvusBoolResponse extends MilvusResStatus {
  value: boolean;
}
interface MilvusClientLike {
  connectPromise: Promise<unknown>;
  checkHealth(): Promise<{ isHealthy: boolean; reasons: string[] }>;
  hasCollection(data: { collection_name: string }): Promise<MilvusBoolResponse>;
  createCollection(data: {
    collection_name: string;
    fields: Array<Record<string, unknown>>;
    index_params: Array<Record<string, unknown>>;
    enable_dynamic_field: false;
  }): Promise<MilvusResStatus>;
  loadCollectionSync(data: { collection_name: string }): Promise<MilvusResStatus>;
  getLoadState(data: { collection_name: string }): Promise<MilvusResStatus & { state: string }>;
  upsert(data: {
    collection_name: string;
    data: Array<Record<string, unknown>>;
  }): Promise<MilvusResStatus>;
  delete(data: {
    collection_name: string;
    filter: string;
    exprValues: Record<string, unknown>;
  }): Promise<MilvusResStatus>;
  search(data: {
    collection_name: string;
    data: number[][];
    limit?: number;
    filter?: string;
    exprValues?: Record<string, unknown>;
    output_fields?: string[];
    consistency_level?: string;
  }): Promise<MilvusResStatus & { results: Array<Record<string, any>> }>;
  query(data: {
    collection_name: string;
    filter: string;
    exprValues?: Record<string, unknown>;
    output_fields?: string[];
    limit?: number;
    consistency_level?: string;
  }): Promise<MilvusResStatus & { data: Array<Record<string, any>> }>;
  closeConnection(): Promise<unknown>;
  releaseCollection(data: { collection_name: string }): Promise<MilvusResStatus>;
  dropCollection(data: { collection_name: string }): Promise<MilvusResStatus>;
  renameCollection(data: {
    collection_name: string;
    new_collection_name: string;
  }): Promise<MilvusResStatus>;
}

type MilvusSdkModule = {
  MilvusClient: new (config: {
    address: string;
    token?: string;
    timeout?: number;
    logLevel?: string;
    /** SDK 3.0.x TelemetryConfig — defaults to enabled; we pin it off. */
    telemetry?: { enabled?: boolean };
  }) => MilvusClientLike;
  ErrorCode: Record<string, string>;
  LoadState: Record<string, string>;
};

/**
 * Builds a Milvus scalar-filter template string + the template values map.
 * Everything rides {placeholders} + exprValues (SDK parameterized filters) —
 * values are never interpolated into the expression string.
 */
function buildFilterTemplate(filter?: Record<string, any>): {
  filter: string;
  exprValues: Record<string, unknown>;
} {
  const values: Record<string, unknown> = {};
  const clauses: string[] = [];

  // T-260830-03 — the workspaceId predicate stays MANDATORY: filters only
  // narrow, never widen. A missing workspaceId would leak the whole
  // collection (T-223-03).
  const workspaceId = filter?.workspaceId;
  if (!workspaceId || typeof workspaceId !== "string") {
    throw new Error("Milvus search requires a workspaceId filter (mandatory narrowing arm)");
  }
  values.wsId = workspaceId;
  clauses.push("workspaceId == {wsId}");

  const documentId = filter?.documentId;
  if (documentId && typeof documentId === "string") {
    values.docId = documentId;
    clauses.push('documentId == {docId}');
  }

  // Phase 278 (RBAC-04, D-10): documentId allowlist via parameterized IN arm.
  if (Array.isArray(filter?.documentIds) && filter.documentIds.length > 0) {
    values.docIds = filter.documentIds.map((id: unknown) => String(id));
    clauses.push("documentId IN {docIds}");
  }

  if (Array.isArray(filter?.documentTypes) && filter.documentTypes.length > 0) {
    values.docTypes = filter.documentTypes.map((t: unknown) => String(t));
    clauses.push("documentType IN {docTypes}");
  }

  // Audit fix: ISO fallback when the *Ms mirrors are absent.
  const dateFromMs = Number.isFinite(Number(filter?.dateFromMs))
    ? Number(filter?.dateFromMs)
    : typeof filter?.dateFrom === "string"
      ? Date.parse(filter.dateFrom)
      : NaN;
  const dateToMs = Number.isFinite(Number(filter?.dateToMs))
    ? Number(filter?.dateToMs)
    : typeof filter?.dateTo === "string"
      ? Date.parse(filter.dateTo)
      : NaN;
  if (Number.isFinite(dateFromMs)) {
    values.dateFromMs = dateFromMs;
    clauses.push("documentCreatedAtMs >= {dateFromMs}");
  }
  if (Number.isFinite(dateToMs)) {
    values.dateToMs = dateToMs;
    clauses.push("documentCreatedAtMs <= {dateToMs}");
  }

  return { filter: clauses.join(" AND "), exprValues: values };
}

function collectionNameOrThrow(table: string): string {
  if (!table || typeof table !== "string" || table.length > COLLECTION_NAME_MAX_LENGTH) {
    throw new Error(`Milvus collection name invalid: "${String(table).slice(0, 24)}…"`);
  }
  return table;
}

function isAlreadyExists(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /already\s+exist/i.test(text);
}

function isCollectionNotExists(err: unknown): boolean {
  const text = err instanceof Error ? err.message : String(err);
  return /not\s+exist|does\s+not\s+exist|not\s+found|CollectionNotExists/i.test(text);
}

/**
 * Milvus SDK response-shape normalization (live twin catch, 2026-10-07 UAT):
 * READ arms (search/query) NEST the status ({status:{error_code,reason},...} —
 * SearchResults/QueryResults extend resStatusResponse), while WRITE arms
 * (createCollection → ResStatus directly; upsert/delete → MutationResult with
 * status nested) differ arm by arm. Accept both so a SUCCESS response is
 * never misread as a failure (and a failure never reports `undefined`).
 */
function statusOf(response: unknown): { error_code: string | number; reason?: string } {
  const s = (response as { status?: { error_code?: string | number; reason?: string } } | null)
    ?.status ?? (response as { error_code?: string | number; reason?: string } | null) ?? {};
  return {
    error_code: s.error_code as string | number,
    reason: s.reason as string | undefined,
  };
}

function statusSuccess(response: unknown): boolean {
  return statusOf(response).error_code === "Success";
}

/**
 * Maps a Milvus row ({id, score, metadata: {...}}) to the shared
 * VectorSearchResult shape. The metadata JSON field round-trips the full
 * VectorMetadata (chunkId included).
 */
function rowToSearchResult(row: Record<string, any>): VectorSearchResult {
  const metadata = (row.metadata ?? {}) as Record<string, any>;
  return {
    id: String(row.id),
    score: typeof row.score === "number" ? row.score : 0,
    metadata: metadata as never,
    text: typeof metadata.chunkText === "string" ? metadata.chunkText : undefined,
  };
}

export class MilvusProvider implements VectorStoreProvider {
  private client: MilvusClientLike | null = null;
  private initializing: Promise<void> | null = null;
  /** Per-instance loaded-state memo (Collections are loaded on demand). */
  private loadedCollections = new Set<string>();

  constructor(
    private url: string,
    private apiKey?: string,
  ) {
    if (!url) {
      throw new Error("MilvusProvider requires a URL (MILVUS_URL / VECTOR_DB_URL)");
    }
    this.url = url.replace(/\/$/, "");
  }

  /** Address with NO credentials baked in — safe for error messages. */
  private get displayAddress(): string {
    return this.url;
  }

  /**
   * Status-checked existence probe — a REAL hasCollection failure throws
   * (never mistaken for a ghost collection). Ghost (value:false) is a normal
   * resolution: callers keep their idempotent empty-arm semantics.
   */
  private async hasCollectionSafe(collectionName: string): Promise<boolean> {
    const res = await withRetry(
      () => this.client!.hasCollection({ collection_name: collectionName }),
      RETRY_OPTIONS,
    );
    if (!statusSuccess(res)) {
      throw new Error(
        `Milvus hasCollection failed for "${collectionName}": ${statusOf(res).reason}`,
      );
    }
    return Boolean(res.value);
  }

  async initialize(): Promise<void> {
    if (this.client) return;
    if (this.initializing) {
      await this.initializing;
      return;
    }

    this.initializing = (async () => {
      const sdk = (await import("@zilliz/milvus2-sdk-node")) as unknown as MilvusSdkModule;
      // Air-gap posture: NO `trace` key is ever set (a truthy trace value would
      // install the SDK's OTel interceptor — see GrpcClient.js:74-80). SDK
      // 3.0.x HAS client telemetry and defaults it to enabled
      // (ClientTelemetry.js `config.enabled ?? true`), so we explicitly disable
      // it: no heartbeat/telemetry egress leaves for the Milvus endpoint.
      // Pinned by milvusProvider.test.ts construction assertions.
      this.client = new sdk.MilvusClient({
        address: this.url,
        ...(this.apiKey ? { token: this.apiKey } : {}),
        timeout: 5000,
        logLevel: "warn",
        telemetry: { enabled: false },
      });
      try {
        await this.client.connectPromise;
        const health = await this.client.checkHealth();
        if (!health.isHealthy) {
          throw new Error(
            `Milvus provider reports unhealthy server at ${this.displayAddress}: ${health.reasons?.join("; ") || "no reason returned"}`,
          );
        }
      } catch (err: any) {
        this.client = null;
        this.initializing = null;
        const message = err instanceof Error ? err.message : String(err);
        // Fail-loud with the REAL cause (never fail-silent); the message carries
        // the address only — never the token (T-195-05: log provider+outcome,
        // never material).
        throw new Error(
          `Milvus provider unreachable at ${this.displayAddress}: ${message}`,
          { cause: err },
        );
      }
      logger.info(`[vector-store] Milvus connected at ${this.displayAddress}`);
    })();

    await this.initializing;
  }

  /** Health probe for the server-side connection test (vectorDbProbeService). */
  async checkHealth(): Promise<void> {
    await this.initialize();
    // initialize() already ran checkHealth on a healthy path.
  }

  /**
   * Idempotent collection ensure — mirrors QdrantProvider.ensureCollection
   * (check-then-act race; "already exists" is idempotent success).
   */
  private async ensureCollection(table: string, vectorSize: number): Promise<void> {
    const sdk = (await import("@zilliz/milvus2-sdk-node")) as unknown as MilvusSdkModule;
    await this.initialize();
    let exists: boolean;
    try {
      exists = await this.hasCollectionSafe(table);
    } catch (err: any) {
      if (isCollectionNotExists(err)) {
        exists = false;
      } else {
        throw new Error(
          `Milvus collection check failed for "${table}": ${err?.message ?? String(err)}`,
          { cause: err },
        );
      }
    }
    if (exists) return;

    await withRetry(
      async () => {
        try {
          const status = await this.client!.createCollection({
            collection_name: table,
            fields: [
              {
                name: "id",
                data_type: "VarChar",
                is_primary_key: true,
                autoID: false,
                max_length: PK_MAX_LENGTH,
              },
              { name: "vector", data_type: "FloatVector", dim: vectorSize },
              { name: "workspaceId", data_type: "VarChar", max_length: 64 },
              { name: "documentId", data_type: "VarChar", max_length: 64 },
              { name: "documentType", data_type: "VarChar", max_length: 64 },
              { name: "documentCreatedAtMs", data_type: "Int64" },
              { name: METADATA_FIELD, data_type: "JSON" },
            ],
            index_params: [
              {
                field_name: "vector",
                index_type: "HNSW",
                metric_type: "COSINE",
                params: { M: 16, efConstruction: 256 },
              },
            ],
            enable_dynamic_field: false,
          });
          if (status.error_code !== "Success" && status.error_code !== sdk.ErrorCode.SUCCESS) {
            if (/already\s+exist/i.test(status.reason || "")) return; // concurrent create — idempotent
            throw new Error(`Milvus createCollection failed: ${status.reason}`);
          }
        } catch (err: any) {
          if (isAlreadyExists(err)) {
            logger.info(
              `[vector-store] Milvus collection "${table}" already exists (concurrent create)`,
            );
            return;
          }
          throw err;
        }
      },
      RETRY_OPTIONS,
    );

    logger.info(`[vector-store] Ensured Milvus collection "${table}" with vector size ${vectorSize}`);

    // Load after create (loadCollection is required before search/query).
    try {
      await this.client!.loadCollectionSync({ collection_name: table });
      this.loadedCollections.add(table);
    } catch (err: any) {
      // Load failures surface on the next read attempt — do not fail the
      // ingest here (rows persist without load).
      this.loadedCollections.delete(table);
      logger.warn(
        `[vector-store] Milvus loadCollection after create for "${table}" failed: ${err.message}`,
      );
    }
  }

  async addDocuments(table: string, documents: VectorDocument[]): Promise<void> {
    if (documents.length === 0) return; // empty-input edge: no-op, never an error
    const firstDoc = documents[0]!;
    const vectorSize = firstDoc.values.length;
    await this.ensureCollection(table, vectorSize);

    const rows = documents.map((doc) => ({
      id: doc.id, // PK = the logical chunk id — no uuidv5 mapping
      vector: doc.values,
      workspaceId: doc.metadata.workspaceId,
      documentId: doc.metadata.documentId,
      documentType: doc.metadata.documentType ?? "",
      // Int64 fields accept numeric values within the JS safe range; the
      // server normalizes the *Ms stamps (260830-ur9 idiom).
      documentCreatedAtMs: doc.metadata.documentCreatedAtMs ?? 0,
      metadata: { ...doc.metadata, chunkId: doc.id },
    }));

    await withRetry(
      async () => {
        const mutationResult = await this.client!.upsert({ collection_name: table, data: rows });
        // Fail-loud on a resolved-but-failed mutation (mai fail-silent): gRPC
        // resolves with an embedded status — a rejected promise can't be
        // assumed to carry server-side upsert failures.
        if (!statusSuccess(mutationResult)) {
          const status = statusOf(mutationResult);
          throw new Error(
            `Milvus upsert failed on "${table}": ${status.reason || "no reason returned"}`,
          );
        }
      },
      RETRY_OPTIONS,
    );

    logger.info(`[vector-store] Added ${documents.length} vectors to Milvus collection "${table}"`);
  }

  async search(
    table: string,
    queryVector: number[],
    limit: number = 5,
    filter?: Record<string, any>,
  ): Promise<VectorSearchResult[]> {
    const startedAt = Date.now();
    const rawDocumentIds = filter?.documentIds;
    const documentIds: string[] | undefined =
      rawDocumentIds === undefined
        ? undefined
        : Array.isArray(rawDocumentIds)
          ? rawDocumentIds.map((id: unknown) => String(id))
          : [];
    // Phase 278 (RBAC-04, D-10): an explicit empty allowlist is fail-closed —
    // zero results before calling Milvus.
    if (documentIds !== undefined && documentIds.length === 0) {
      this.logRetrievalFilter(true, 0, startedAt);
      return [];
    }

    const collectionName = collectionNameOrThrow(table);
    await this.initialize();
    // Ghost-collection arm: hasCollection pre-check — the SDK search on a
    // missing collection throws a RAW TypeError (null `.fields` in its internal
    // describeCollection); filter-builder/template arms never see it.
    if (!(await this.hasCollectionSafe(collectionName))) {
      logger.warn(
        `[vector-store] Milvus collection "${collectionName}" not found for search — nothing to read`,
      );
      if (documentIds !== undefined) this.logRetrievalFilter(false, 0, startedAt);
      return [];
    }
    await this.ensureLoaded(collectionName);

    const { filter: template, exprValues } = buildFilterTemplate(filter);

    try {
      const response = await withRetry(
        () =>
          this.client!.search({
            collection_name: collectionName,
            data: [queryVector],
            limit,
            filter: template,
            exprValues,
            output_fields: [PK_FIELD, METADATA_FIELD],
            // Read-after-write guarantee (research-locked pitfall): without
            // Strong the Bounded default can hide freshly inserted rows.
            consistency_level: "Strong",
          }),
        RETRY_OPTIONS,
      );
      const status = statusOf(response);
      if (status.error_code !== "Success") {
        if (isCollectionNotExists(status.reason)) {
          logger.warn(
            `[vector-store] Milvus collection "${collectionName}" not found for search — nothing to read`,
          );
          if (documentIds !== undefined) this.logRetrievalFilter(false, 0, startedAt);
          return [];
        }
        throw new Error(`Milvus search failed on "${collectionName}": ${status.reason}`);
      }
      const mapped = response.results.map(rowToSearchResult);
      if (documentIds !== undefined) {
        const allowed = new Set(documentIds);
        const filtered = mapped
          .filter((r) => allowed.has(String(r.metadata?.documentId ?? "")))
          .slice(0, limit);
        this.logRetrievalFilter(false, filtered.length, startedAt);
        return filtered;
      }
      return mapped;
    } catch (err: any) {
      if (isCollectionNotExists(err)) {
        logger.warn(
          `[vector-store] Milvus collection "${collectionName}" not found for search — nothing to read`,
        );
        if (documentIds !== undefined) this.logRetrievalFilter(false, 0, startedAt);
        return [];
      }
      throw err;
    }
  }

  /** Structured, content-free retrieval filter outcome log (AI-SPEC §7). */
  private logRetrievalFilter(filterEmpty: boolean, resultCount: number, startedAt: number): void {
    logger.debug("Collector retrieval filter", {
      provider: "milvus",
      filterPresent: true,
      filterEmpty,
      fallbackUsed: false,
      resultCount,
      durationMs: Date.now() - startedAt,
    });
  }

  async deleteByDocumentId(table: string, documentId: string): Promise<void> {
    await this.deleteByExpression(table, (values) => {
      values.docId = documentId;
      return "documentId == {docId}";
    }, `document ${documentId}`);
  }

  async deleteByWorkspaceId(table: string, workspaceId: string): Promise<void> {
    await this.deleteByExpression(table, (values) => {
      values.wsId = workspaceId;
      return "workspaceId == {wsId}";
    }, `workspace ${workspaceId}`);
  }

  /**
   * Delete an entire collection (workspace) — NOT part of the shared contract
   * but used by callers that purge whole workspace rows (Qdrant parity would
   * delete points by filter; a full drop is the Milvus-native equivalent and
   * cheaper than pointwise deletes at workspace scale). Exposed for the
   * archive-consistency flows that already exist.
   */
  async dropCollection(table: string): Promise<void> {
    const collectionName = collectionNameOrThrow(table);
    await this.initialize();
    try {
      // release before drop (a loaded collection can block deletion variants)
      await this.client!.releaseCollection({ collection_name: collectionName }).catch(() => {});
      await withRetry(
        async () => {
          try {
            const status = await this.client!.dropCollection({
              collection_name: collectionName,
            });
            if (
              status &&
              status.error_code !== "Success" &&
              !/not\s+exist/i.test(status.reason || "")
            ) {
              throw new Error(`Milvus dropCollection failed: ${status.reason}`);
            }
          } catch (err: any) {
            if (isCollectionNotExists(err) || /not\s+exist/i.test(err?.message ?? "")) return;
            throw err;
          }
        },
        RETRY_OPTIONS,
      );
    } finally {
      this.loadedCollections.delete(collectionName);
    }
    logger.info(`[vector-store] Dropped Milvus collection "${collectionName}"`);
  }

  /** Rename a collection after a workspace rename (absent source → noop). */
  async renameTable(oldTable: string, newTable: string): Promise<void> {
    if (oldTable === newTable) return;
    const oldName = collectionNameOrThrow(oldTable);
    const newName = collectionNameOrThrow(newTable);
    await this.initialize();
    if (!(await this.hasCollectionSafe(oldName))) {
      logger.info(`[vector-store] rename noop — Milvus collection "${oldName}" not found`);
      return;
    }
    const status = await withRetry(
      () =>
        this.client!.renameCollection({
          collection_name: oldName,
          new_collection_name: newName,
        }),
      RETRY_OPTIONS,
    );
    if (!statusSuccess(status)) {
      throw new Error(`Milvus renameCollection failed: ${statusOf(status).reason}`);
    }
    this.loadedCollections.delete(oldName);
    logger.info(`[vector-store] Renamed Milvus collection "${oldName}" → "${newName}"`);
  }

  /**
   * Shared delete arm — the expression template + values come from the
   * caller (never user input interpolated raw). A missing collection is an
   * idempotent success (Qdrant 404 sentinel arm parity).
   */
  private async deleteByExpression(
    table: string,
    build: (values: Record<string, unknown>) => string,
    subject: string,
  ): Promise<void> {
    const collectionName = collectionNameOrThrow(table);
    await this.initialize();

    let exists: boolean;
    try {
      exists = await this.hasCollectionSafe(collectionName);
    } catch (err: any) {
      if (isCollectionNotExists(err)) {
        exists = false;
      } else {
        throw new Error(
          `Milvus collection check failed for delete ("${collectionName}"): ${err.message}`,
          { cause: err },
        );
      }
    }
    if (!exists) {
      logger.warn(
        `[vector-store] Milvus collection "${collectionName}" not found for delete (${subject}) — nothing to purge`,
      );
      return;
    }

    const values: Record<string, unknown> = {};
    const filter = build(values);
    await withRetry(
      async () => {
        const mutationResult = await this.client!.delete({
          collection_name: collectionName,
          filter,
          exprValues: values,
        });
        // Fail-loud on a resolved-but-failed delete; a not-exist reason is the
        // idempotent no-purge arm (ghost-collection parity).
        if (!statusSuccess(mutationResult)) {
          const status = statusOf(mutationResult);
          if (isCollectionNotExists(status.reason)) return;
          throw new Error(
            `Milvus delete failed on "${collectionName}": ${status.reason || "no reason returned"}`,
          );
        }
      },
      RETRY_OPTIONS,
    );
    this.loadedCollections.delete(collectionName); // delete invalidates the loaded snapshot
    logger.info(`[vector-store] Deleted Milvus vectors for ${subject}`);
  }

  /**
   * Retrieve all chunks for a document (metadata-only filter, no vector
   * query) — used by the FTS re-index/reembed flows. Parity with the
   * Qdrant twin: neutral score, full metadata round-trip.
   */
  async getByDocumentId(
    table: string,
    documentId: string,
    workspaceId: string,
  ): Promise<VectorSearchResult[]> {
    const collectionName = collectionNameOrThrow(table);
    await this.initialize();
    // Ghost-collection arm (same pre-check as search — query on a missing
    // collection resolves empty / throws the SDK's null-schema TypeError).
    if (!(await this.hasCollectionSafe(collectionName))) {
      logger.warn(
        `[vector-store] Milvus collection "${collectionName}" not found for getByDocumentId`,
      );
      return [];
    }

    try {
      const response = await withRetry(
        () =>
          this.client!.query({
            collection_name: collectionName,
            filter: "workspaceId == {wsId} AND documentId == {docId}",
            exprValues: { wsId: workspaceId, docId: documentId },
            output_fields: [METADATA_FIELD],
            limit: GET_BY_DOCUMENT_LIMIT,
            consistency_level: "Strong",
          }),
        RETRY_OPTIONS,
      );
      const status = statusOf(response);
      if (status.error_code !== "Success") {
        if (isCollectionNotExists(status.reason)) {
          logger.warn(
            `[vector-store] Milvus collection "${collectionName}" not found for getByDocumentId: ${status.reason}`,
          );
          return [];
        }
        throw new Error(`Milvus query failed on "${collectionName}": ${status.reason}`);
      }
      return response.data.map((row) => ({
        id: String(row.id ?? row.pk ?? ""),
        // Neutral score — metadata-only retrieval (Qdrant twin semantics).
        score: 0,
        metadata: (row[METADATA_FIELD] ?? {}) as never,
        text: typeof row[METADATA_FIELD]?.chunkText === "string" ? row[METADATA_FIELD].chunkText : undefined,
      }));
    } catch (err: any) {
      if (isCollectionNotExists(err)) {
        logger.warn(
          `[vector-store] Milvus collection "${collectionName}" not found for getByDocumentId: ${err?.message}`,
        );
        return [];
      }
      throw err;
    }
  }

  /** Load-on-demand read path (loaded-state memoized per instance). */
  private async ensureLoaded(collectionName: string): Promise<void> {
    if (this.loadedCollections.has(collectionName)) return;
    try {
      const state = await this.client!.getLoadState({ collection_name: collectionName });
      if (state.state === "LoadStateLoaded") {
        this.loadedCollections.add(collectionName);
        return;
      }
      if (state.state === "LoadStateNotExist" || isCollectionNotExists(state.reason ?? "")) {
        // Caller will surface empty results via the not-exists arm in search.
        return;
      }
    } catch (err: any) {
      if (isCollectionNotExists(err)) return;
      // A transient load-state failure should not break the search — we
      // fall through and try to load explicitly.
      logger.warn(
        `[vector-store] Milvus getLoadState("${collectionName}") failed: ${err.message}`,
      );
    }
    await withRetry(
      () => this.client!.loadCollectionSync({ collection_name: collectionName }),
      RETRY_OPTIONS,
    );
    this.loadedCollections.add(collectionName);
  }
}