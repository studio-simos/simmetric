// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import express, { Router } from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import axios from "axios";
import crypto from "crypto";
import { getEnv } from "../config/env";
import { logger } from "../utils/logger";
import { getUniqueFilePath } from "../utils/fileUtils";
import { parseFile, parseYoutubeUrl } from "../services/parser";
import { chunkText } from "../services/chunker";
import {
  getEmbeddingProvider,
  checkEmbeddingModelAvailability,
  getLastEmbeddingConfig,
} from "../services/embeddings";
import { getVectorStore, type VectorDocument } from "../services/vectorStore";
import { getReranker } from "../services/reranker";
import { IngestResponseSchema, ReembedRequestSchema, WikiPagesIngestSchema, memoryIndexSyncSchema, workspaceCollectionRenameSchema, IngestQueryRequestSchema, IngestDeleteRequestSchema, IngestUploadBodySchema, RerankRequestSchema, archivePageParseRequestSchema, sanitizeFileName, deriveDocumentName, DEFAULT_UPLOAD_SIZE_MB } from "@simmetric-chat/shared";

/**
 * Notify the server of document processing status.
 * Best-effort — failures are logged but don't block the response.
 * quick 260918-p3h (D-2): optional `progress` 5th parameter — the collector
 * reports boundary %s (25 parse / 40 chunk / per-embed-slice / 95 stored) on
 * its "processing" notifies; terminal notifies omit it.
 */
async function notifyServerStatus(
  documentId: string,
  status: string,
  chunkCount?: number,
  statusMessage?: string,
  progress?: number,
  /** Phase 216 (COST-01/03, D-02): cloud-embedding metering usage — rides
   * ONLY the completion terminal notify (the settle arm keys on the hold by
   * documentId). Additive/optional: local/ollama arms omit (never metered). */
  usage?: { embeddingTokens: number; model: string; providerId: string },
  /** Phase 221 (D-05): the collector's own remote-call receipt — emitted
   * only for REMOTE arms; the server persists one origin="collector" row. */
  privacy?: { online: boolean; provider?: string; model?: string; bytes?: number },
  /** Phase 37 (MONEY-07): opaque dispatch identity echoed from the ingest
   * form; included on the terminal notify body only when present. */
  dispatchId?: string,
) {
  const env = getEnv();
  try {
    await axios.put(`${env.SERVER_URL}/api/documents/${documentId}/status`, {
      status,
      ...(chunkCount !== undefined && { chunkCount }),
      ...(statusMessage && { statusMessage }),
      ...(progress !== undefined && { progress }),
      ...(usage && { usage }),
      ...(privacy && { privacy }),
      ...(dispatchId ? { dispatchId } : {}),
    }, {
      timeout: 5000,
      headers: {
        "X-Collector-Secret": env.COLLECTOR_SECRET,
      },
    });
  } catch (err: any) {
    logger.warn(`[ingest] Failed to notify server of status ${status} for ${documentId}: ${err.message}`);
  }
}

/**
 * quick 260918-p3h (D-3): cancellation poll against the server's
 * secret-authed GET /api/documents/:documentId/status. FAIL-OPEN: any error
 * (network, non-2xx, timeout) returns false — a poll failure must NEVER
 * fail the ingest; the server-side race guards own correctness.
 */
async function isDocumentCancelled(documentId: string): Promise<boolean> {
  const env = getEnv();
  try {
    const response = await axios.get(`${env.SERVER_URL}/api/documents/${documentId}/status`, {
      timeout: 5000,
      headers: {
        "X-Collector-Secret": env.COLLECTOR_SECRET,
      },
    });
    return response.data?.status === "cancelled";
  } catch (err: any) {
    logger.info(`[ingest] Cancellation poll failed for ${documentId} (fail-open): ${err.message}`);
    return false;
  }
}

/**
 * quick 260918-p3h (D-3): cooperative cancellation signal — thrown at the
 * checked unit-of-work boundaries; the handler's catch converts it into a
 * 200 { status: "cancelled" } response (NO failed notify).
 */
class IngestCancelledError extends Error {
  constructor(message = "Ingest cancelled by user") {
    super(message);
    this.name = "IngestCancelledError";
  }
}

const ALLOWED_MIME_TYPES = [
  "application/pdf",
  "text/markdown",
  "text/plain",
  "text/csv",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];

const UPLOADS_DIR = "storage/uploads/";

// Ensure the multer destination exists at module load — diskStorage does not
// create the directory, so a missing storage/uploads/ (fresh clone, wiped
// storage dir) made EVERY upload fail with ENOENT → 500. Mirrors the server's
// DRAFTS_DIR mkdirSync at uploads.ts:64.
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const uniquePath = getUniqueFilePath(UPLOADS_DIR, file.originalname);
    cb(null, path.basename(uniquePath));
  },
});

const upload = multer({
  storage,
  // MAX_UPLOAD_SIZE_MB (default 100) — mirrors the server's env schema (same
  // key, same semantics; see collector/src/config/env.ts). The ?? fallback
  // follows the consumption convention documented there (unreachable in prod
  // via the Zod default; tolerates partial env mocks — multer 2.4 validates
  // limits at construction).
  limits: { fileSize: (getEnv().MAX_UPLOAD_SIZE_MB ?? DEFAULT_UPLOAD_SIZE_MB) * 1024 * 1024 },
  fileFilter(_req, file, cb) {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowedExts = [".pdf", ".md", ".txt", ".csv", ".docx", ".xlsx", ".pptx"];

    if (ALLOWED_MIME_TYPES.includes(file.mimetype) || allowedExts.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`Unsupported file type: ${file.mimetype} (${ext}). Allowed: PDF, MD, CSV, DOCX, XLSX, PPTX`));
    }
  },
});

// Upload rate limiting removed: the collector is an internal microservice and
// every mutating route is already gated by `requireCollectorSecret`. A per-IP
// cap of 10/min throttled legitimate bulk archive imports (all server traffic
// shares one IP). The secret check is the real authz boundary.

const router = Router();

/**
 * S-251-02 (Phase 252): per-route JSON body parsers.
 *
 * These are mounted on each route that reads `req.body`, ALWAYS as the second
 * entry in the chain — after `requireCollectorSecret`. Mounting them at the
 * application or router level would parse the body before the secret is
 * checked, which is exactly the defect being fixed (RESEARCH Pitfall 7: moving
 * `express.json` to `router.use` without reordering changes nothing).
 *
 * Two limits sized to the payload:
 *   - small (2 MB): `/ingest/query`, `/ingest/rerank`, `/ingest/youtube` —
 *     a query string, a candidate list, a URL;
 *   - large (50 MB): `/ingest/reembed`, `/ingest/wiki-pages` — they carry
 *     whole document / wiki-page text.
 *
 * `/ingest` and `/ingest/archive-page` are multipart and stay on multer;
 * `GET /ingest/chunks/:documentId`, `GET /health` and the DELETE routes take
 * no body and therefore no parser.
 */
