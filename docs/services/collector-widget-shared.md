<!-- generated-by: gsd-doc-writer -->
# Collector, Widget, and Shared

A practical development guide to three packages that sit on the service boundary: `packages/collector` turns documents into searchable vectors, `packages/widget` exposes the embeddable visitor chat, and `packages/shared` owns the contracts used across package boundaries. Use this guide to locate the right extension point and understand which other process must change with it; the embed integration and public `postMessage` protocol remain documented in [../WIDGET.md](../WIDGET.md).

## Cooperation at a Glance

The collector and widget are independent Express services. Neither imports server code, and they do not call each other. The API server coordinates both: it dispatches ingestion and hybrid-search work to the collector, and it owns widget persistence, tenant checks, licensing, and the agent pipeline behind the widget service.

```text
Document/admin paths                  Visitor browser
        |                                  |
        v                                  v
packages/server  <---- HTTP ---->  packages/collector
        |                           parse -> chunk -> embed
        |                           -> vector provider
        |
        | HTTP + X-Api-Key
        v
packages/widget Express service <---- sandboxed Preact iframe
        |                                  ^
        +---- loader JS + iframe HTML -----+

packages/server, packages/collector, and packages/widget
                import @simmetric-chat/shared
```

Two boundary rules explain most design decisions:

- **`@simmetric-chat/shared` is the only cross-package TypeScript import.** Do not import implementation modules from server, collector, frontend, or widget into one another. Service-to-service behavior crosses HTTP, not a package import.
- **Runtime configuration comes from the repository-root `.env`.** `loadRootEnv()` fills only variables absent from `process.env`; effective precedence is `process.env > root .env > package Zod default`. There is no collector- or widget-specific runtime `.env` layer. The root `.env.example` is the canonical template.

| Package | Runtime role | Main entry points |
|---|---|---|
| Collector | Internal HTTP service on port 3210; document parsing, chunking, embeddings, vector search and storage | `packages/collector/src/index.ts`, `routes/ingest.ts` |
| Widget | Public embed service on port 3211 plus a Preact browser application | `packages/widget/src/index.ts`, `routes/`, `widget/index.tsx` |
| Shared | Dependency-free domain contracts and small pure helpers, with `zod` as its only external runtime dependency | `packages/shared/src/index.ts` and its barrels |

All three packages compile as CommonJS. The widget's browser bundle is a separate Vite IIFE artifact, not the Express service's `dist/` output.

## Collector: Ingestion and Retrieval Pipeline

### Request path and isolation boundary

`src/index.ts` creates the Express app and mounts the ingest router below `/api`. There is deliberately no application-wide JSON parser: routes that accept JSON install a size-bounded parser **after** `requireCollectorSecret`, so unauthenticated requests cannot make the service parse a large body first. Multipart uploads use Multer.

Every ingest-router operation requires the `X-Collector-Secret` header. The effective health endpoint is `GET /api/health`, registered in `src/index.ts`, and is the unauthenticated liveness exception. The collector is not a browser-facing API and disables CORS reflection.

The public parser entry is `services/parser.ts`. Keep request paths on `parseFile()`: it delegates to `parserWorkerPool.ts`, which runs `parserCore.ts` on a `worker_threads` Worker with bounded heap, a wall-clock timeout, at most two active parse Workers, and a bounded queue. A Worker failure rejects the parse; there is intentionally no fallback to hostile parsing on the main thread. `parserCore.ts` is the implementation, not a request-path entry point.

The upload route accepts PDF, Markdown, TXT, CSV, DOCX, XLSX, and PPTX files, with `MAX_UPLOAD_SIZE_MB` enforced by Multer (default 100 MB). The parser also applies document-size, extracted-text, PDF-page, and ZIP-expansion limits. Text-like files containing PDF magic bytes are rerouted to the PDF parser. Vision OCR is orchestrated by the server; the collector consumes the `auto`/`vision`/`skip` routing signal and reports skipped OCR rather than starting a second local OCR pipeline.

