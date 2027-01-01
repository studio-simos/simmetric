<!-- generated-by: gsd-doc-writer -->

# @simmetric-chat/collector

Document ingestion microservice for Simmetric Chat. Receives documents via HTTP, parses them into plain text, splits them into semantic chunks, generates vector embeddings, and stores them for hybrid RAG retrieval.

Part of the [Simmetric Chat](../../README.md) monorepo. This is a **private package** — it is not published to any registry; it is built and run from the workspace.

## Overview

The collector is an independent Express microservice that runs on port **3210**. It handles the entire document processing pipeline:

```text
Upload → Parse → Chunk → Embed → Store → Status callback
```

Uploads are treated as hostile input: every file is parsed on a bounded `worker_threads` Worker (heap limit, wall-clock timeout, two concurrent Workers max) and ZIP containers are checked for expansion bombs before any parser inflates them. Plain-text uploads are never parsed on the main thread. See [Parser safety](#parser-safety).

It is designed to run as a standalone service — it does not import the server package and has no Prisma/ORM access. All communication with the main server happens over HTTP, authenticated via the shared `COLLECTOR_SECRET` (sent on the `X-Collector-Secret` header on every route except the `/api/health` liveness probe). The one direct-database path is the optional pgvector vector-store provider, which creates a raw `pg.Pool` and queries Postgres directly using a URL received at runtime from the server (see [Vector store providers](#vector-store-providers)).

## Installation

**Prerequisites:** Node.js `>=26.0.0` and pnpm `12.30.1` (pinned by the root `packageManager` field).

This package is **private** (`"private": true` in `package.json`) and not published to npm. It is installed as part of the monorepo:

```bash
git clone git@github.com:studio-simos/simmetric.git simmetric-chat
cd simmetric-chat
pnpm install
```

The collector reads the repo-root `.env` (the single runtime config for all packages — see [Environment variables](#environment-variables) below and the root `.env.example`).

On a fresh clone, build `shared` before running the collector directly: both the compiled service and its Jest runs resolve `@simmetric-chat/shared` from `packages/shared/dist/index.js` (`pnpm --filter @simmetric-chat/shared build`, or run the task through turbo so the `^build` dependency is replayed).

For containerized runs, the image is built from `docker/Dockerfile.collector` (both stages on a `node:24-slim` base — the glibc-based image keeps the native dependencies, such as `@lancedb/lancedb` and `@huggingface/transformers`, working) and started as the `collector` service in `docker/docker-compose.yml`. That service uses `expose: ["3210"]` — it is reachable from the compose network as `http://collector:3210`, not published to the host.

## Quick start

From the repo root, with `COLLECTOR_SECRET` and `SERVER_URL` set in the root `.env`:

1. Start the development server (hot reload):

   ```bash
   pnpm --filter collector dev
   ```

2. Check health — `GET /api/health` does not require the secret:

   ```bash
   curl http://localhost:3210/api/health
   # {"status":"ok","service":"collector","timestamp":"2026-..."}
   ```

3. Ingest a document (multipart; secret-gated). `documentId` and `embeddingModel` are required; `workspaceId` defaults to `global`, `docType` to `md`, and `ocrMode` to `auto`; an optional `dispatchId` (UUID) is echoed on the terminal status callback:

   ```bash
   curl -X POST http://localhost:3210/api/ingest \
     -H "X-Collector-Secret: $COLLECTOR_SECRET" \
     -F "file=@./notes.md" \
     -F "documentId=11111111-1111-1111-1111-111111111111" \
     -F "embeddingModel=Xenova/all-MiniLM-L6-v2"
   ```

   The response carries the extracted chunk text and citation metadata. The collector also PUTs a completion status to `SERVER_URL` best-effort (terminal notifies echo `dispatchId` when it was supplied).

4. Query the workspace vectors (read-only but still secret-gated):

   ```bash
   curl -X POST http://localhost:3210/api/ingest/query \
     -H "Content-Type: application/json" \
     -H "X-Collector-Secret: $COLLECTOR_SECRET" \
     -d '{"query":"What is the refund policy?","workspaceId":"global","limit":5}'
   ```

The scoped package name also works with pnpm filters: `pnpm --filter @simmetric-chat/collector dev`.

## Entry points

| Script | Command | Purpose |
|--------|---------|---------|
| `dev` | `tsx watch src/index.ts` | Development server with hot reload |
| `start` | `node dist/index.js` | Production server (run after `build`) |
| `build` | `tsc` | Compile TypeScript to `dist/` |
| `typecheck` | `tsc --noEmit` | Type-check without emitting |
| `lint` | `oxlint src/` | Lint source files |
| `test` | `jest` | Run the Jest unit test suite (included in root `pnpm test` via turbo) |
| `test:integration` | `jest --config jest.config.integration.cjs` | Integration suites against real pgvector (`localhost:5433`, auto-probed), Chroma (`CHROMA_AVAILABLE`) and Milvus (`MILVUS_AVAILABLE`); unavailable services are skipped |
| `smoke:ollama` | `tsx src/smoke/ollamaJs.smoke.ts && node dist/smoke/ollamaJs.smoke.js` | Dual-runtime (tsx ESM / node CJS) resolution gate for the `ollama` package |
| `seed:reranker` | `tsx scripts/seed-reranker.ts` | Pre-populate the on-disk HF cache for the CrossEncoder reranker model (run on a networked host) |

## Key directories

```
scripts/
└── seed-reranker.ts      # Operator CLI: seed the reranker HF cache (--cache-dir, --revision)

src/
├── index.ts              # Express app setup and bootstrapping; health handshake (SIM_INSTANCE_NONCE) and SIGTERM/SIGINT/SIGBREAK graceful shutdown
├── config/
│   └── env.ts            # Zod-validated environment variable loader and defaults
├── routes/
│   └── ingest.ts         # HTTP routes: upload, query, rerank, youtube, wiki-pages, chunks, reembed, archive-page, delete, health
├── services/
│   ├── parser.ts         # Public parse facade: delegates file parsing to the Worker pool; re-exports parseYoutubeUrl + cap constants
│   ├── parserCore.ts     # In-process parser implementation (PDF, DOCX, PPTX, XLSX, TXT, MD, CSV, YouTube; ocrMode routing) + parser caps
│   ├── parserWorker.ts   # Worker entry: runs parseFileCapped and maps failures to sanitized responses
│   ├── parserWorkerPool.ts # Bounded parse pool: heap/time limits, 2 concurrent Workers, max 8 queued jobs, no in-process fallback
│   ├── zipGuard.ts       # Zero-dependency ZIP expansion guard (declared sizes + streaming actual-expansion check)
│   ├── chunker.ts        # RecursiveCharacterTextSplitter wrapper
│   ├── embeddings.ts     # Embedding strategy: Local (HF v4), HF v4 (hf-local), OpenAI, Ollama
│   ├── reranker.ts       # CrossEncoder reranker (HF v4 AutoTokenizer/AutoModelForSequenceClassification, lazy singleton)
│   ├── ollamaClient.ts   # Map-keyed lazy singleton factory for the official ollama-js client
│   ├── vectorStore.ts    # Vector store strategy: LanceDB (default), Qdrant, Chroma, Milvus; pgvector in pgVectorProvider.ts
│   ├── milvusProvider.ts # Milvus provider — @zilliz/milvus2-sdk-node ^3.0.12 (Qdrant-parity contract, Strong consistency, no trace/OTel interceptor)
│   └── pgVectorProvider.ts # pgvector provider (raw pg Pool, URL via runtime config)
├── smoke/
│   └── ollamaJs.smoke.ts # Dual-runtime ollama resolution smoke checks
├── __tests__/            # Jest suites: parseWorker, parserCaps, parser, parserOcrRouting, parserPdfMagicBytes, parserXlsx, zipGuard, embeddings, embeddingsUsage, env, envEditorParity, hfLocalEmbedding airgap, ingest (progress + cancellation + documentIds allowlist + dispatchId), ingest.rerank, reranker airgap, ollamaClient, ollamaKeepAliveEnv, envExampleParity, rawEnvReads, listenHost, vectorStore, chromaProvider, pgvectorHelper, pgVectorProvider (incl. documentIds allowlist), milvusProvider (incl. documentIds allowlist) (+ integration suites + globalSetup/Teardown)
├── utils/
│   ├── logger.ts         # Winston logger
│   ├── fileUtils.ts      # Unique upload-file path resolution (shared sanitizeFileName + -N collision suffix)
│   ├── retry.ts          # withRetry exponential-backoff helper
│   └── pgvectorHelper.ts # Vendor pgvector serializer (toSql, dim-mismatch guard) for the pgvector provider
└── types/
    └── modules.d.ts      # Type declarations for third-party modules
```

## Parser safety

Untrusted uploads are parsed behind three layers of defense:

- **Bounded Worker** (`src/services/parserWorkerPool.ts`) — `parseFile()` delegates every file to a `worker_threads` Worker, never the main thread. Each Worker runs with a 1024 MB old-generation and 64 MB young-generation heap, a 180 s wall-clock ceiling that starts before queueing, at most **2 concurrent** Workers, and a bounded queue of **8** waiting jobs. A Worker that times out, runs out of memory, crashes, or cannot be created rejects with `ParseIsolationError`; there is no in-process fallback. The Worker entry (`parserWorker.ts`) maps every failure to a fixed, content-free string, so document names, paths, and parser internals never cross back to the request handler.
- **ZIP expansion guard** (`src/services/zipGuard.ts`) — `docx`/`pptx`/`xlsx` (and the legacy `doc`/`xls` twins) are inspected **before** a parser library can inflate them. The guard reads the archive's own EOCD and central directory with no ZIP dependency, rejects multi-disk and ZIP64 archives, enforces a **100:1** expansion ratio and a **512 MB** declared-uncompressed cap, then `verifyZipExpansion` streams each deflate entry and counts the actual inflated bytes against the same cap — catching an archive that lies about its sizes. Non-ZIP legacy OLE containers pass through; a file that looks like a ZIP but has no validatable EOCD is rejected as truncated.
- **Document caps** (`src/services/parserCore.ts`, constants — deliberately not env vars) — on-disk size above **100 MB** is rejected before the file is read into memory (`MAX_DOCUMENT_BYTES`); a PDF above **2000 pages** is rejected (`MAX_PDF_PAGES`); extracted text above **20M characters** is rejected at the single exit point (`MAX_TEXT_CHARS`). These surface as `ParserLimitExceededError` and are reported to the caller as `document exceeds parser limits`.

## Supported document formats

| Format | Libraries | Notes |
|--------|-----------|-------|
| PDF | `pdf-parse` | Text extraction. Vision OCR is **server-side**; the collector receives an `ocrMode` signal (`auto` \| `vision` \| `skip`, default `auto`) and routes accordingly. `skip` returns any text `pdf-parse` could salvage plus `ocrSkipped`; `auto` uses `pdf-parse` when it extracts more than 100 chars, otherwise returns the salvaged text plus `ocrSkipped` when no `ocrModel` is supplied; a `vision` (or `auto` + `ocrModel`) request returns empty text plus `ocrSkipped` — the collector never runs a local OCR tier |
| DOCX | `officeparser`, `mammoth` | officeparser first, mammoth as fallback |
| PPTX | `officeparser` | Slide content concatenated in presentation order; a parser failure degrades to empty text with `parserFallback: true` |
| XLSX | `read-excel-file` | Every sheet rendered under a `=== Sheet: <name> ===` header; rows are tab-separated. Rich text, hyperlinks, and formulas flatten to their visible values |
| TXT / MD / CSV | Native `Buffer` | Read as UTF-8 plain text. Files carrying PDF magic bytes in their first 1024 bytes are re-routed to the PDF parser (AI-ACT.txt safeguard) |
| YouTube URL | `youtube-transcript-plus` | Extracts the transcript from the 11-char video ID |

**Max file size:** `MAX_UPLOAD_SIZE_MB` per upload (default 100, range 1–2048; multer `limits: { fileSize: ... }` in `src/routes/ingest.ts`, shared with the server's pre-dispatch cap).

**Allowed uploads** (multer `fileFilter`): extensions `.pdf`, `.md`, `.txt`, `.csv`, `.docx`, `.xlsx`, `.pptx`, or a matching allowlisted MIME type. Unsupported types are rejected with 415.

## Processing pipeline

1. **Parse** — Extract plain text from the uploaded file or YouTube URL (the upload path emits a progress notify at 25%). Uploaded files run on the bounded Worker described in [Parser safety](#parser-safety); YouTube transcripts are fetched in-process, without the Worker boundary.
2. **Chunk** — Split text into 1000-char chunks with 200-char overlap using `RecursiveCharacterTextSplitter` (wiki pages use 800/100). Progress notify 40%.
3. **Embed** — Generate vector embeddings via the configured provider, keyed by the request's `embeddingModel`. Embeddings run in slices of 64 with per-slice progress notifies (40→90) and a cancellation check on every slice boundary.
4. **Store** — Save vectors and citation metadata to the configured vector database (progress notify 95%).
5. **Cancellation** — Before each boundary (pre-parse, post-parse, post-chunk, per-embed-slice, post-store) the collector polls the server's secret-authed `GET /api/documents/:id/status`; a `cancelled` status throws `IngestCancelledError` and the handler responds `200 { status: "cancelled" }` with **no** failed notify. Poll failures are fail-open (never fail the ingest). A cancellation detected after the vectors were written triggers a best-effort purge through the same deletion path as `DELETE /api/ingest/:documentId`.
6. **Cleanup** — Delete the uploaded file from the fixed `storage/uploads/` directory (relative to the process cwd; this path is independent of `STORAGE_PATH`).
7. **Callback** — Notify the main server of completion or failure via `PUT /api/documents/:id/status` (best-effort, 5000ms timeout). The completion notify carries the cloud-embedding token `usage` and a metadata-only `privacy` receipt for remote (openai/anthropic) embedding arms; local/HF/Ollama arms send neither. When the ingest form supplied a `dispatchId`, terminal notifies (completed/failed) echo it; processing progress notifies omit it.

## Reranking

The collector also hosts a CrossEncoder reranker (`src/services/reranker.ts`) that the server calls **post-RRF** to re-score the fused top-K candidate list. It is a sibling of the HF local embedding provider: lazy tokenizer/model load, an `initializing` promise mutex against concurrent load storms, and a fail-closed air-gap stance (remote downloads gated by `HF_ALLOW_REMOTE_MODELS`, default `true`; set `false` for air-gapped deployments with a pre-seeded cache).

- Model: `Xenova/bge-reranker-base` (default `RERANKER_MODEL`), loaded via `@huggingface/transformers` v4 with `AutoTokenizer` + `AutoModelForSequenceClassification` and `dtype: "q8"`. Each candidate is scored as a batched `(query, passage)` pair in one forward pass — one logit row per candidate, aligned 1:1 with the input order (the old positional `text-classification` pipeline call scored the query alone and was repaired in the HF v4 migration). The `seed:reranker` script pre-populates the on-disk cache for `onnx-community/bge-reranker-v2-m3-ONNX` (~544MB int8 ONNX) — set `RERANKER_MODEL` to match whichever model you seed. The former `checkRerankerAvailability()` pre-flight was removed (no production caller); a cache miss surfaces as a model-load hard error instead.
- Scores are sigmoid-mapped logits → 0..1 probabilities; the route sorts candidates DESC by score.
- Cache dir resolution: `RERANKER_CACHE_DIR` → `HF_CACHE_DIR` → HF default. For air-gapped deployments, seed the cache on a networked host with `pnpm --filter collector seed:reranker` (optionally pinning `--revision <sha>` for supply-chain safety) and point `RERANKER_CACHE_DIR` outside `node_modules`.

## API summary

All routes are mounted under `/api`. Every route except `/api/health` requires `X-Collector-Secret: <COLLECTOR_SECRET>`; `/api/health` is unauthenticated by design (liveness probe).

JSON body parsers are mounted **per route, after** the secret check: 2 MB for `/ingest/query`, `/ingest/rerank`, and `/ingest/youtube`; 50 MB for `/ingest/reembed` and `/ingest/wiki-pages`. No application-level parser exists, so an unauthenticated caller cannot make the service buffer a large body before authentication. CORS reflects no origin (`origin: false` — the collector has no browser caller), and there is **no per-IP rate limit**: the shared secret is the authorization boundary, because a per-IP cap throttled legitimate bulk archive imports that all arrive from the same server IP.

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/health` | Service health check. The `src/index.ts` handler returns `{ status, service, timestamp }`; when raw `SIM_INSTANCE_NONCE` is set and the caller is loopback, it additionally returns `instanceNonce` (the desktop shell's readiness handshake — never exposed to non-loopback callers). The mounted router declares the same path without `timestamp`, but the earlier registration wins. Unauthenticated by design (liveness probe) |
| `POST` | `/api/ingest` | Upload and process a document (multipart field `file`). Body validated by `IngestUploadBodySchema` — requires `documentId` and `embeddingModel`; optional `workspaceId`, `workspaceName`, `documentName` (max 255), `ocrModel`, `ocrSkipped`, `dispatchId` (UUID); `ocrMode` is a strict enum (`auto` \| `vision` \| `skip`, default `auto`), `docType` defaults to `md`. Gated by `requireCollectorSecret` (constant-time secret comparison) |
| `POST` | `/api/ingest/query` | Vector search within a workspace. Body: `{ query, workspaceId, workspaceName?, embeddingModel?, limit?, filters? }` (limit defaults to 5, capped at 100; optional `filters` support `documentTypes` (max 6, unique) + `dateFrom`/`dateTo` ISO bounds (dateFrom ≤ dateTo) + `documentIds` allowlist (max 5000, safe-id allowlist) — RAG metadata filtering; an empty `documentIds: []` fails closed and returns `{ results: [], dimension }` without embedding or querying the store). Returns `{ results, dimension }` (`dimension` comes from the embedding provider, present even when the table is empty). Gated by `requireCollectorSecret` |
| `POST` | `/api/ingest/rerank` | CrossEncoder reranking of RRF-fused candidates. Body: `{ query, candidates: [{ chunkId, documentId, chunkText, score, source?, chunkIndex?, metadata? }] }` (Zod-validated via `RerankRequestSchema`, 1–100 candidates). Returns `{ results: [{ ...candidate, score }] }` sorted DESC by score (sigmoid 0..1). Read-only pure function; gated by `requireCollectorSecret` |
| `GET` | `/api/ingest/chunks/:documentId` | Retrieve all chunks for a document from the vector store (query: `workspaceId` default `global`, `workspaceName?`). Returns `{ documentId, chunkCount, chunks }`. Validates IDs against a safe-character allowlist before they reach a LanceDB SQL `where` clause (injection guard). Gated by `requireCollectorSecret` |
| `POST` | `/api/ingest/reembed` | Re-embed an existing document's chunks with a (possibly different) `embeddingModel`. Idempotent: deletes existing vectors before writing new ones; an empty `chunks` array is a no-op. Optionally re-stamps `documentType`/`documentCreatedAt`(+Ms) when provided. Returns `{ documentId, chunkCount, embeddingModel, dimension }`. Gated by `requireCollectorSecret` |
| `POST` | `/api/ingest/youtube` | Extract and ingest a YouTube transcript. Requires `url`, `documentId`, `embeddingModel`; returns `{ documentId, chunkCount, chunks, embeddingModel, table, videoId, status }` (422 when no transcript exists). Gated by `requireCollectorSecret` |
| `POST` | `/api/ingest/wiki-pages` | Chunk, embed, and store wiki page vectors (Zod-validated body: `archiveId`, `pageId`, `slug`, `title`, `bodyText`, `contentHash`, optional `embeddingModel`). Pre-flights embedding-model availability and returns 503 with `{ error, embeddingModel, available: false }` if the local model is unavailable. Returns `{ status, chunkCount, usage? }` (`usage` carries `{ embeddingTokens, model }` for cloud-embedding arms; omitted for local). Gated by `requireCollectorSecret` |
| `POST` | `/api/ingest/archive-page` | Parse-only endpoint for the archive import pipeline (multipart file + `{ jobId, archiveId, documentId? }`). Does **not** chunk/embed/store — it parses the file and callbacks the server at `PUT /api/archives/import/:jobId/callback` with `{ status, extractedText, title }`, returning `{ jobId, status: "completed" }`. On parse failure it best-effort callbacks `{ status: "failed", error }` and returns 500. Gated by `requireCollectorSecret` |
| `DELETE` | `/api/ingest/:documentId` | Remove document vectors (query: `workspaceId`, `workspaceName?`). Gated by `requireCollectorSecret` |
| `DELETE` | `/api/ingest/wiki-pages/:pageId` | Remove wiki page vectors. Gated by `requireCollectorSecret` |

**Response shape (upload/youtube):** `{ documentId, chunkCount, chunks: [{ chunkIndex, chunkText, paragraph, charStart, charEnd }], embeddingModel, table, status }` — the YouTube response additionally carries `videoId`, and the upload path adds `ocrSkipped` when OCR was bypassed (the skip reason is surfaced to the server instead of silently completing with 0 chunks). Both payloads are producer-side `safeParse`-validated against the shared `IngestResponseSchema` before being sent (the YouTube payload is stripped of `videoId` for validation). The `chunks[].chunkText` field is passed through so the server can populate PostgreSQL `document_chunks.searchVector` for hybrid RAG (the collector never writes to PostgreSQL through Prisma). A user-cancelled ingest responds `200 { documentId, status: "cancelled" }`.

**Key exports (programmatic):**

| Export | File | Description |
|--------|------|-------------|
| `parseFile()` | `src/services/parser.ts` | Parse a file by extension, returns `ParsedDocument` |
| `parseYoutubeUrl()` | `src/services/parser.ts` | Extract transcript from a YouTube URL |
| `MAX_PDF_PAGES` / `MAX_TEXT_CHARS` / `MAX_DOCUMENT_BYTES` | `src/services/parserCore.ts` (re-exported by `parser.ts`) | Parser hard ceilings: 2000 PDF pages, 20M extracted characters, 100 MB on-disk document |
| `ParserLimitExceededError` / `UnsupportedFileTypeError` | `src/services/parserCore.ts` (re-exported by `parser.ts`) | Cap and unsupported-type rejection classes |
| `runParseInWorker()` / `ParseIsolationError` | `src/services/parserWorkerPool.ts` | Bounded Worker entry used by the `parseFile` facade; timeout/OOM/crash/worker-create failures reject as `ParseIsolationError` |
| `chunkText()` | `src/services/chunker.ts` | Split text into `ChunkResult[]` with configurable size/overlap |
| `getEmbeddingProvider()` | `src/services/embeddings.ts` | Async; resolves an `EmbeddingProvider` by model name (server config first, falls back to env) |
| `checkEmbeddingModelAvailability()` | `src/services/embeddings.ts` | Async; O(1) file-presence pre-flight for `local`/`hf-local` caches (used by the wiki-pages route; returns 503-ready `EmbeddingModelAvailability`) |
| `getLastEmbeddingConfig()` | `src/services/embeddings.ts` | Last server-resolved embedding provider record (or `null` for the env/local arm), read by the ingest route for the cloud-embedding usage payload |
| `getReranker()` | `src/services/reranker.ts` | Async lazy singleton `CrossEncoderReranker` for the configured `RERANKER_MODEL` (cached per model name) |
| `getOllamaClient()` | `src/services/ollamaClient.ts` | Map-keyed lazy singleton factory for the official `ollama` client (cache key: `host\|timeoutMs\|auth`) |
| `getVectorStore()` | `src/services/vectorStore.ts` | Async singleton `VectorStoreProvider` instance |
| `getEnv()` / `clearEnvCache()` | `src/config/env.ts` | Get validated, cached environment config; `process.exit(1)` on invalid env |
| `toPgVector()` | `src/utils/pgvectorHelper.ts` | Serialize a `number[]` to a pgvector literal `[v1,...]` for the pgvector provider |
| `parseVectorDim()` | `src/utils/pgvectorHelper.ts` | Parse a pgvector column type (`vector(384)`) into its dimension; used by the dim-mismatch BLOCK guard |

## Dependencies

Package versions are declared with `catalog:` and pinned once in the root `pnpm-workspace.yaml` catalog (the versions below are the catalog pins).

- **Express** ^5.3.0 — HTTP server framework
- **@lancedb/lancedb** ^0.42.1 — Default vector database (local, air-gap compatible)
- **@huggingface/transformers** ^4.3.2 — Local embedding runtime for both `local` and `hf-local` arms (the compose service defaults `EMBEDDING_MODEL` to `Xenova/all-MiniLM-L6-v2`, 384-dim, `dtype: "q8"`), plus the CrossEncoder reranker (`AutoTokenizer` + `AutoModelForSequenceClassification`)
- **@langchain/textsplitters** ^1.0.2 + **@langchain/core** ^1.5.6 — Recursive character-based text splitting
- **Parsing libraries** — `pdf-parse` ^1.1.1, `mammoth` ^1.13.1, `officeparser` ^8.4.1, `read-excel-file` ^9.3.29, `youtube-transcript-plus` ^2.0.5
- **multer** ^2.5.0 — Multipart upload handling
- **ollama** ^0.6.4 — Official ollama-js client (embeddings + smoke gate)
- **chromadb** ^3.5.0 — Official Chroma SDK (vector store provider)
- **@zilliz/milvus2-sdk-node** ^3.0.12 — Official Milvus SDK (`VECTOR_DB_PROVIDER=milvus`)
- **pg** ^8.23.1 + **pgvector** ^0.3.1 — pgvector provider (raw Pool, no Prisma)
- **apache-arrow** 21.2.0 (pinned) — Arrow runtime for the LanceDB SDK
- **cors** ^2.8.6 — CORS middleware
- **axios** ^1.22.0 — Server config fetch + status callbacks
- **winston** ^3.19.0 — Structured logging
- **zod** ^4.6.7 — Request validation (shared schemas)
- **commander** ^15.1.0 (devDependency) — `seed:reranker` CLI argument parsing
- **@simmetric-chat/shared** `workspace:*` — Shared Zod schemas and types (only cross-package import; also supplies the zero-dependency `loadRootEnv()` root-`.env` loader — no `dotenv` dependency)

## Embedding providers

Strategy pattern with the `EmbeddingProvider` interface (`embed`, `getDimension`, `getModelName`). Selected via `EMBEDDING_PROVIDER` env var or fetched from the server's `/api/system/settings/embedding-config` endpoint (server config takes priority; env vars are the fallback).

| Provider | Class | Config | Notes |
|----------|-------|--------|-------|
| Local (default) | `LocalEmbeddingProvider` | `EMBEDDING_PROVIDER=local`, `EMBEDDING_MODEL`, `XENOVA_CACHE_DIR` | `@huggingface/transformers` v4 pipeline with `dtype: "q8"` (moved off `@xenova` v2 in the 2026-10-13 HF v4 migration; same Xenova model IDs/dims and `_quantized` cache filenames, so existing seeds need no migration). Remote downloads gated by `HF_ALLOW_REMOTE_MODELS` (default `true`; set `false` for air-gap). Cache dir overridable via `XENOVA_CACHE_DIR` (falls back to `HF_CACHE_DIR`) |
| HF v4 | `HuggingFaceLocalEmbeddingProvider` | `EMBEDDING_PROVIDER=hf-local`, `EMBEDDING_MODEL`, `HF_CACHE_DIR` | Same `@huggingface/transformers` v4 package and model IDs as `local`, but strict air-gap stance: `allowRemoteModels=false`, `allowLocalModels=true`; cache miss = hard error. Same dims → no re-index when switching `local` ↔ `hf-local` |
| OpenAI | `OpenAIEmbeddingProvider` | `EMBEDDING_PROVIDER=openai`, `EMBEDDING_API_KEY` | Native `fetch`. Default model `text-embedding-3-small` (1536-dim), legacy env-arm bound to `https://api.openai.com/v1/embeddings`; the source can instead be a provider RECORD (server `/api/system/settings/embedding-config`): the record's `baseUrl` is used (Bearer only when a key is set) — any openai-typed provider, e.g. LM Studio/llmster (`http://llmster:1234/v1`), works for embeddings. The actual dimension is memoized from the first response vector (LM Studio models can have arbitrary dims); pre-embed default is the static map / 1536. Dual-path key channel for the env-arm: `EMBEDDING_API_KEY` (Zod) or `OPENAI_API_KEY` (raw `process.env`); Zod wins when both are set |
| Ollama | `OllamaEmbeddingProvider` | `EMBEDDING_PROVIDER=ollama`, `OLLAMA_BASE_URL`, `OLLAMA_KEEP_ALIVE` | Official `ollama` (ollama-js) client via `getOllamaClient()`; `keep_alive` flows from `OLLAMA_KEEP_ALIVE` (default `10m`) so the model stays resident between batches. 404 returns an actionable error with `ollama pull` hint |

Providers are cached in a `Map<string, EmbeddingProvider>` via `getEmbeddingProvider()` — keyed by `providerId:model` when a server provider record resolves, or `providerType:modelName` on the env fallback (`getLastEmbeddingConfig()` exposes the last resolved record for metering). Ollama model names (containing `:` or prefixed `ollama/`) are auto-detected even in `local`/`hf-local` mode. `checkEmbeddingModelAvailability()` verifies the 4-file on-disk cache layout (`config.json`, `tokenizer_config.json`, `tokenizer.json`, `onnx/model_quantized.onnx`) for the local and HF v4 providers so a missing model surfaces as a structured 503 instead of a silent 500.

**Air-gap landmine:** HF v4's default `cacheDir` is `.cache/` relative to the library's install directory (inside `node_modules/@huggingface/transformers/`) — a clean install replaces it. For air-gapped deployments, set `HF_CACHE_DIR` (and/or `XENOVA_CACHE_DIR`, `RERANKER_CACHE_DIR`) to a path outside `node_modules` and seed the 4-file cache there.

## Vector store providers

Strategy pattern with the `VectorStoreProvider` interface (`addDocuments`, `search`, `deleteByDocumentId`, `deleteByWorkspaceId`, `getByDocumentId`). `getVectorStore()` prefers the server's runtime config (`GET /api/system/settings/vector-db-config`: `provider`, `url`, `apiKey`) and falls back to env vars.

| Provider | Class | Config | Notes |
|----------|-------|--------|-------|
| LanceDB (default) | `LanceDBProvider` | `VECTOR_DB_PROVIDER=lancedb` | Local disk at `${STORAGE_PATH}/vectors/lancedb`. Workspace tables named `ws_${sanitized}_${shortId}`; global docs use `global`; wiki pages use `wiki_pages` |
| Qdrant | `QdrantProvider` | `VECTOR_DB_PROVIDER=qdrant`, `VECTOR_DB_URL`, `VECTOR_DB_API_KEY?` | Fully wired enterprise provider (REST/axios). Point IDs are deterministic **UUIDv5** (SHA-1 over `SIMMETRIC_CHAT_CHUNK_NAMESPACE` + chunk id); the logical `chunkId` rides in the payload. `ensureCollection` treats 409 as idempotent success (create-race); delete treats 404 as idempotent success. Requires `VECTOR_DB_URL` at construction |
| pgvector | `PgVectorProvider` | `VECTOR_DB_PROVIDER=pgvector`, runtime config URL | Wired in `getVectorStore()`: `case "pgvector"` constructs `new PgVectorProvider(url)` and lazy-provisions (`initialize()` CREATE EXTENSION/TABLE/INDEX IF NOT EXISTS). URL arrives via runtime config from server `/api/system/settings/vector-db-config`, never from collector `DATABASE_URL`. Dim-mismatch policy: BLOCK + re-embed. Reuses `toPgVector`/`parseVectorDim` from `src/utils/pgvectorHelper.ts` |
| Chroma | `ChromaProvider` | `VECTOR_DB_PROVIDER=chroma`, `VECTOR_DB_URL` | Uses the official `chromadb` npm SDK. Intended for mid-scale deployments. Requires `VECTOR_DB_URL` at construction (same as Qdrant) |
| **Milvus** | `MilvusProvider` | `VECTOR_DB_PROVIDER=milvus`, `MILVUS_URL` (or `VECTOR_DB_URL` runtime config) | Official `@zilliz/milvus2-sdk-node` ^3.0.12 ↔ Milvus 2.6 LTS (pure-JS gRPC). Compose trio via `--profile milvus` (dedicated milvus+etcd+minio, pinned tags, official healthchecks). Contract is Qdrant-parity: per-workspace collections, the PK IS the logical chunk id `${documentId}-${chunkIndex}` (VarChar(256), `autoID:false` — upsert idempotent, NO uuidv5 mapping), `consistency_level: "Strong"` per-request (read-after-write vs the Bounded default), filters NARROW-only with the workspaceId arm MANDATORY (values parameterized via SDK `exprValues` — never raw interpolation), delete/get idempotent on missing collections, on-demand memoized `loadCollection`. The SDK nests the status on read arms — the provider normalizes nested/flat via `statusOf`/`statusSuccess` and fails LOUD on mutations. Air-gap: the client is constructed without a `trace` key (no OTel interceptor) and with `telemetry: { enabled: false }` (unit-pinned), because the SDK 3.0.x line enables client telemetry by default — disabling it keeps heartbeat/telemetry egress off the Milvus endpoint. URL chain: settings `VECTOR_DB_URL` > env `VECTOR_DB_URL` > env `MILVUS_URL` |

`getVectorStore()` returns a module-level singleton; switching providers requires a process restart. `withRetry` (exponential backoff, 3 attempts) wraps the Qdrant REST calls in `vectorStore.ts`, the pgvector SQL/DDL in `pgVectorProvider.ts`, and the Milvus SDK calls in `milvusProvider.ts` — LanceDB and Chroma calls are not retried. Non-retryable errors (e.g. Qdrant 404 on a missing collection) are caught inside the retry fn so it does not loop forever.

## Environment variables

Validated by Zod in `src/config/env.ts` (18 schema keys); invalid env causes `process.exit(1)` with an actionable diagnostic naming the resolved `.env` path and missing keys. The `.env` file is resolved by walking up from `__dirname` to the repo-root marker (`pnpm-workspace.yaml`), independent of the operator's `cwd` — **not** `process.cwd()` — with a cwd-adjacent fallback for packaged layouts (e.g. Tauri sidecar) that skip the root merge. The root `.env` is loaded by the zero-dependency `loadRootEnv()` from `@simmetric-chat/shared` (fills only keys absent from `process.env`; per-package `.env` override files have been removed). Every collector schema key is classified in the shared `ENV_EDITOR_CLASSIFICATION` table — `src/__tests__/envEditorParity.test.ts` fails if a schema key is missing a classification.

Rows marked **raw** are deliberately outside the Zod schema and read directly from `process.env`; `src/__tests__/rawEnvReads.test.ts` turns RED if any of them is absorbed into Zod, renamed, or its consumption site is removed (`SIM_INSTANCE_NONCE` is read raw too, but pinned by `listenHost.test.ts` instead).

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `COLLECTOR_SECRET` | **Yes** | — | Shared secret for server-collector auth (sent on `X-Collector-Secret` header). Min 1 char; scaffolding placeholders are refused unless `ALLOW_PLACEHOLDER_SECRETS=1` and `NODE_ENV` is `development` or `test` |
| `ALLOW_PLACEHOLDER_SECRETS` | No | — | Fail-closed override for the placeholder-secret gate, read directly by the env loader's `COLLECTOR_SECRET` validation (not a schema key; pinned in `env.test.ts`): `1` is honoured only when `NODE_ENV` is explicitly `development` or `test` |
| `COLLECTOR_PORT` | No | `3210` | HTTP port for the microservice |
| `COLLECTOR_HOST` | No | — | Explicit listen host passed to `app.listen`; unset keeps Node's all-interfaces bind (`0.0.0.0`, the Docker default). The desktop sidecar sets `127.0.0.1` so the collector is loopback-only |
| `COLLECTOR_URL` | No | `http://localhost:3210` | Self-referencing collector URL (schema key; the collector code itself does not read it — the server uses it to reach this service) |
| `SERVER_URL` | No | `http://localhost:3000` | Main server endpoint for status callbacks and embedding/vector-DB config fetches |
| `STORAGE_PATH` | No | `./storage` | Root for LanceDB vector data (`${STORAGE_PATH}/vectors/lancedb`). Uploads use a fixed `storage/uploads/` path relative to the process cwd, not this key |
| `EMBEDDING_PROVIDER` | No | `local` | `local` (HF v4), `hf-local` (HF v4 air-gap), `openai`, or `ollama` |
| `EMBEDDING_MODEL` | No | — | Model name for the embedding provider (no code default; usually supplied per request via `embeddingModel`. Compose sets `Xenova/all-MiniLM-L6-v2` when unset) |
| `EMBEDDING_API_KEY` | Conditional | — | API key when `EMBEDDING_PROVIDER=openai` |
| `OPENAI_API_KEY` | Conditional | — | **raw** alternative key channel for the `openai` env arm; `EMBEDDING_API_KEY` (Zod) wins when both are set |
| `OLLAMA_BASE_URL` | No | `http://ollama:11434` | Ollama server URL when using Ollama embeddings |
| `OLLAMA_KEEP_ALIVE` | No | `10m` | ollama-js `keep_alive` for warm KV cache between requests (guidance 5–30min; never `-1`/infinite) |
| `XENOVA_CACHE_DIR` | No | `@huggingface/transformers` v4 default | **raw** on-disk cache directory for the `local` provider (falls back to `HF_CACHE_DIR`; air-gap: point outside `node_modules`; the v4 `_quantized` filenames match existing Xenova seeds) |
| `HF_CACHE_DIR` | No | `@huggingface/transformers` default | **raw** on-disk cache directory for the HF v4 (`hf-local`) provider, the `local`-provider fallback when `XENOVA_CACHE_DIR` is unset, and the reranker fallback (air-gap: point outside `node_modules`) |
| `HF_ALLOW_REMOTE_MODELS` | No | `true` | **raw** allow first-use model downloads from the HF hub for the `local` provider and the reranker (`hf-local` always sets `allowRemoteModels=false`); set `false` for air-gapped deployments with a pre-seeded cache |
| `RERANKER_MODEL` | No | `Xenova/bge-reranker-base` | CrossEncoder model for `POST /api/ingest/rerank` (loaded via `@huggingface/transformers` v4 with `dtype: "q8"`) |
| `RERANKER_CACHE_DIR` | No | `HF_CACHE_DIR` → HF default | On-disk cache directory for the reranker model (wins over `HF_CACHE_DIR`; air-gap: point outside `node_modules`) |
| `VECTOR_DB_PROVIDER` | No | `lancedb` | `lancedb`, `qdrant`, `pgvector`, `chroma`, or `milvus` (all five wired — see [Vector store providers](#vector-store-providers)) |
| `VECTOR_DB_URL` | Conditional | — | Qdrant/Chroma endpoint (required when `VECTOR_DB_PROVIDER=qdrant` or `chroma`); for milvus it is the runtime-config form (DB > ENV resolution on the server side) |
| `VECTOR_DB_API_KEY` | Conditional | — | Qdrant API key (optional); for milvus it is the endpoint token (`user:password`) via the same runtime-config key |
| `MILVUS_URL` | Conditional | — | Milvus gRPC endpoint env/compose alias (compose-network convention `http://milvus:19530`; no schema default). Consulted only when neither the settings value nor env `VECTOR_DB_URL` is set |
| `MAX_UPLOAD_SIZE_MB` | No | `100` | Upload size cap in MB (integer, 1–2048). Shared with the server's `CONNECTOR_INGEST_MAX_BYTES` pre-dispatch wall — keep one value in the root `.env` so both processes agree |
| `LOG_LEVEL` | No | `info` | **raw** Winston log level, read at module load. Not a collector schema key (the server validates it as a 4-value enum) |
| `SIM_INSTANCE_NONCE` | No | — | **raw** per-instance anti-spoofing nonce; when set, `GET /api/health` echoes it as `instanceNonce` to a loopback caller only (the desktop shell's readiness handshake). Pinned by `listenHost.test.ts`, not `rawEnvReads.test.ts` |

There is **no** `DATABASE_URL` env var on the collector — the collector never reads one from its own environment. The pgvector provider receives the Postgres URL at runtime from the server's `/api/system/settings/vector-db-config` endpoint. Do not add a `DATABASE_URL` env var.

Chunk size (1000 chars) and overlap (200 chars) are hardcoded in `src/routes/ingest.ts` and can be overridden per-call via `chunkText()` options. They are **not** environment variables. Wiki page ingestion uses 800/100.

## Testing

The collector has a dedicated Jest test suite under `src/__tests__/`:

| File | Coverage |
|------|----------|
| `embeddings.test.ts` | `OllamaEmbeddingProvider` — actionable 404 error messages, generic non-404 errors, successful embedding response; `LocalEmbeddingProvider` cold-start `progress_callback` |
| `embeddingsUsage.test.ts` | Cloud-embedding metering — `OpenAIEmbeddingProvider.embed` returns `{ embeddings, usage? }` with the response's `usage.prompt_tokens` per call; local/Ollama/HF arms omit `usage` (never a fabricated fallback row) |
| `env.test.ts` | Env schema pins — `vectorDbProviderSchema` accepts `milvus` with the `lancedb` default invariant, `MILVUS_URL` optional/pass-through, schema declares the key; `COLLECTOR_SECRET` placeholder gate refuses the compose placeholder unless `ALLOW_PLACEHOLDER_SECRETS=1` and `NODE_ENV` is `development`/`test` |
| `envEditorParity.test.ts` | Collector `envSchema` ↔ shared `ENV_EDITOR_CLASSIFICATION` parity — every collector schema key has a classification |
| `listenHost.test.ts` | Source pins for the desktop sidecar seams — `COLLECTOR_HOST` optional in the schema and threaded to `app.listen`; `SIM_INSTANCE_NONCE` echoed only to a loopback caller; `shutdownCollector` wired to SIGTERM/SIGINT (source-only, never imports `index.ts`; `index.ts` also registers SIGBREAK) |
| `envExampleParity.test.ts` | Collector `envSchema` ↔ root `.env.example` parity tripwire (shape-only introspection; 18-key sentinel; one-way schema ⊆ file enforcement; `OPENAI_API_KEY` stays a commented pointer) |
| `rawEnvReads.test.ts` | Raw `process.env` channel behavioral guard — `HF_ALLOW_REMOTE_MODELS`, `XENOVA_CACHE_DIR`, `HF_CACHE_DIR`, reranker cache chain, `OPENAI_API_KEY` dual-path, `LOG_LEVEL`; turns RED if any raw read is absorbed into Zod |
| `hfLocalEmbedding.airgap.test.ts` | HF v4 provider air-gap stance (`allowRemoteModels=false`, cache miss = hard error, dtype `q8`) |
| `reranker.airgap.test.ts` | `CrossEncoderReranker` air-gap stance — no network on score, cache miss = hard error, sigmoid arithmetic, env stance, HF v4 `AutoModelForSequenceClassification`/`dtype: "q8"` API, DESC sort, batched pair alignment (7 tests) |
| `parseWorker.test.ts` | Bounded parse Worker — round-trip, timeout, OOM and concurrency-ceiling tests against synthetic Workers; `handleParseRequest` sanitization of cap/unknown errors; `parseFile` facade delegation |
| `parserCaps.test.ts` | Parser caps — ZIP check runs before the office parser is reached, PDF page cap in both the salvage and normal branches, extracted-text cap at the single exit point |
| `parser.test.ts` | `parseOffice` PPTX fallback behavior (degraded `parserFallback` result on officeparser rejection, normal passthrough, fallback warning log) |
| `parserOcrRouting.test.ts` | `ocrMode` (`auto`/`vision`/`skip`) routing and `ocrSkipped` graceful degradation |
| `parserPdfMagicBytes.test.ts` | PDF magic-byte safeguard — text-like extensions whose first 1024 bytes carry `%PDF-` are re-routed to the PDF parser (AI-ACT.txt incident); non-PDF text degrades gracefully |
| `parserXlsx.test.ts` | XLSX parser on a committed two-sheet fixture — `=== Sheet: <name> ===` headers, tab-separated rows, rich text/hyperlink/formula flattening; broken workbooks reject |
| `zipGuard.test.ts` | ZIP expansion guard — declared ratio/absolute caps, truncated and decoy EOCD handling, ZIP64 refusal, streaming actual-expansion verification, legacy OLE pass-through |
| `ingest.test.ts` | Route-level behavior (auth boundary, query `dimension` exposure, `documentIds` allowlist forwarding/fail-closed/400 rejection, reembed idempotency + shared chunk-id, metadata stamping + query filters, boundary progress + cooperative cancellation with asserted axios notifies, `dispatchId` terminal-notify echo, `documentName` pass-through/fallback and YouTube transcript-derived naming) |
| `ingest.rerank.test.ts` | `POST /api/ingest/rerank` — missing/wrong secret → 401, Zod 400, DESC sort with sigmoid scores, 500 on reranker failure |
| `ollamaClient.test.ts` | `getOllamaClient()` Map-keyed lazy singleton (host\|timeoutMs\|auth cache key) |
| `ollamaKeepAliveEnv.test.ts` | `OLLAMA_KEEP_ALIVE` Zod default (`10m`) and operator override passthrough |
| `vectorStore.test.ts` | LanceDB/Qdrant provider behavior (409/404 idempotency, metadata pre-filter must-clauses, `documentIds` allowlist clauses + post-filter + empty fail-closed for both providers, LanceDB filter degrade); `getVectorStore` Milvus switch arm |
| `chromaProvider.test.ts` | `ChromaProvider` unit tests with mocked chromadb SDK |
| `pgvectorHelper.test.ts` | `toPgVector` serializer + `parseVectorDim` dim-mismatch guard |
| `pgVectorProvider.test.ts` | `PgVectorProvider` unit tests — mocked `pg.Pool`: table-name derivation, dim-mismatch BLOCK, upsert/search/delete SQL shape, `documentIds` allowlist (ANY clause + post-filter, empty zero-query, absent unchanged), batch cap, `close()`, optional `registerTypes` |
| `milvusProvider.test.ts` | **`MilvusProvider` unit suite (23 tests)** — SDK-mock harness: no-trace + telemetry-disabled construction pins, fail-loud initialize (connectPromise + checkHealth), upsert PK shape, Strong consistency arm, mandatory workspace filter + `exprValues` parameterization (hostile input), `documentIds` allowlist (IN arm + post-filter, empty fail-closed, absent unchanged), delete ×2 idempotent, empty-array no-op, getByDocumentId twins, memoized init + create-race, `statusOf` nested/flat response normalization (mocks mirror live-verified response shapes) |
| `milvusProvider.integration.test.ts` | **LIVE twin** — read-after-write (Strong), upsert idempotency, filter matrix (foreign-ws / `documentTypes IN` / date-range), delete→get→re-delete, ghost arms, COSINE polarity — skip-guarded behind `MILVUS_AVAILABLE=true` + `MILVUS_TEST_URL` (the dev infra compose file `docker/docker-compose.infra.yml` publishes `127.0.0.1:19530`; the main compose file only exposes it on the compose network). The jest config carries the uuid@13 ESM `transformIgnorePatterns` allowlist |
| `pgVectorProvider.integration.test.ts` | **LIVE twin** — real Postgres + pgvector on `localhost:5433`: upsert → search → delete round-trip, HNSW index on the cosine opclass, upsert idempotency, dim-mismatch BLOCK via `ALTER TABLE`; skip-guarded by `PGVECTOR_AVAILABLE` from `integration-globalSetup.cjs` |
| `chromaProvider.integration.test.ts` | **LIVE twin** — real Chroma container: add/search round-trip, `workspaceId` filter, delete→re-delete idempotency, `getByDocumentId`, 404-as-empty on a missing collection; skip-guarded behind `CHROMA_AVAILABLE` |

```bash
pnpm --filter collector test                          # Run the collector unit test suite (part of root `pnpm test`)
pnpm --filter collector test -- -t "Ollama"           # Run a single test by name
pnpm --filter collector test -- src/__tests__/parser.test.ts  # Run a single test file
```

**Integration tests** (`*.integration.test.ts`, excluded from the unit suite) hit real services and are run via `test:integration`; each suite self-skips when its service or gate is absent:

```bash
# pgvector (pgVectorProvider.integration.test.ts) — dedicated DB on port 5433,
# auto-probed by integration-globalSetup.cjs (skips when unavailable):
docker run -d -p 5433:5432 -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=pgvector_test pgvector/pgvector:pg19
pnpm --filter collector test:integration

# Chroma (chromaProvider.integration.test.ts, gated behind CHROMA_AVAILABLE):
# the `chroma` service is commented out in docker/docker-compose.yml and uses
# `expose` (no host port) — run the image with a published port instead:
docker run -d -p 8000:8000 chromadb/chroma:latest
CHROMA_AVAILABLE=true VECTOR_DB_URL=http://localhost:8000 \
  pnpm --filter collector test -- --config jest.config.integration.cjs --testPathPattern="chromaProvider"

# Milvus (milvusProvider.integration.test.ts, gated behind MILVUS_AVAILABLE):
docker compose -f docker/docker-compose.infra.yml --profile milvus up -d
MILVUS_AVAILABLE=true MILVUS_TEST_URL=http://localhost:19530 \
  pnpm --filter collector test -- --config jest.config.integration.cjs --testPathPattern="milvusProvider"
```

`integration-globalSetup.cjs` refuses to run when `DATABASE_URL` is set (a guard against writing to the main dev database), probes pgvector availability, and `setup-integration.ts` pins the test URL to `postgres://test:test@localhost:5433/pgvector_test`.

No end-to-end ingestion coverage exists: the server's integration tests do not exercise the full upload → parse → chunk → embed → store → callback flow — `documentCascade.integration.test.ts` notes "the collector is not available in the test environment" and skips collector-dependent steps. Collector integration tests (`test:integration`) cover only the pgvector/Chroma/Milvus providers against real services.

## How it fits into the monorepo

```text
shared ← collector
shared ← server
```

- The collector **only imports from `@simmetric-chat/shared`** (Zod schemas and types). It never imports server services, Prisma clients, or route handlers.
- The main server forwards uploaded documents to the collector over HTTP and receives status callbacks in return (authenticated with `COLLECTOR_SECRET`).
- The server sends its visible-document allowlist as `filters.documentIds`; the collector narrows every provider search to it (an empty allowlist short-circuits to zero results without embedding or querying).
- This isolation allows the collector to run on a separate node or container with no Prisma/ORM access. The only direct database path is the optional pgvector vector-store provider, which receives its Postgres URL at runtime from the server — critical for air-gapped deployments.
- The server performs hybrid search by combining collector vector results with PostgreSQL `tsvector` full-text results using Reciprocal Rank Fusion (RRF). The collector provides only the vector search half; it does not run `to_tsvector` or write to `document_chunks`.
- The server calls `POST /api/ingest/rerank` post-RRF to re-score the fused candidate list with the collector's CrossEncoder (read-only, gated by `requireCollectorSecret` like every other route).
- The collector is **not** involved in MCP Marketplace operations — all marketplace state lives in PostgreSQL, managed exclusively by the server package.

## License

AGPL-3.0-or-later. See the [root LICENSE](../../LICENSE) for the full terms.