const jsonBodySmall = express.json({ limit: "2mb" });
const jsonBodyLarge = express.json({ limit: "50mb" });

/**
 * Build a human-readable collection/table name for Qdrant/LanceDB.
 *
 * Format: `ws_{sanitizedName}_{shortUuid}` when both name and ID are available.
 * Falls back to `ws_{uuid}` when only the ID is known (legacy format, still valid).
 * Global workspace and wiki pages use fixed names.
 *
 * The UUID-prefix ensures uniqueness even when two workspaces share the same name.
 * The sanitization strips non-alphanumeric chars and truncates to 30 chars.
 */
function buildCollectionName(workspaceId: string, workspaceName?: string): string {
  if (!workspaceId || workspaceId === "global") return "global";
  if (workspaceId.startsWith("archive:")) return "wiki_pages";
  // Audit fix: the per-user-per-workspace memory namespace is a collection
  // name in its own right (never a `ws_<id>` workspace), matching the
  // documented `user_memory_<userId>_<workspaceId>` contract shared by the
  // memory sync writer and the recall/memory_search readers.
  if (workspaceId.startsWith("user_memory_")) return workspaceId;

  if (workspaceName) {
    const sanitized = workspaceName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30) || "workspace";
    const shortId = workspaceId.slice(0, 8);
    return `ws_${sanitized}_${shortId}`;
  }

  return `ws_${workspaceId}`;
}

/**
 * Safe-character allowlist for ids that are interpolated into LanceDB SQL
 * `where()` / `delete()` predicates (CR-01). Permits the characters used by
 * every legitimate id shape in this system — bare UUIDs (`a1b2-...`), the
 * `global` table name, the `archive:<uuid>` wiki prefix, and the `ws-<n>`
 * synthetic ids used in tests — while rejecting every SQL-injection payload:
 * single quotes (`x' OR '1'='1`), semicolons, parentheses, whitespace, and
 * other SQL metacharacters are all outside this set. This is the primary
 * boundary; `escapeSqlLiteral` in vectorStore.ts is the defense-in-depth
 * backstop that neutralizes a quote even if it slips through.
 */
const SAFE_ID_RE = /^[A-Za-z0-9_:-]+$/;

/**
 * Validate a workspaceId before it is interpolated into a LanceDB SQL filter.
 * Allowed shapes: `global`, a bare UUID, or `archive:<uuid>`. Any value
 * containing a quote or other SQL metacharacter is rejected with a 400 here.
 */
function isValidWorkspaceId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

/** Validate a document/page id contains only safe characters before it reaches a SQL filter. */
function isValidDocumentId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

/**
 * Constant-time comparison of the X-Collector-Secret header against the
 * configured secret (WR-04). String `!==` short-circuits on the first
 * differing byte, leaking the secret length/prefix via timing. The reembed
 * endpoint is destructive (rewrites vectors), so the shared secret follows
 * the same timing-safe discipline already used for API keys.
 */
function secretEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Express middleware that enforces a valid X-Collector-Secret header (WR-05).
 *
 * The collector is an internal service reached over HTTP from the server; any
 * client that can reach port 3210 could otherwise read, write, or delete
 * vectors. The secret therefore gates every route on this router — `POST
 * /ingest`, `POST /ingest/query`, `GET /ingest/chunks/:documentId`, `POST
 * /ingest/rerank`, `POST /ingest/reembed`, `POST /ingest/youtube`, `POST
 * /ingest/wiki-pages`, `POST /ingest/archive-page`, `DELETE
 * /ingest/:documentId`, `DELETE /ingest/wiki-pages/:pageId`. Uses
 * `secretEquals` (constant-time) per WR-04.
 *
 * `GET /health` is the single deliberate exception: a liveness probe that
 * requires a credential breaks orchestrator probes and any Compose
 * `healthcheck` added later, and the handler returns no data beyond a status
 * line. At runtime the effective `/api/health` handler is the one registered
 * in `src/index.ts` before this router.
 *
 * quick 261027-kfn retired the earlier "read-only routes are protected at the
 * network layer" argument. `docker/docker-compose.yml` publishes no collector
 * port, but any container on the same Docker network could still read vectors
 * for any `workspaceId` it named with no credential, while the same caller was
 * refused the moment it tried to mutate: the `expose`-only port topology is
 * defence in depth, not an authorisation boundary. Every in-tree caller now
 * sends the header — `services/hybridSearchService.ts`,
 * `services/rerankService.ts`, `agent/mcpServer.ts`, `routes/system.ts`,
 * `agent/memoryService.ts`, `agent/builtinSkills.ts`,
 * `agent/memoryRetrieval.ts`, plus the `scripts/inspect-rag.ts` and
 * `scripts/inspect-embeddings.ts` maintenance tools.
 */
function requireCollectorSecret(req: any, res: any, next: any): void {
  const env = getEnv();
  const presented = String(req.headers["x-collector-secret"] ?? "");
  if (!secretEquals(presented, env.COLLECTOR_SECRET)) {
    res.status(401).json({ error: "Invalid collector secret" });
    return;
  }
  next();
}

// Health check
router.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "collector" });
});

// GET /api/ingest/chunks/:documentId — retrieve all chunks for a document from the vector store
router.get("/ingest/chunks/:documentId", requireCollectorSecret, async (req, res) => {
  try {
    const { documentId } = req.params;
    const workspaceId = String(req.query.workspaceId || "global");
    const workspaceName = typeof req.query.workspaceName === "string" ? req.query.workspaceName : undefined;

    // Boundary validation (CR-01): reject non-UUID ids before they reach a
    // LanceDB SQL `where()` clause. Without this, a caller can submit
    // `documentId = "x' OR '1'='1"` to read chunks across documents.
    if (!isValidDocumentId(documentId)) {
      return res.status(400).json({ error: "Invalid documentId (UUID required)" });
    }
    if (!isValidWorkspaceId(workspaceId)) {
      return res.status(400).json({ error: "Invalid workspaceId" });
    }

    const tableName = buildCollectionName(workspaceId, workspaceName);

    const vectorStore = await getVectorStore();
    const results = await vectorStore.getByDocumentId(tableName, documentId, workspaceId);

    const chunks = results.map((r, i) => ({
      chunkIndex: r.metadata.chunkIndex ?? i,
      chunkText: r.metadata.chunkText || r.text || "",
      paragraph: r.metadata.paragraph ?? undefined,
      charStart: r.metadata.charStart ?? undefined,
      charEnd: r.metadata.charEnd ?? undefined,
    }));

    res.json({ documentId, chunkCount: chunks.length, chunks });
  } catch (err: any) {
    logger.error("[ingest] Chunk retrieval failed", { error: err.message });
    res.status(500).json({ error: "Chunk retrieval failed", details: err.message });
  }
});