### Parse, chunk, embed, store

The main `POST /api/ingest` flow in `routes/ingest.ts` is the canonical write path:

1. Validate multipart fields with `IngestUploadBodySchema`, then poll the server for cooperative cancellation before parsing.
2. Parse through the bounded Worker facade and report processing progress.
3. Split extracted text with `chunkText()` in `services/chunker.ts`. It uses LangChain's `RecursiveCharacterTextSplitter`; ordinary documents use chunk size 1000 with overlap 200, while wiki pages use 800/100. These values are route inputs, not environment settings.
4. Resolve an embedding provider and embed in slices of 64 chunks, preserving chunk/vector order and checking cancellation between slices.
5. Build `VectorDocument` records with the stable logical id `${documentId}-${chunkIndex}`, the text, workspace/document identity, citation metadata, and document type/creation timestamps used by metadata filters.
6. Write through `getVectorStore()`, report completion to the server, remove the temporary upload, and return chunk text in the response.

The response is checked producer-side with `IngestResponseSchema` before it is sent. This is load-bearing: the server uses returned `chunks[].chunkText` to populate PostgreSQL full-text-search columns. The vector store is not a replacement for that relational FTS write, and the collector does not use Prisma or write the server's document rows.

Progress and terminal state travel back through `PUT ${SERVER_URL}/api/documents/:documentId/status`, authenticated with the same collector secret. Notifications are best-effort and failures are logged. Cancellation polls are fail-open; the server remains responsible for the final document-state race guards. Remote embedding usage/privacy receipts, when applicable, ride the terminal notification rather than creating a separate collector persistence path.

### Embedding strategies

`services/embeddings.ts` exposes the common `EmbeddingProvider` surface: `embed(texts)`, `getDimension()`, and `getModelName()`.

| Selection | Implementation and development concern |
|---|---|
| `local` | Default local Hugging Face Transformers v4 execution using Xenova-compatible model ids and `XENOVA_CACHE_DIR`; first-use remote model access is controlled by `HF_ALLOW_REMOTE_MODELS` |
| `hf-local` | Strict local-cache Hugging Face provider using `HF_CACHE_DIR`; remote models are disabled and a cache miss is an error |
| `openai` | OpenAI-compatible `/v1/embeddings`; supports the configured provider base URL and captures real prompt-token usage when returned |
| `ollama` | Ollama embeddings through the collector-local client, including `OLLAMA_KEEP_ALIVE` |

Resolution tries the server's secret-protected `/api/system/settings/embedding-config` endpoint first, then falls back to collector environment settings. Provider instances are cached by effective provider/model identity; a per-request model override therefore must remain part of the cache key. `checkEmbeddingModelAvailability()` pre-flights the local four-file quantized model cache for wiki ingestion, returning a structured unavailable response instead of an opaque model-load failure.

Keep `HF_CACHE_DIR` and `XENOVA_CACHE_DIR` outside `node_modules` for durable or air-gapped installations. Changing embedding models can change vector dimensions and always requires a deliberate reindexing decision; do not mix newly embedded vectors into an existing incompatible index.

### Vector-store strategies

`services/vectorStore.ts` defines the shared `VectorStoreProvider` interface: add, search, delete by document, delete by workspace, and retrieve all chunks for a document. `getVectorStore()` resolves server runtime configuration first and environment configuration second, then caches one provider for the process lifetime. **Restart the collector after changing the selected vector provider.**

| Provider | Module | Storage/routing behavior |
|---|---|---|
| LanceDB (default) | `services/vectorStore.ts` | Local files below `${STORAGE_PATH}/vectors/lancedb`; workspace-named tables; explicit dimension-mismatch checks |
| Qdrant | `services/vectorStore.ts` | Workspace collections; logical chunk ids map to deterministic UUIDv5 point ids while the original id remains in payload metadata |
| Chroma | `services/vectorStore.ts` | Chroma collections through its HTTP client; requires the resolved vector DB URL |
| pgvector | `services/pgVectorProvider.ts` | Raw `pg.Pool`, no Prisma; lazily provisions per-dimension `chunk_vectors_<dim>` tables and cosine HNSW indexes |
| Milvus | `services/milvusProvider.ts` | Workspace collections and string chunk-id primary keys; SDK telemetry is explicitly disabled |

