# DLP Document Pipeline — Operator Guide

Phase 192 (DLP-01..06). How document PII detection, masking, and unmasking work for administrators and operators.

## Overview

When DLP document scanning is enabled for a workspace, every uploaded document passes through an **async pg-boss scan** after ingest completes:

1. **Detect** — 3-tier pipeline: admin-configurable regex patterns (`dlpPatternService`), checksum validation for fixed-format Italian identifiers (Codice Fiscale incl. omocodia, P.IVA, IBAN — `dlpChecksum`), and LLM contextual NER for names/addresses through the selectable DLP analysis model (automatic local Ollama by default — see [Selectable NER model](#selectable-ner-model-dlp-01) below).
2. **Mask** — detected entities become document-wide numbered placeholders (`[PERSON_1]`, `[GOV_ID_2]`, …). Masking is idempotent (mask∘mask = mask) — the placeholder syntax can never re-match.
3. **Re-embed masked** — `document_chunks.chunkText` is rewritten with masked text, FTS `searchVector`/`searchVectorMulti` recomputed, and vectors re-embedded via the collector `/api/ingest/reembed` endpoint. No unredacted vector remains searchable.
4. **Encrypt entity originals** — every detected entity value is stored AES-256-GCM encrypted in `dlp_entities.originalEncrypted` (`encryptionService`, ENCRYPTION_KEY contract). The full original document text is never rewritten or encrypted by the DLP path, so the original uploaded file remains the clean copy; masking is one-way for entity values, whose encrypted rows are the only clean copy.

## Admin controls

### Per-workspace toggle (DLP-01)

Settings → Workspaces → **DLP document scan** switch (per-workspace column `workspaces.dlpDocumentScanEnabled`, default **off**).

- The toggle is **disabled with a gate-blocked helper** until the eval gate (below) has passed — disabling is never blocked.
- The switch patches local form state only; a failed save shows an error (`setError` in `workspace-edit-page.tsx`) but does not revert the flipped value — the workspace row is refetched only after a successful save.

### Selectable NER model (DLP-01)

The NER pass uses a **dedicated** DLP analysis model resolved independently of the chat model chain — the chat default is never inherited.

- **Setting and default:** the global `DLP_MODEL` key (see [CONFIGURATION.md](CONFIGURATION.md)) selects the provider/model. Its empty-string sentinel means **automatic**: a deterministic local Ollama model (`isDefault` first, then name). When no local Ollama model is available, NER is skipped and the deterministic tiers continue. Admins choose it in Settings → DLP (admin-only) through `GET` / `PUT /api/system/settings/dlp-model`.
- **Explicit selection:** `{ providerId, model, allowCloud }` resolves exactly that enabled provider and model; when an explicit target is unresolvable the NER pass is skipped (fail-closed) with a warning and the deterministic tiers still run. No silent fallback to another provider or model.
- **Cloud vs local classification:** one server-side predicate classifies a target as **cloud** when the provider is not `ollama`, when the model name ends with `:cloud`, or when the provider `baseUrl` is non-local; only an `ollama` provider with a non-`:cloud` model on a local destination is **local**. The same predicate drives the resolver, the egress gate and the privacy ledger.
- **Cloud opt-in:** a cloud target is usable only after an explicit admin `allowCloud: true` opt-in stored with the setting (`PUT` refuses a cloud target without it with `400 cloud_opt_in_required`); changing to a local model resets `allowCloud` to `false`.
- **Air-gap runtime gate:** when `NETWORK_EGRESS_BLOCKED` is active, every cloud NER call is skipped before any client is constructed — no provider call and no privacy-ledger row — while local Ollama NER keeps running. The runtime block always wins over a stored opt-in.
- **Strict output and fallback:** the model output contract is unchanged — strict JSON (`{ entities: [{ text, entityClass }] }` with the `DLP_ENTITY_CLASSES` enum) plus the exact verbatim-substring post-check (non-verbatim or placeholder-echo entities are dropped, never fuzzy-matched). Ollama targets keep constrained decoding (`format`); non-Ollama targets dispatch through the existing provider adapter and must pass the same strict parse. Malformed JSON, schema-invalid output or a timeout yields no entities for that chunk and falls back to the deterministic tiers; no retry or model substitution.
- **Eval unchanged:** the DLP-05 eval remains deterministic — `nerMode: "stub"`, the committed fixture corpus and the eval contract are unchanged.

### Eval gate (DLP-05)

The detection-quality eval must pass before enablement:

- **POST /api/system/dlp/eval/run** (admin) — runs the repeatable runner over the committed Italian-PII fixture corpus (`packages/server/src/__tests__/fixtures/dlp-eval/`). Persists the result to the internal SystemConfig key `DLP_EVAL_LAST_RUN` (not admin-editable).
- **GET /api/system/dlp/eval/result** (admin) — reads the last run. Never-run returns `{ passed: false, noRun: true }` — never a silent pass.
- **Gate metric:** 0 checksum-suppressed false positives on the GOV_ID/FINANCIAL classes. PERSON/ADDRESS recall is **documented-only** (nerMode marks `stub` vs `live`).

### Legacy corpus backfill (DLP-06)

**POST /api/system/dlp/backfill** (admin, Dialog-confirmed in the UI):

- **Eval-gated**: refuses with `409 { error, gate: "eval-not-passed" }` when the last eval result is absent or failed.
- **Idempotent + resumable**: `dlpScannedAt` marker — re-runs enqueue only documents lacking the marker.
- **Rate-limited**: queue concurrency 1 (below the live-scan queue).
- Convergence is pinned by the integration twin (`dlpBackfill.integration.test.ts`, real Postgres): masked chunks persisted, tsvectors recomputed, reembed payload byte-equal to stored masked text, zero-remaining-PII audit query.

## Chat re-composition (DLP-03)

Masked placeholders reach the LLM; at **stream end, exactly once**, the server re-composes placeholders in the terminal message for users holding `dlp:unmask` on the citing document's workspace. The additive `content` field on the `done` SSE payload carries the re-composed text; widget visitors **never** receive re-composed text (server-enforced; the UI only hides the control).

## Chat secret vault (local chats — DLP-02)

Masked PII/credentials detected in a **local** chat turn can be revealed on demand by the chat owner. The vault is scoped strictly to JWT chat turns whose resolved destination is local and non-`:cloud` (`classifyDlpModelCloud` fed by `resolveTurnProviderConfig`), with a real user creator/owner. Widget and connector turns, cloud/online or unresolvable destinations, DLP disabled runs and `DLP_BYPASS_ROLES` bypasses never write vault rows and keep the existing irreversible `[REDACTED]` (or unscanned) behavior.

- **Placeholder format:** `[SECRET_N]` (N starts at 1, up to 99999), numbered per message in deterministic first-appearance order. Numbering skips candidates whose literal token already occurs in the user text, skips candidates matching any active DLP pattern, dedupes identical values into one placeholder with an `occurrences` count, and fails closed to `[REDACTED]` after a bounded allocation budget. `[SECRET_N]` is structurally distinct from the document entity placeholder `[CLASS_N]`; document entities remain on `DlpEntity` and the recompose path below.
- **Vault lifecycle:** the additive `chat_secrets` table (`ChatSecret`) stores `organizationId`, `workspaceId`, `chatId`, `messageId` (FK to `chat_messages` with `onDelete: Cascade`), `placeholder`, `patternType`, `occurrences` and `originalEncrypted`. Originals are written only through `encryptionService.encrypt()` (AES-256-GCM); the column is registered in `scripts/encrypted-columns.ts` for key verification/rotation, and `tenantDataPurger` deletes `chat_secrets` by `organizationId` in Stage 1 before `chat_messages`. No new retention key is introduced (existing `dlp_unmask_events` retention is unchanged). Rewrites are idempotent per message (delete-then-insert inside one transaction) and happen only after the message id exists.
- **Canonical masking:** both the non-streaming and streaming arms persist the masked user message (the processed text, never the raw input) and the masked assistant message, and index FTS on that masked content. Transcript, chat search, chat export, derived memories, model history and post-processing inputs therefore carry only the placeholder. The edit-message route re-runs the same active-pattern masking core, replaces or clears vault rows transactionally with the content update, and reindexes FTS.
- **Streaming holdback:** `createStreamingSecretScanner` holds every active pattern's potential match — including multi-line private keys and unbounded custom patterns — and emits only masked prefixes; the vault rows are written when the masked message is finalized, including on client disconnect/abort or rejection. Thinking is masked with `[REDACTED]` and is never vaulted or revealable. SSE `token`/`thinking` and the `done` payload never carry plaintext secrets; `done` carries only the additive masked `userMessage { id, content }`.
- **Reveal route:** `POST /api/workspaces/:workspaceId/chats/:chatId/messages/:messageId/reveal` accepts a strict body `{ placeholders: string[] }` and returns only the requested `{ values: [{ placeholder, value }] }` with `Cache-Control: no-store`. The fail-closed gate ladder is: strict body validation → `dlp:unmask` via the single role resolver → workspace-scoped chat lookup + shared `canAccessChat` → explicit owner/author (`chat.createdBy === userId`; NULL legacy rows fail closed, no admin bypass) → `DLP_ENABLED` → reveal-time local non-`:cloud` destination → exact message in the chat/organization → all-or-nothing vault resolution for every requested placeholder. Every permission/ownership/DLP/destination denial collapses to one generic `403 secret_reveal_forbidden`; every not-found outcome collapses to one byte-identical `404 chat_secret_not_found`. A missing or undecryptable vault row returns no partial values.
- **Revealability metadata:** `GET /api/workspaces/:workspaceId/chats/:chatId/messages` attaches response-only `metadata.revealableSecrets` (`{ placeholder, patternType }`) only when the same owner + `dlp:unmask` + `DLP_ENABLED` + local destination gate passes; it is computed per read for the returned page ids and is never persisted. The UI only hides the chip — the server remains authoritative on every reveal.
- **Audit surface:** each successful reveal writes one `dlp_unmask_events` row through the single primitive-only writer `recordUnmaskEvent`, with `surface: "chat_reveal"`, `placeholders`, `entityClasses` (pattern types), `distinctCount`, `occurrences`, `chatId` and empty `documentIds`. No value, ciphertext, request body or server prose enters audit rows, logs, URLs or error payloads. The audit write is fail-open and never turns a successful reveal into an error.
- **Recompose narrowing (D-08):** the stream-end document re-composition below is additionally restricted to the chat owner/author and a local non-`:cloud` destination; cloud/online chats and non-owners keep the masked text. Widget requests remain hard-never.
- **Explicit non-goal (DLP-03):** a revealed or vaulted chat secret is **never** expanded into later turns or re-inserted into a model prompt. Widget, connector, export, search and memory surfaces never expose revealable values or offer reveal.

## Preview unmask (DLP-04)

`GET /api/documents/:documentId/text` serves **masked text by default**. `?unmask=true` re-composes only through the gate ladder: valid unmask param → workspace toggle on → `resolveWorkspaceRole` + `dlp:unmask` permission. Every miss arm returns masked text (200) — the endpoint is never an entitlement oracle. The UI toggle renders only for permitted users on documents with entities (DOM-absence), is per-view, and is never persisted.

## Audit matrix (SC-4)

Every read path is pinned by a behavioral test in `dlpReadPathMatrix.test.ts` (18 rows): text view, OCR preview, synthesis, citations, widget RAG, MCP tools, FTS, exports, KB copy-from-doc, admin re-embed. Widget/citations/MCP carry hard-never negative pins (masked, never re-composed).