// POST /api/ingest — receive a document, parse, chunk, embed, and store
router.post("/ingest", requireCollectorSecret, upload.single("file"), async (req, res) => {
  // Hoisted so the catch block can notify the server of the failed documentId
  // even when the failure occurs after the body was parsed.
  let failedDocumentId: string | undefined;
  let failedDispatchId: string | undefined;
  try {
    // WR-06: validate the multipart form fields (multer populates req.body
    // from text fields). `ocrMode` is a strict enum — an invalid value is
    // 400'd instead of silently falling through to an empty parse result.
    const parsedBody = IngestUploadBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: "Invalid ingest request",
        details: parsedBody.error.flatten().fieldErrors,
      });
    }
    const { documentId, workspaceId, workspaceName, embeddingModel, docType, ocrModel, ocrMode, ocrSkipped: bodyOcrSkipped, dispatchId } = parsedBody.data;
    failedDocumentId = documentId;
    failedDispatchId = dispatchId;

    if (!req.file) {
      res.status(400).json({ error: "No file uploaded" });
      return;
    }

    logger.info(`[ingest] Processing document ${documentId}`, {
      workspaceId,
      embeddingModel,
      docType,
      ocrModel,
      originalName: req.file.originalname,
    });

    // quick 260918-p3h (D-3): cancellation check BEFORE parse — the earliest
    // boundary. Throw → catch → 200 {status:"cancelled"}.
    if (await isDocumentCancelled(documentId)) {
      throw new IngestCancelledError(`Ingest cancelled before parse for ${documentId}`);
    }

    // Step 1: Parse the document
    const parsed = await parseFile(req.file.path, req.file.originalname, ocrModel, ocrMode);
    logger.info(`[ingest] Parsed document: ${parsed.metadata.pages || "N/A"} pages, ${parsed.text.length} chars`);

    // quick 260918-p3h (D-2): boundary progress — 25% after parse.
    await notifyServerStatus(documentId, "processing", undefined, undefined, 25);

    // quick 260918-p3h (D-3): cancellation check AFTER parse.
    if (await isDocumentCancelled(documentId)) {
      throw new IngestCancelledError(`Ingest cancelled after parse for ${documentId}`);
    }

    // Step 2: Chunk the text
    const chunks = await chunkText(parsed.text, documentId, {
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    logger.info(`[ingest] Created ${chunks.length} chunks`);

    // quick 260918-p3h (D-2): boundary progress — 40% after chunking.
    await notifyServerStatus(documentId, "processing", undefined, undefined, 40);

    // quick 260918-p3h (D-3): cancellation check after chunking, before the
    // embed loop.
    if (await isDocumentCancelled(documentId)) {
      throw new IngestCancelledError(`Ingest cancelled after chunk for ${documentId}`);
    }

    // Step 3: Generate embeddings — SLICED loop (quick 260918-p3h, D-2/D-3):
    // slice size 64; per-slice cancellation check (throws
    // IngestCancelledError when the user cancelled) + per-slice progress
    // notify (40 + done/total * 50 → 40..90). embeddings[i] must line up
    // with chunks[i] for the VectorDocument mapping — accumulate in order,
    // NO reordering.
    const embeddingProvider = await getEmbeddingProvider(embeddingModel);
    const texts = chunks.map((c) => c.text);
    // Phase 216 (D-02): per-CALL usage capture — the provider cache may share
    // one instance across concurrent ingests, so per-call attribution is the
    // race-free shape. Local/ollama providers omit it (never metered).
    let embeddingUsagePromptTokens = 0;
    const EMBED_SLICE_SIZE = 64;
    const embeddings: number[][] = [];
    const collect = (call: Awaited<ReturnType<typeof embeddingProvider.embed>>) => {
      if (call.usage?.promptTokens) embeddingUsagePromptTokens += call.usage.promptTokens;
      embeddings.push(...call.embeddings);
    };
    if (texts.length === 0) {
      // Zero-chunk documents (image-only PDFs, empty files) — keep the old
      // single-call shape so the provider contract is exercised identically.
      collect(await embeddingProvider.embed(texts));
    } else {
      let done = 0;
      for (let i = 0; i < texts.length; i += EMBED_SLICE_SIZE) {
        // Cancel check FIRST on every slice boundary.
        if (await isDocumentCancelled(documentId)) {
          throw new IngestCancelledError(`Ingest cancelled during embed slice ${i / EMBED_SLICE_SIZE} for ${documentId}`);
        }
        const slice = texts.slice(i, i + EMBED_SLICE_SIZE);
        collect(await embeddingProvider.embed(slice));
        done += slice.length;
        await notifyServerStatus(
          documentId,
          "processing",
          undefined,
          undefined,
          40 + Math.round((done / texts.length) * 50),
        );
      }
    }
    logger.info(`[ingest] Generated ${embeddings.length} embeddings with model ${embeddingProvider.getModelName()}`);

    // Step 4: Store in vector DB with citation metadata.
    // 260830-ur9: stamp filterable metadata on every chunk — documentType (from
    // the parsed docType form field), documentCreatedAt (full UTC ISO string,
    // the server's canonical form) and its epoch-ms mirror used by Qdrant's
    // numeric range DSL. All chunks share the same stamp (document-level fact).
    // ONE instant for both fields: two independent calls (new Date() +
    // Date.now()) can straddle a millisecond boundary, and the pair then
    // describes two different moments — the ingest suite caught it as a 1 ms
    // mismatch (Expected …084, Received …085, run 40126418522).
    const documentCreatedNow = new Date();
    const documentCreatedAt = documentCreatedNow.toISOString();
    const documentCreatedAtMs = documentCreatedNow.getTime();
    const vectorStore = await getVectorStore();
    const tableName = buildCollectionName(workspaceId || "global", workspaceName);

    const documents: VectorDocument[] = chunks.map((chunk, i) => {
      const emb = embeddings[i];
      if (!emb) throw new Error(`Missing embedding at index ${i}`);
      return {
        id: `${documentId}-${i}`,
        values: emb,
        metadata: {
          documentId,
          workspaceId: workspaceId || "global",
          // Phase 211 (DOCS-01, D-09): the server-sent documentName field is
          // the row's exact display name — pass it through (re-validated by
          // the seam: single-line + control chars stripped + 255 cap), so RAG
          // citations match the stored Document.name verbatim. Fallback for
          // callers that do not send it: the legacy sanitized originalname
          // (quick 260808-vzm byte-identical).
          documentName: parsedBody.data.documentName
            ? deriveDocumentName({ fileName: parsedBody.data.documentName }, "upload")
            : sanitizeFileName(req.file!.originalname),
          chunkIndex: i,
          chunkText: chunk.text,
          paragraph: chunk.metadata.paragraph,
          charStart: chunk.metadata.charStart,
          charEnd: chunk.metadata.charEnd,
          // 260830-ur9 metadata filter stamps (RAG metadata filtering).
          documentType: docType,
          documentCreatedAt,
          documentCreatedAtMs,
        },
      };
    });

    await vectorStore.addDocuments(tableName, documents);
    logger.info(`[ingest] Stored ${documents.length} vectors in table "${tableName}"`);

    // quick 260918-p3h (D-2): boundary progress — 95% after storage (before
    // the completion notify).
    await notifyServerStatus(documentId, "processing", undefined, undefined, 95);

    // quick 260918-p3h (D-3): final check AFTER add — a cancellation here
    // triggers a best-effort purge of the just-written vectors through the
    // SAME deletion path the DELETE /api/ingest/:documentId route uses.
    if (await isDocumentCancelled(documentId)) {
      try {
        await vectorStore.deleteByDocumentId(tableName, documentId);
        logger.warn(`[ingest] Post-add cancellation — purged ${documents.length} vectors for ${documentId}`);
      } catch (purgeErr: any) {
        logger.warn(`[ingest] Post-add purge failed for ${documentId}: ${purgeErr.message}`);
      }
      throw new IngestCancelledError(`Ingest cancelled after store for ${documentId}`);
    }

    // Step 5: Clean up uploaded file
    try {
      fs.unlinkSync(req.file.path);
    } catch {
      // Ignore cleanup errors
    }

    // Step 6: Notify server of completion. Forward ocrSkipped (if the parser
    // set it) as the statusMessage so the server can surface the skip reason
    // to the user instead of silently completing with 0 chunks (CR-01 fix).
    // Audit fix: the dispatch's own ocrSkipped form field (the server knows
    // WHY it routed the file to text extraction — e.g. "Vision OCR failed",
    // "OCR skipped: disabled by config") wins over the parser's generic
    // fallback reason when supplied.
    const ocrSkipped = bodyOcrSkipped ?? parsed.metadata?.ocrSkipped;
    // Phase 216 (COST-01/03, D-02): the usage rides the COMPLETION notify —
    // the server settles the dispatch principal's hold with the REAL billing
    // tokens (one WorkspaceTokenUsage row, D-01). Local/ollama configs carry
    // no usage field at all (local-first: $0 real, never a fallback row).
    const embeddingConfig = getLastEmbeddingConfig();
    const completionUsage =
      embeddingUsagePromptTokens > 0 && embeddingConfig
        ? {
            embeddingTokens: embeddingUsagePromptTokens,
            model: embeddingProvider.getModelName(),
            providerId: embeddingConfig.providerId,
          }
        : undefined;
    // Phase 221 (D-05): the collector's privacy receipt — emitted ONLY for
    // REMOTE embedding arms (openai/anthropic config types); local ollama/
    // HF-local arms emit nothing (no invented rows server-side). Metadata
    // only — the collector never sends chunk text to the server for the
    // ledger (the payload lives server-side at the chat choke-points).
    const embeddingReceipt =
      embeddingConfig && (embeddingConfig.type === "openai" || embeddingConfig.type === "anthropic")
        ? {
            online: true,
            provider: embeddingConfig.providerId,
            model: embeddingProvider.getModelName(),
          }
        : undefined;
    await notifyServerStatus(documentId, "completed", chunks.length, ocrSkipped, undefined, completionUsage, embeddingReceipt, dispatchId);

    // Include chunk text so the server can populate PostgreSQL FTS (document_chunks.searchVector)
    const responseChunks = chunks.map((chunk, i) => ({
      chunkIndex: i,
      chunkText: chunk.text,
      paragraph: chunk.metadata.paragraph,
      charStart: chunk.metadata.charStart,
      charEnd: chunk.metadata.charEnd,
    }));

    const responsePayload = {
      documentId,
      chunkCount: chunks.length,
      chunks: responseChunks,
      embeddingModel: embeddingProvider.getModelName(),
      table: tableName,
      status: "processed" as const,
      // Surface the skip reason at the producer boundary (CR-01/WR-01 fix):
      // previously declared in IngestResponseSchema but never populated.
      ...(ocrSkipped ? { ocrSkipped } : {}),
    };

    // Producer-side contract validation — mirrors wiki-pages safeParse pattern
    // at :423-427. If the payload we're about to send drifts from the shared
    // schema, fail loudly rather than silently sending a malformed body to the
    // server (Bug B hardening).
    const contractCheck = IngestResponseSchema.safeParse(responsePayload);
    if (!contractCheck.success) {
      logger.error("[ingest] contract violation (producer)", {
        issues: contractCheck.error.flatten().fieldErrors,
      });
      await notifyServerStatus(documentId, "failed", undefined, "ingest contract violation (producer)", undefined, undefined, undefined, dispatchId);
      return res.status(500).json({ error: "Ingest contract violation (producer)" });
    }

    res.json(responsePayload);
  } catch (err: any) {
    // quick 260918-p3h (D-3): user cancellation — do NOT notify "failed"
    // (that would overwrite the user's cancelled status server-side). Still
    // clean up the uploaded file, log at info, and respond 200 with status
    // "cancelled" — the awaiting server reads result.status === "cancelled"
    // and skips the completed write (Task 1 guard).
    if (err instanceof IngestCancelledError) {
      logger.info(`[ingest] Ingest cancelled by user for ${failedDocumentId ?? "unknown"}`, {
        documentId: failedDocumentId,
        detail: err.message,
      });
      if (req.file?.path) {
        try { fs.unlinkSync(req.file.path); } catch { /* ignore cleanup errors */ }
      }
      return res.json({ documentId: failedDocumentId, status: "cancelled" });
    }

    logger.error("[ingest] Processing failed", { error: err.message, stack: err.stack });

    // Notify server of failure (best-effort — failedDocumentId may be
    // undefined if the body itself failed to parse, in which case we have
    // nothing to notify about).
    if (failedDocumentId) {
      try { await notifyServerStatus(failedDocumentId, "failed", undefined, err.message, undefined, undefined, undefined, failedDispatchId); } catch { /* ignore */ }
    }

    // Clean up uploaded file on failure
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch { /* ignore cleanup errors */ }
    }

    res.status(500).json({ error: "Document processing failed", details: err.message });
  }
});