The pgvector arm is the deliberate exception to “the collector does not touch the application database”: it queries vector tables directly through `pg`, but receives the connection URL from the server's vector-DB runtime-config endpoint and never reads `DATABASE_URL` from its own environment. It still has no ORM or relational document-write path.

Collection naming is centralized in `buildCollectionName()` in `routes/ingest.ts`: ordinary workspaces get workspace-derived names, `global` stays global, and archive-prefixed workspace ids use the shared `wiki_pages` table. Preserve the Qdrant UUID namespace and the `${documentId}-${chunkIndex}` logical id; changing either invalidates existing index identity.

### Read and maintenance routes

| Route | Responsibility |
|---|---|
| `POST /api/ingest/query` | Embed a query and run scoped vector search, returning results plus the embedding dimension |
| `POST /api/ingest/rerank` | Lazily run the local CrossEncoder over server-fused candidates and return descending sigmoid scores |
| `GET /api/ingest/chunks/:documentId` | Recover a document's stored chunks, including for FTS reindexing |
| `POST /api/ingest/reembed` | Delete and rewrite a document's vectors from supplied chunk text; an empty chunk list is a no-op, not a delete |
| `POST /api/ingest/youtube` | Transcript extraction followed by the standard chunk/embed/store path |
| `POST /api/ingest/wiki-pages` and its DELETE counterpart | Replace or remove wiki-page vectors in `wiki_pages` |
| `POST /api/ingest/archive-page` | Parse-only archive import with a server callback; no chunking, embedding, or vector write |
| `DELETE /api/ingest/:documentId` | Remove a document's vectors from the resolved workspace collection |

For normal chat retrieval, the server—not the collector—owns the hybrid pipeline. `hybridSearchService` combines collector vector results with PostgreSQL FTS through native RRF and optionally calls the collector reranker. Query filters may include document types and date bounds; provider-side filtering varies, so the server applies the authoritative document metadata backstop after retrieval. In particular, do not treat a LanceDB or Chroma result set as proof that all newer metadata filters were applied locally.

## Widget: Loader, Session, and Chat Flow

### Two runtimes in one package

`src/index.ts` exposes `createApp()` for the Express service and starts it only when executed directly. Middleware order matters: the widget-specific CORS handler and JSON parser run first; static widget assets and loader routes are mounted under `/widget`; chat passes through daily and burst limiters before session validation.

The browser application under `src/widget/` is **Preact**, not the frontend's React application. `src/widget/index.tsx` renders `App.tsx`; `vite.widget.config.mts` builds one IIFE at `dist-widget/app.js`, injects CSS into JavaScript, and inlines the vendored Inter font. The Express static layer serves that generated file. After changing anything below `src/widget/`, run `build:widget` or the development server will keep serving the previous bundle.

### Loader and resolved configuration

1. The host page loads `GET /widget/:widgetId.js`. The loader reads the target container and widget id from DOM data attributes, creates the sandboxed iframe, owns the real embed's host-side FAB, and installs the `postMessage` bridges.
2. The iframe document is `GET /widget/:widgetId`. `routes/loader.ts` derives the visitor origin from the document request's `Referer`, fetches the internal widget config from the server, resolves locale and localized content through shared helpers, and builds a typed `WidgetBlock`.
3. The block is JSON-serialized with `<` escaped, placed in `<script type="application/json" id="widget-config">`, and followed by `/widget/app.js`.
4. `useWidgetConfig()` reads that single DOM block, validates it with `parseWidgetBlock()`, maps API positions to client positions, applies the four supported inline branding variables, and initializes widget i18n.