// POST /api/ingest/query — search vectors in a workspace
router.post("/ingest/query", requireCollectorSecret, jsonBodySmall, async (req, res) => {
  try {
    // WR-06: validate the full body (was: ad-hoc presence checks only).
    // `workspaceId` allowlist matches the CR-01 route-layer boundary; `limit`
    // is capped at 100 to prevent an unbounded vector scan.
    const parsed = IngestQueryRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid ingest query request",
        details: parsed.error.flatten().fieldErrors,
      });
    }
    const { query, workspaceId, workspaceName, limit, embeddingModel, filters } = parsed.data;
    const startedAt = Date.now();

    // Use the explicit embedding model if provided (ensures query uses the
    // same model as document ingestion), otherwise fall back to provider config.
    const embeddingProvider = await getEmbeddingProvider(embeddingModel || undefined);
    const vectorStore = await getVectorStore();
    const documentIds = filters?.documentIds;
    const filterPresent = documentIds !== undefined;
    const filterEmpty = documentIds?.length === 0;

    // Phase 278 (RBAC-04, D-10): an explicit empty allowlist is fail-closed —
    // return zero results immediately, without embedding the query or querying
    // the vector store, so an empty ACL never reaches an unfiltered search.
    if (filterEmpty) {
      logger.debug("Collector retrieval filter", {
        provider: vectorStore.constructor?.name ?? "unknown",
        filterPresent: true,
        filterEmpty: true,
        fallbackUsed: false,
        resultCount: 0,
        durationMs: Date.now() - startedAt,
      });
      return res.json({ results: [], dimension: embeddingProvider.getDimension() });
    }

    const queryEmbeds = await embeddingProvider.embed([query]);
    const queryVector = queryEmbeds.embeddings[0];
    if (!queryVector) throw new Error("Embedding returned empty result for query");

    const tableName = buildCollectionName(workspaceId, workspaceName);
    // 260830-ur9: merge optional metadata filters into the provider filter
    // object. Absent/empty filters → the object remains exactly { workspaceId }
    // (byte-identical to the pre-filter contract). workspaceId is always
    // mandatory (T-260830-03 — filters may only narrow, never widen scoping);
    // the new keys are spread ONLY when present so the no-filter shape is
    // unchanged for every provider.
    const hasFilters = !!filters && (
      filters.documentTypes !== undefined ||
      filters.dateFrom !== undefined ||
      filters.dateTo !== undefined ||
      filters.documentIds !== undefined
    );
    const results = await vectorStore.search(tableName, queryVector, limit, {
      workspaceId,
      ...(hasFilters && filters.documentIds !== undefined ? { documentIds: filters.documentIds } : {}),
      ...(hasFilters && filters.documentTypes ? { documentTypes: filters.documentTypes } : {}),
      ...(hasFilters && filters.dateFrom ? { dateFrom: filters.dateFrom } : {}),
      ...(hasFilters && filters.dateTo ? { dateTo: filters.dateTo } : {}),
    });

    // Phase 278 (AI-SPEC §7): structured, content-free filter outcome log —
    // provider name, filter presence/emptiness, fallback flag, result count and
    // duration only. Never log query text or chunk text.
    logger.debug("Collector retrieval filter", {
      provider: vectorStore.constructor?.name ?? "unknown",
      filterPresent,
      filterEmpty,
      fallbackUsed: false,
      resultCount: results.length,
      durationMs: Date.now() - startedAt,
    });

    // Expose `dimension` derived from the embedding provider (source of truth).
    // This unblocks `inspect-embeddings.ts` Path A (strict dim equality, SC-5):
    // `body.dimension` is populated → `storedDim` is defined → the script
    // performs the strict dim equality check instead of falling back to Path B
    // (non-zero result count). `getDimension()` is sync (KNOWN_MODEL_DIMS map)
    // and adds no latency. It does not depend on the vector store results, so
    // it is present even when the table is empty or missing.
    res.json({ results, dimension: embeddingProvider.getDimension() });
  } catch (err: any) {
    logger.error("[ingest] Query failed", { error: err.message });
    res.status(500).json({ error: "Vector search failed", details: err.message });
  }
});