`widgetBlockSchema` is intentionally tolerant at field level: stale or partly damaged blocks fall back per field instead of replacing the entire widget with an unrelated default configuration. This compatibility posture does not make arbitrary input authoritative—the loader still obtains tenant configuration from the server, and server-derived license/origin fields are not accepted from client input.

Locale selection is request-driven: an explicit supported loader locale wins, then `Accept-Language`, then the widget fallback locale. Text and suggested-question fallback logic belongs to `resolveWidgetTexts()` and `resolveSuggestedQuestions()` in shared, not a second loader- or client-specific implementation. Widget chrome ships the same eight built-in locales as the main UI; run the widget/root i18n parity checks after changing strings.

### Session and persistence flow

`useWidgetChat()` first asks the loader for the persisted session, transcript, chat pairing, and memory timestamp. Only after that handshake does it decide whether to create a session. Session creation is `POST /api/sessions`; `routes/session.ts` validates the body with `widgetSessionCreateSchema` and delegates to the server through `widgetApi.createSession()`.

The iframe is sandboxed with `allow-scripts allow-forms` and **without** `allow-same-origin`. It therefore has an opaque origin and does not use iframe-local storage. The loader persists state on the parent page through `simmetric:storage-get`/`storage-data`/`storage-set`, correlated by request id and checked by sender window. A null storage-set value deletes the key from both backing stores.

The configured chat-memory window is a client-side restore policy: `never`, `hours`, `days`, or `session`. `session` selects the parent's session storage; the other modes use local storage. Time-based expiration is measured from the last persisted transcript write. Expiring or rotating a conversation does not delete server chat rows. Session/chat pairing is restored only when the saved chat token matches the restored session token.

On chat and lead requests, `middleware/session.ts` requires `X-Session-Token`, validates it against the server on every request, fetches current widget config, attaches both to the Express request, and warms the config caches. A 401 during a send causes the client to rotate an expired restored session once and retry; a fresh session also invalidates the old persisted chat pairing.

### Streaming chat flow

1. The client POSTs `{ message, chatId?, locale? }` to `/api/chat/:widgetId/stream` with the session token and, when known, `X-Widget-Origin`. The body is validated with `widgetChatRequestSchema`; only the eight built-in chat locales cross into the agent request.
2. Widget limiters enforce the daily per-widget/per-visitor message budget before the per-widget burst limit. Redis provides shared counters when configured; otherwise limiters use their in-process fallback.
3. `routes/chat.ts` calls the server's internal widget search with the **widget id**, not visitor-supplied workspace ids. The server resolves the workspace whitelist and runs its RAG path, preventing the browser from choosing arbitrary workspaces.
4. A failed or empty pre-search emits a machine-readable `status: rag-degraded` event and sets `disableRagSearch` upstream. The client translates the warning locally; chat continues without the pre-search context.
5. The route proxies to `${SERVER_URL}/api/internal/widget/chat/stream` with `X-Api-Key: WIDGET_API_KEY`, widget/session identity headers, and the same forwarded visitor origin. It relays SSE bytes while removing `thinking` blocks, including blocks split across network chunks.
6. The session message counter increments only after the upstream connection succeeds. Client disconnects abort the upstream request.
7. `useWidgetChat()` handles `chat`, `token`, `status`, `citations`, `done`, and `error`. The `chat` event supplies the server chat id reused by later turns; `done` is deduplicated and may attach the boolean-only privacy verdict. Transcript persistence happens on `done`, `error`, and unmount—never per token.

`routes/lead.ts` follows the same authenticated-session seam. It validates `widgetLeadSubmitSchema` (including explicit privacy consent), checks that lead capture is enabled, and sends the server the WidgetSession database id rather than the bearer-like session token.

### Configuration cache and origin enforcement

`services/widgetConfigCache.ts` owns the widget config cache used by the config route, session middleware, and limiters: Redis first, then five-minute node-local memory, then a fresh server fetch. Upstream failures in limiter resolution receive a 30-second negative cache before global defaults are used. The authenticated `POST /api/config/:widgetId/cache-bust` route clears both config layers, the negative marker, and that widget's Redis rate-limit counters so relaxed limits take effect without waiting for stale counters to expire.

Origin policy is an end-to-end server concern, not just a CORS header. The loader derives the embed origin, the client echoes it, `widgetApi.ts` forwards it, and the server re-evaluates the widget allowlist at session/config/search/chat/lead boundaries. The loader document also receives a request-origin-aware CSP. Preserve the iframe sandbox and sender-window checks; making the iframe same-origin or moving persistence into it changes the security and compatibility model.

For embed snippets, the complete `simmetric:*` protocol, CSP deployment checks, and operator-facing origin behavior, use [../WIDGET.md](../WIDGET.md).

## Shared: Contracts, Not Service Implementations

`packages/shared/src/index.ts` is the public barrel. Consumers import from `@simmetric-chat/shared`, not deep source paths. The package contains schemas and inferred types, shared constants, cross-package structural types, pure normalization/resolution helpers, and the Node-only root env loader. It must not acquire service business logic, imports from another workspace package, or another external runtime dependency.

| Area | Primary files | Why it matters here |
|---|---|---|
| Ingest wire contracts | `schemas/ingest.schema.ts` | Aligns collector producers with server consumers for upload, response/callback, query, rerank, reembed, wiki, deletion, and archive parsing |
| Widget admin/runtime contracts | `schemas/widget.schema.ts` | Owns admin writes, visitor chat/session/search/lead bodies, localization, runtime config, memory modes, and shared text resolvers |
| Loader block | `schemas/widgetBlock.schema.ts` | One producer/consumer contract for the loader literal and browser parser |
| Shared entity/citation types | `types/index.ts`, `types/provider.ts`, `types/license.ts` | Keeps metadata such as `ChunkMetadata` and `SourceCitation` consistent; `workspace` remains a legacy citation alias normalized to `rag` |
| Environment vocabulary | `schemas/env.schema.ts`, `config/loadEnv.ts` | Owns embedding/vector enums and defaults plus root `.env` discovery and merge semantics |
| Constants and pure utilities | `constants/`, `utils/`, `connectors/platformAdapter.ts` | Supplies cross-package permissions/license/provider constants and side-effect-free shared behavior |

### Adding or changing a contract

1. Create or edit `packages/shared/src/schemas/<name>.schema.ts`. Export both the Zod schema and its inferred type where consumers need them.
2. Re-export the public surface from `schemas/index.ts` and confirm it is reachable through `src/index.ts`. Use `safeParse()` at route trust boundaries so invalid input becomes a 400 rather than an uncaught parse failure.
3. Update the producer and consumer in the same change. For ingestion, keep `chunkText`, status values, optional usage/privacy additions, and chunk-id semantics aligned. For widget config, distinguish the server's `widgetConfigResponseSchema` from the resolved browser-facing `widgetBlockSchema`.
4. Prefer additive optional/defaulted fields for wire compatibility. Persisted strings that contain JSON—such as `allowedOrigins` and `autoOpenUrlPatterns` in their admin/storage contracts—must not silently become arrays on only one side.
5. Rebuild shared before direct collector/server builds or Jest runs, then run the affected suites on both sides.

`loadRootEnv` is the important browser exception in the barrel: it uses Node filesystem/path modules and is exported for server-side Node consumers only. Browser code must not value-import it. This does not prohibit all runtime shared imports in the widget bundle—`WIDGET_LOCALES` and the widget-block helpers are legitimate browser-safe imports—but keep Node-only exports out of that graph.

## Development Workflow

Run commands from the repository root. Generate Prisma and build shared before broad build/lint/typecheck/test work as required by the root task graph.