// POST /api/ingest/rerank — CrossEncoder reranking of RRF-fused candidates
// (Phase 93 / RER-01). Read-only pure function over {query, candidates}:
// scores each {query, candidate.chunkText} pair through the CrossEncoder and
// returns sigmoid probabilities (D-05), sorted DESC by score. D-02 (Phase 93)
// exempted this route as a pure function whose server caller did not send the
// secret; that caller now does (packages/server/src/services/rerankService.ts),
// so quick 261027-kfn retires the exemption. A pure function is still an
// unauthenticated compute and candidate-text oracle for anything that can
// reach port 3210, and the same caller being trusted for a write but not for a
// read was the defect. The reranker is lazy-loaded on first call via
// getReranker() (default-OFF is a server-side SystemConfig gate; the collector
// endpoint itself is always available).
router.post("/ingest/rerank", requireCollectorSecret, jsonBodySmall, async (req, res) => {
  try {
    const parsed = RerankRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid rerank request",
        details: parsed.error.flatten().fieldErrors,
      });
    }
    const { query, candidates } = parsed.data;

    // Lazy singleton: getReranker() returns the cached CrossEncoderReranker
    // for the configured RERANKER_MODEL (no double-load race — guarded by the
    // `initializing` promise mutex inside the provider).
    const reranker = await getReranker();
    // rerank() returns { score }[] in candidate order (scored[i] ↔ candidates[i])
    // so we can re-align by index, then sort DESC by score.
    const scored = await reranker.rerank(
      query,
      candidates.map((c) => ({ chunkText: c.chunkText })),
    );
    const reranked = candidates
      .map((c, i) => ({ ...c, score: scored[i]?.score ?? 0 }))
      .sort((a, b) => b.score - a.score);

    res.json({ results: reranked });
  } catch (err: any) {
    logger.error("[ingest] Rerank failed", { error: err.message });
    res.status(500).json({ error: "Rerank failed", details: err.message });
  }
});

// DELETE /api/ingest/:documentId — remove document vectors
router.delete("/ingest/:documentId", requireCollectorSecret, async (req, res) => {
  try {
    // WR-06: validate params + query shape. Both ids feed LanceDB SQL
    // `where()` / `delete()` predicates; the safeIdSchema allowlist (CR-01)
    // rejects SQL metacharacters at the boundary.
    const parsed = IngestDeleteRequestSchema.safeParse({
      documentId: req.params.documentId,
      workspaceId: typeof req.query.workspaceId === "string" ? req.query.workspaceId : undefined,
      workspaceName: typeof req.query.workspaceName === "string" ? req.query.workspaceName : undefined,
    });
    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid ingest delete request",
        details: parsed.error.flatten().fieldErrors,
      });
    }
    const { documentId, workspaceId, workspaceName } = parsed.data;
    const wsId = workspaceId || "global";

    const vectorStore = await getVectorStore();
    const tableName = buildCollectionName(wsId, workspaceName);

    await vectorStore.deleteByDocumentId(tableName, documentId);

    res.json({ documentId, status: "deleted" });
  } catch (err: any) {
    logger.error("[ingest] Delete failed", { error: err.message });
    res.status(500).json({ error: "Vector deletion failed", details: err.message });
  }
});

// POST /api/ingest/reembed — re-embed chunk text and rewrite vectors with the
// shared chunk id `${documentId}-${chunkIndex}` (W4/D-06). Called by the
// server's reindex script (Plan 06) over HTTP with `X-Collector-Secret` auth.
// Idempotent: deleteByDocumentId runs before addDocuments so stale vectors are
// replaced atomically. Air-gap compatible: uses the local embedding provider
// (getEmbeddingProvider with EMBEDDING_PROVIDER=local default). No external API
// calls. The endpoint does NOT accept arbitrary vectors — it re-embeds from
// `chunkText`, so a caller cannot inject crafted vectors (T-60-07b mitigation).
router.post("/ingest/reembed", requireCollectorSecret, jsonBodyLarge, async (req, res) => {
  try {
    const parsed = ReembedRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: "Invalid reembed request",
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const { documentId, workspaceId, workspaceName, chunks, embeddingModel, documentType, documentCreatedAt } = parsed.data;

    const embeddingProvider = await getEmbeddingProvider(embeddingModel || undefined);
    const dimension = embeddingProvider.getDimension();
    const modelName = embeddingProvider.getModelName();

    // No-op idempotent path: empty chunks → nothing to rewrite. Return early
    // without touching the vector store so a caller cannot accidentally wipe a
    // document's vectors by passing an empty array.
    if (chunks.length === 0) {
      return res.json({ documentId, chunkCount: 0, embeddingModel: modelName, dimension });
    }

    const vectorStore = await getVectorStore();
    const tableName = buildCollectionName(workspaceId, workspaceName);

    // Idempotency: delete existing vectors for this document BEFORE writing the
    // new ones. This guarantees that re-running reembed with the same chunks
    // produces the same final state (no duplicates, no stale entries). T-60-07b.
    await vectorStore.deleteByDocumentId(tableName, documentId);

    // Re-embed chunk texts. `embed` uses a for...of loop internally for local
    // providers (embeddings.ts:96-106) — no parallel batch embedding, per
    // RESEARCH.md Anti-Pattern (avoids OOM on large batches).
    const texts = chunks.map((c) => c.chunkText);
    const { embeddings } = await embeddingProvider.embed(texts);

    // Re-write vectors with the shared chunk id `${documentId}-${chunkIndex}`
    // (D-06/ING-01 alignment). `documentName` is empty here because the reembed
    // endpoint does not have the original filename; the server already stores
    // it on the `documents.name` column.
    //
    // 260830-ur9: when the parsed body provides documentType/documentCreatedAt
    // (the server's reembed-documents route sends the Document row's values),
    // re-stamp them (+ epoch-ms mirror derived from documentCreatedAt) so
    // re-embedding newly-ingested docs preserves filterability and legacy docs
    // gain stamps on admin re-embed. Absent → fields omitted (current shape).
    const restampDocumentCreatedAtMs =
      documentCreatedAt !== undefined && !Number.isNaN(new Date(documentCreatedAt).getTime())
        ? new Date(documentCreatedAt).getTime()
        : undefined;
    const documents: VectorDocument[] = chunks.map((chunk, i) => {
      const emb = embeddings[i];
      if (!emb) throw new Error(`Missing embedding at index ${i}`);
      return {
        id: `${documentId}-${chunk.chunkIndex}`,
        values: emb,
        metadata: {
          documentId,
          workspaceId: workspaceId || "global",
          documentName: "",
          chunkIndex: chunk.chunkIndex,
          chunkText: chunk.chunkText,
          ...(documentType !== undefined ? { documentType } : {}),
          ...(documentCreatedAt !== undefined ? { documentCreatedAt } : {}),
          ...(restampDocumentCreatedAtMs !== undefined ? { documentCreatedAtMs: restampDocumentCreatedAtMs } : {}),
        },
      };
    });

    await vectorStore.addDocuments(tableName, documents);
    logger.info(`[ingest] Reembedded ${documents.length} chunks for ${documentId} in "${tableName}"`);

    return res.json({
      documentId,
      chunkCount: chunks.length,
      embeddingModel: modelName,
      dimension,
    });
  } catch (err: any) {
    logger.error("[ingest] Reembed failed", { error: err.message });
    return res.status(500).json({ error: "Reembed failed", details: err.message });
  }
});

// POST /api/ingest/youtube — extract and ingest a YouTube transcript
router.post("/ingest/youtube", requireCollectorSecret, jsonBodySmall, async (req, res) => {
  try {
    const { url, documentId, workspaceId, workspaceName, embeddingModel } = req.body;

    if (!url) {
      res.status(400).json({ error: "url is required" });
      return;
    }

    if (!documentId) {
      res.status(400).json({ error: "documentId is required" });
      return;
    }

    if (!embeddingModel) {
      res.status(400).json({ error: "embeddingModel is required" });
      return;
    }

    const model = embeddingModel;
    const wsId = workspaceId || null;

    logger.info(`[ingest] Processing YouTube URL: ${url}`);

    // Step 1: Extract transcript
    const parsed = await parseYoutubeUrl(url);
    if (!parsed.text || parsed.text.trim().length === 0) {
      res.status(422).json({ error: "No transcript available for this video" });
      return;
    }

    logger.info(`[ingest] YouTube transcript extracted: ${parsed.text.length} chars`);

    // Step 2: Chunk the transcript
    const chunks = await chunkText(parsed.text, documentId, {
      chunkSize: 1000,
      chunkOverlap: 200,
    });

    // Step 3: Generate embeddings
    const embeddingProvider = await getEmbeddingProvider(model);
    const texts = chunks.map((c) => c.text);
    const { embeddings } = await embeddingProvider.embed(texts);

    // Step 4: Store in vector DB.
    // 260830-ur9: documentType "youtube" is acceptable at write side — the
    // query filter enum stays the 6 FILE document types; youtube content is
    // simply never matched by a documentTypes filter (documented in the plan).
    // ONE instant for both fields: two independent calls (new Date() +
    // Date.now()) can straddle a millisecond boundary, and the pair then
    // describes two different moments — the ingest suite caught it as a 1 ms
    // mismatch (Expected …084, Received …085, run 40126418522).
    const documentCreatedNow = new Date();
    const documentCreatedAt = documentCreatedNow.toISOString();
    const documentCreatedAtMs = documentCreatedNow.getTime();
    const vectorStore = await getVectorStore();
    const tableName = buildCollectionName(wsId || "global", workspaceName);

    const documents: VectorDocument[] = chunks.map((chunk, i) => {
      const emb = embeddings[i];
      if (!emb) throw new Error(`Missing embedding at index ${i}`);
      return {
        id: `${documentId}-${i}`,
        values: emb,
        metadata: {
          documentId,
          workspaceId: wsId || "global",
          // Phase 211 (DOCS-02, D-06): the transcript's first sentence /
          // truncation becomes the citation name through the locked seam —
          // the YouTube: <id> literal is gone. The endpoint stays DORMANT
          // (no server caller; naming contract only).
          documentName: deriveDocumentName(
            { content: parsed.text.slice(0, 2000) },
            "url",
          ),
          chunkIndex: i,
          chunkText: chunk.text,
          paragraph: chunk.metadata.paragraph,
          charStart: chunk.metadata.charStart,
          charEnd: chunk.metadata.charEnd,
          documentType: "youtube",
          documentCreatedAt,
          documentCreatedAtMs,
        },
      };
    });

    await vectorStore.addDocuments(tableName, documents);

    // Include chunk text so the server can populate PostgreSQL FTS (document_chunks.searchVector)
    const responseChunks = chunks.map((chunk, i) => ({
      chunkIndex: i,
      chunkText: chunk.text,
      paragraph: chunk.metadata.paragraph,
      charStart: chunk.metadata.charStart,
      charEnd: chunk.metadata.charEnd,
    }));

    const responsePayload = {
      documentId,
      chunkCount: chunks.length,
      chunks: responseChunks,
      embeddingModel: embeddingProvider.getModelName(),
      table: tableName,
      videoId: parsed.metadata.youtubeVideoId,
      status: "processed" as const,
    };

    // Producer-side contract validation (YouTube path) — same guard as document path.
    // Note: videoId is not in IngestResponseSchema; strip it before validation.
    const { videoId: _videoId, ...schemaPayload } = responsePayload;
    const schemaCheck = IngestResponseSchema.safeParse(schemaPayload);
    if (!schemaCheck.success) {
      logger.error("[ingest] contract violation (producer, youtube)", {
        issues: schemaCheck.error.flatten().fieldErrors,
      });
      await notifyServerStatus(documentId, "failed", undefined, "ingest contract violation (producer, youtube)");
      return res.status(500).json({ error: "Ingest contract violation (producer, youtube)" });
    }

    res.json(responsePayload);
  } catch (err: any) {
    logger.error("[ingest] YouTube processing failed", { error: err.message, stack: err.stack });
    res.status(500).json({ error: "YouTube processing failed", details: err.message });
  }
});