```bash
pnpm install
pnpm db:generate
pnpm --filter @simmetric-chat/shared build

pnpm --filter @simmetric-chat/collector dev
pnpm --filter @simmetric-chat/widget dev
```

`pnpm dev` starts the full four-service development stack when you need the API server and frontend as well. The widget requires `WIDGET_API_KEY` in root `.env`; the collector requires a non-placeholder `COLLECTOR_SECRET` in production. Both also consume `SERVER_URL`; the widget's server API key must match the server-seeded widget key path.

### Builds and tests

| Task | Command | Notes |
|---|---|---|
| Build shared | `pnpm --filter @simmetric-chat/shared build` | Produces `packages/shared/dist/`; required by collector builds/tests and widget production builds |
| Build/test collector | `pnpm --filter @simmetric-chat/collector build` / `... test` | Collector Jest maps shared to `shared/dist/index.js` |
| Collector integration tests | `pnpm --filter @simmetric-chat/collector test:integration` | Uses real pgvector/Postgres infrastructure rather than the unit-test mocks |
| Build widget service | `pnpm --filter @simmetric-chat/widget build` | TypeScript service output in `dist/` |
| Build/test widget | `pnpm --filter @simmetric-chat/widget build:widget` / `... test` | Browser IIFE output in gitignored `dist-widget/`; widget Jest maps shared to source |
| Test shared | `pnpm --filter @simmetric-chat/shared test` | Includes contract and localization parity suites |
| Widget locale parity | `pnpm --filter @simmetric-chat/widget i18n:check` | Required after widget UI-string changes; root `pnpm i18n:check` also covers frontend parity |

High-value suites when changing the cooperation seams are collector `ingest.test.ts`, `parser.test.ts`, `embeddings.test.ts`, and `vectorStore.test.ts`; widget `loader.test.ts`, `session-route.test.ts`, `chat.proxy.test.ts`, `widgetConfigCache.test.ts`, and `widgetApp.test.ts`; and shared `ingestSchemas.test.ts`, `widget-schemas.test.ts`, `widgetLocalization.test.ts`, and `widgetLocalesParity.test.ts`. Seam tests that read source as text are intentional guards for browser behavior that the Node Jest environment cannot render directly.

### Common failure modes

- **A collector change cannot see a new shared export:** rebuild `@simmetric-chat/shared`; its direct Jest config resolves `dist`, not source. Running through Turbo also supplies the upstream build.
- **The widget service reflects TypeScript changes but not UI changes:** rebuild with `build:widget`; `dist-widget/app.js` is the served artifact.
- **A vector provider setting appears ignored:** `getVectorStore()` is a process singleton, so restart the collector after changing provider configuration.
- **Search or ingest reports a vector-dimension mismatch:** reindex deliberately after an embedding-model change; do not bypass the provider's dimension guard.
- **An air-gapped local model fails before inference:** verify all required cache files and keep the cache outside `node_modules`; `hf-local` will not download a missing model.
- **A restored widget conversation disappears or attaches to the wrong chat:** check the parent-page storage handshake, memory scope, and session-token/chat-id pairing before changing server chat persistence.
- **A restricted embed renders but cannot start a conversation:** inspect the loader-derived `X-Widget-Origin` path and server allowlist response; CORS alone is not the enforcement mechanism.
- **A parser change works in a direct unit call but bypasses production limits:** route file parsing through `parser.ts` and its Worker pool, not a new direct `parserCore.ts` request-path call.

## Related Documents

- [../ARCHITECTURE.md](../ARCHITECTURE.md) — system-wide topology, hybrid RAG, and service data flows
- [../WIDGET.md](../WIDGET.md) — embed installation, public protocol, branding, CSP, and deployment checks
- [../CONFIGURATION.md](../CONFIGURATION.md) — complete root environment reference and provider settings
- [../TESTING.md](../TESTING.md) — repository-wide test harness and integration/E2E prerequisites
- [../SERVICES.md](../SERVICES.md) — server-side service layer behind the internal widget and collector APIs