// POST /api/ingest/wiki-pages — chunk, embed, and store wiki page vectors (route: /ingest/wiki-pages mounted on /api)
router.post("/ingest/wiki-pages", requireCollectorSecret, jsonBodyLarge, async (req, res) => {
  try {
    const parsed = WikiPagesIngestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid request", details: parsed.error.flatten().fieldErrors });
    }
    const { archiveId, pageId, slug, title, bodyText, contentHash, embeddingModel } = parsed.data;

    const table = "wiki_pages";
    const workspaceId = `archive:${archiveId}`;

    // Delete existing vectors for this page
    const vectorStore = await getVectorStore();
    await vectorStore.deleteByDocumentId(table, pageId);

    // Chunk the body text
    const chunks = await chunkText(bodyText, pageId, { chunkSize: 800, chunkOverlap: 100 });
    if (chunks.length === 0) {
      return res.json({ status: "completed", chunkCount: 0 });
    }

    // 260721-lrm (D-02): pre-flight the embedding model availability so a
    // missing local Xenova cache surfaces as a structured 503 instead of a
    // silent 500 at embed() time. Returning 200 with chunkCount:0 would
    // mark the page as indexed with no vectors, which is misleading. The
    // server's indexWikiPage try/catch logs the failure; the structured
    // body lets it surface the model name.
    const availability = await checkEmbeddingModelAvailability(embeddingModel);
    if (!availability.available) {
      logger.warn(`[ingest] wiki-pages embedding model unavailable: ${availability.error}`);
      return res.status(503).json({
        error: availability.error,
        embeddingModel: availability.model,
        available: false,
      });
    }

    // 260721-lrm (D-01): pass embeddingModel through so archive pages embed
    // with the admin-configured EMBEDDING_MODEL (matches the document upload
    // route at :262 and the query route at :377). Missing embeddingModel →
    // getEmbeddingProvider(undefined) → collector default (backward-compat).
    const embeddingProvider = await getEmbeddingProvider(embeddingModel);
    // quick FT-2 (20261006-ocr-pricing): the usage rides the RESPONSE (the
    // wiki/archive-page embed's cloud tokens — the server settles the hold
    // EXACTLY through the ledger; local arms omit — never metered). The
    // collector's D-02 capture idiom: per-call, race-free.
    let wikiUsagePromptTokens = 0;
    const wikiEmbed = await embeddingProvider.embed(chunks.map((c) => c.text));
    if (wikiEmbed.usage?.promptTokens) wikiUsagePromptTokens = wikiEmbed.usage.promptTokens;
    const { embeddings } = wikiEmbed;

    // Store vectors
    const documents: VectorDocument[] = chunks.map((chunk, i) => {
      const emb = embeddings[i];
      if (!emb) throw new Error(`Missing embedding at index ${i}`);
      return {
        id: `${pageId}-${i}`,
        values: emb,
        metadata: {
          documentId: pageId,
          workspaceId,
          documentName: title,
          chunkIndex: i,
          chunkText: chunk.text,
          paragraph: chunk.metadata.paragraph,
          charStart: chunk.metadata.charStart,
          charEnd: chunk.metadata.charEnd,
          pageSlug: slug,
          archiveId,
          contentHash,
        },
      };
    });

    await vectorStore.addDocuments(table, documents);

    // quick FT-2: the usage rides the response ADDITIVELY (the local arms
    // omit — the server falls back to its estimate-grade settle)
    return res.json({
      status: "completed",
      chunkCount: documents.length,
      ...(wikiUsagePromptTokens > 0
        ? { usage: { embeddingTokens: wikiUsagePromptTokens, model: embeddingProvider.getModelName() } }
        : {}),
    });
  } catch (err: any) {
    logger.error("[ingest] wiki-pages failed", { error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

// DELETE /api/ingest/wiki-pages/:pageId — remove wiki page vectors (route: /ingest/wiki-pages/:pageId mounted on /api)
router.delete("/ingest/wiki-pages/:pageId", requireCollectorSecret, async (req, res) => {
  try {
    const { pageId } = req.params;
    // Boundary validation (CR-01): pageId feeds a LanceDB SQL `delete()`
    // predicate. Reject non-UUID values to prevent SQL injection.
    if (!isValidDocumentId(pageId)) {
      return res.status(400).json({ error: "Invalid pageId (UUID required)" });
    }
    const table = "wiki_pages";
    const vectorStore = await getVectorStore();
    await vectorStore.deleteByDocumentId(table, pageId);
    return res.json({ status: "deleted", pageId });
  } catch (err: any) {
    logger.error("[ingest] wiki-pages delete failed", { error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/ingest/memory/sync — rebuild a user's semantic memory index.
 *
 * Audit fix: the `Memory.embedding` column never received a vector and the
 * `user_memory_<userId>_<workspaceId>` collection was never written, so both
 * the pre-LLM recall hook and the `memory_search` skill queried an empty
 * collection. The server sends the COMPLETE current memory set for one
 * (userId, workspaceId) pair; the collector embeds each content and replaces
 * the whole collection (deleteByWorkspaceId then addDocuments) so removed or
 * edited memories never leave stale vectors.
 *
 * The DB is the source of truth — the collection is a derived index, rebuilt
 * on every memory mutation. Metadata carries the fields the readers map
 * (`type`, `path`, `sensitivity`, `chunkText`).
 */
router.post("/ingest/memory/sync", requireCollectorSecret, jsonBodyLarge, async (req, res) => {
  try {
    const parsed = memoryIndexSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid memory sync request", details: parsed.error.flatten().fieldErrors });
    }
    const { userId, workspaceId, memories } = parsed.data;
    const collection = `user_memory_${userId}_${workspaceId}`;
    const table = buildCollectionName(collection);
    const vectorStore = await getVectorStore();

    if (memories.length === 0) {
      await vectorStore.deleteByWorkspaceId(table, collection);
      return res.json({ status: "completed", indexed: 0 });
    }

    // Embed BEFORE deleting: an embedding failure must leave the previous
    // index intact rather than wiping it.
    const embeddingProvider = await getEmbeddingProvider();
    const { embeddings } = await embeddingProvider.embed(memories.map((m) => m.content));
    const documents: VectorDocument[] = memories.map((m, i) => {
      const values = embeddings[i];
      if (!values) throw new Error(`Missing embedding at index ${i}`);
      return {
        id: m.id,
        values,
        metadata: {
          documentId: m.id,
          workspaceId: collection,
          documentName: m.path ?? `memory-${m.type}`,
          chunkIndex: 0,
          chunkText: m.content,
          type: m.type,
          path: m.path,
          sensitivity: m.sensitivity,
        },
      };
    });

    await vectorStore.deleteByWorkspaceId(table, collection);
    await vectorStore.addDocuments(table, documents);
    return res.json({ status: "completed", indexed: documents.length });
  } catch (err: any) {
    logger.error("[ingest] memory sync failed", { error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/ingest/workspace-rename — move a renamed workspace's collection.
 *
 * Audit fix: `buildCollectionName(workspaceId, workspaceName)` embeds the
 * sanitized workspace name, so renaming a workspace orphaned every vector
 * written before the rename (search then queried an empty new collection).
 * The server calls this right after a name change; the collector resolves the
 * old and new collection names with the SAME function used by ingest/query
 * and asks the provider to rename (or copy+drop where the provider has no
 * rename) — absent source collection is a noop.
 */
router.post("/ingest/workspace-rename", requireCollectorSecret, jsonBodySmall, async (req, res) => {
  try {
    const parsed = workspaceCollectionRenameSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid rename request", details: parsed.error.flatten().fieldErrors });
    }
    const { workspaceId, oldName, newName } = parsed.data;
    const oldTable = buildCollectionName(workspaceId, oldName);
    const newTable = buildCollectionName(workspaceId, newName);
    if (oldTable === newTable) {
      return res.json({ status: "unchanged", oldTable, newTable });
    }
    const vectorStore = await getVectorStore();
    await vectorStore.renameTable(oldTable, newTable);
    logger.info(`[ingest] Workspace collection renamed "${oldTable}" → "${newTable}"`);
    return res.json({ status: "renamed", oldTable, newTable });
  } catch (err: any) {
    logger.error("[ingest] workspace rename failed", { error: err.message });
    return res.status(500).json({ error: err.message });
  }
});

/**
 * POST /api/ingest/archive-page — parse-only endpoint for KB-05 / KB-06
 * archive import pipeline (D-05).
 *
 * Receives a multipart file + { jobId, archiveId, documentId? } form fields,
 * parses the file via the existing `parseFile` (md/xlsx/docx/pptx), and
 * callbacks the server at PUT /api/archives/import/:jobId/callback with the
 * extracted text and a title derived from the filename (extension stripped,
 * D-02). Parse-only — does NOT chunk, embed, or touch the vector store. The
 * collector stays within its HTTP-only boundary: no Prisma, no DB writes.
 *
 * On parse failure the server is notified via the same callback URL with
 * status=failed + the error message, and the endpoint returns 500. The temp
 * file is cleaned up in a finally block (mirrors the existing /ingest route
 * cleanup pattern).
 *
 * Auth: requireCollectorSecret (X-Collector-Secret header, WR-05). The server
 * dispatches with the same secret so the boundary is mutual.
 */
router.post("/ingest/archive-page", requireCollectorSecret, upload.single("file"), async (req, res) => {
  let jobId: string | undefined;
  try {
    const parsedBody = archivePageParseRequestSchema.safeParse(req.body);
    if (!parsedBody.success) {
      return res.status(400).json({
        error: "Invalid archive-page parse request",
        details: parsedBody.error.flatten().fieldErrors,
      });
    }
    jobId = parsedBody.data.jobId;

    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }

    // D-05: reuse the existing parseFile — it already handles md (direct
    // read), xlsx (node-xlsx), docx (mammoth/officeparser), pptx (officeparser).
    // No ocrModel/ocrMode needed — the archive import path is for
    // machine-readable office/markdown files, not image-only PDFs (those go
    // through the OCR pipeline).
    const parsed = await parseFile(req.file.path, req.file.originalname);

    // D-02: title = filename with extension stripped. The server's
    // createPage applies D-12 UUID/placeholder rejection on top of this
    // title (Plan 03 defense-in-depth). quick 260808-vzm: sanitize BEFORE
    // stripping the extension so the title matches the stored sanitized name.
    const title = sanitizeFileName(req.file.originalname).replace(/\.[^.]+$/, "");

    const env = getEnv();
    await axios.put(
      `${env.SERVER_URL}/api/archives/import/${jobId}/callback`,
      {
        status: "completed",
        extractedText: parsed.text,
        title,
      },
      {
        timeout: 5000,
        headers: { "X-Collector-Secret": env.COLLECTOR_SECRET },
      },
    );

    return res.json({ jobId, status: "completed" });
  } catch (err: any) {
    logger.error("[ingest] archive-page parse failed", { error: err.message, jobId });

    // Best-effort failure callback so the server can flip the ArchiveImportJob
    // to FAILED instead of leaving it stuck in PROCESSING. The callback is
    // fire-and-forget — failures here are logged but do not change the 500
    // response we return to the caller (the server already knows the job is
    // PROCESSING; the FAILED transition is the collector's responsibility to
    // communicate).
    if (jobId) {
      const env = getEnv();
      axios
        .put(
          `${env.SERVER_URL}/api/archives/import/${jobId}/callback`,
          { status: "failed", error: err.message },
          { timeout: 5000, headers: { "X-Collector-Secret": env.COLLECTOR_SECRET } },
        )
        .catch(() => {
          /* best-effort — server may be unreachable */
        });
    }

    return res.status(500).json({ error: err.message });
  } finally {
    // Clean up the temp file regardless of success/failure — mirrors the
    // existing /ingest route cleanup pattern at :295 and :347.
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch { /* ignore cleanup errors */ }
    }
  }
});

export default router;