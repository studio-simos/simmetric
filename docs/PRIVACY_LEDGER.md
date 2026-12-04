<!-- generated-by: gsd-doc-writer -->
# Privacy Ledger

> Phase 221 (PRIVLOG-01..04) + Phase 222 (PRIVIND-01..03) — milestone v0.29.
> The system-wide record of **what left the machine** (online) vs **what stayed local** on every LLM call, verifiable per request, per message, and per pipeline run.

## What it is

Every call to an LLM provider produces ONE row in the `privacy_ledger` table with an explicit verdict:

- **online** — data was transmitted to an endpoint outside the process (a remote cloud API, or an ollama `:cloud` model — the daemon relays the payload). Online rows persist the transmitted payload in **canonical DLP-masked form** (`[REDACTED]` placeholders, head-capped at 64KB — `PRIVACY_PAYLOAD_CAP` in `packages/server/src/services/privacyLedgerService.ts`; the real byte count is retained with an explicit truncation marker). <!-- VERIFY: every online row stores the pre-truncation byte count in privacy_ledger.bytes — code honours this only on the ollama method-wrapper path (packages/server/src/services/ollamaClient.ts, computed pre-truncation); non-ollama online rows (packages/server/src/agent/llmStreaming/index.ts and packages/server/src/services/providerService.ts) call recordProviderCall/recordPrivacyLedgerEntry without a bytes argument, so bytes = null (suspect code defect, docs fact-check 2026-11-20) --> **The ledger is never a second channel of sensitive data** — masking runs regardless of the `DLP_ENABLED` switch.
- **local** — metadata only (pipeline, provider, model, byte counts) — nothing transcribed (e.g. local ollama inference, local embeddings).

Rows are **append-only**: the retention prune job is the only eraser. Writes are **fire-and-forget** — a ledger failure can never block or slow the chat stream.

## The choke-point (coverage by construction)

The logging rides the provider-client layer, not individual callers:

- `packages/server/src/services/ollamaClient.ts` — a **method-wrapper** logs ollama calls at the client boundary.
- `packages/server/src/agent/llmStreaming/` — `index.ts` dispatches non-ollama arms (openai/anthropic/gemini/openrouter) through `recordProviderCall` (`void recordProviderCall(...)` — never awaited on the stream path); `maskPayload`/`truncateHead`/`getAndClearPrivacyRunSummary` come from `services/privacyLedgerService.ts`.
- The collector-embedded remote-embedding arm receives a `privacy` field on its status callback instead (Phase 221 postproc tags). OCR vision and DLP NER are **server-side** `getOllamaClient()` consumers and are recorded by the ollama method-wrapper, not by the collector callback.

Adding a new consumer: route it through the same seams — no ledger calls per-consumer.

**Run summary + the per-message badge.** The per-request aggregate is consumed EXACTLY once at stream end (`getAndClearPrivacyRunSummary(chatId)` in `routes/chat.ts`) and merged: (a) into the `done` SSE event as the `privacy` field (the frontend renders the **Online/Air-gapped badge** on the message — missing field = silent, never invented) and (b) into the user-message row metadata (`mergePrivacyIntoLatestUserMessage`) so reloads stay symmetric. Phase 222: messages predating the ledger show nothing (no fabricated verdicts).

## Surfaces

| Surface | Route / place | Access |
|---|---|---|
| Admin ledger (filterable: direction, pipeline — labelled "origin" in the UI, chat, user, date window + pagination) | `GET /api/privacy-ledger` (+ `/summary`) — `routes/privacyLedger.ts`, UI `packages/frontend/src/components/settings/privacy-ledger-panel.tsx` (Impostazioni → Avanzate → Log privacy) | `privacy:ledger:read` (the **46th** permission, append-only discipline) |
| Chat request panel (per-message click-through) | `GET /api/workspaces/:workspaceId/chats/:chatId/privacy-ledger` — UI: the per-message badge `packages/frontend/src/components/chat/chat-privacy-badge.tsx` opens the chat console privacy tab `packages/frontend/src/components/chat/console-privacy-section.tsx` | Same workspace-membership arm as the chat reads (byte-identical 404) — NOT the admin gate |
| Document surface (chip + inline detail) | `GET /api/documents/:documentId/privacy-ledger` — UI `packages/frontend/src/components/knowledge/document-privacy-chip.tsx` | `/api/documents/:id` visibleSet tri-check (admin does not bypass) |
| OCR job surface | `GET /api/ocr-jobs/:jobId/privacy-ledger` | Same `archive:read` gate as the job reads |
| Synthesis run surface | `GET /api/synthesis-runs/:runId/privacy-ledger` (+ `pipeline:"synthesis"` row tag) | `/api/synthesis/status` parity posture |
| Widget | boolean-only badge + card copy | **Hard-never** the payload (P5 extended) |

The per-request surfaces share one helper: `packages/server/src/routes/chatPrivacyLedger.ts` — the OCR-job and synthesis-run arms derive their windows ROW-side (never client-supplied), while the chat arm accepts validated `from`/`to`/`limit` query params, always narrowed inside the server-checked `chatId`.

## Configuration & retention

- `PRIVACY_LEDGER_RETENTION_DAYS` (env, default **30**, `0` = never prune) — the hourly pg-boss prune deletes rows older than the window (`privacyLedgerPruneJob.ts`).
- Rows store: verdict kind, origin (`server`/`collector`), pipeline, providerId, model, userId, chatId, documentId, bytes, statusCode, masked payload.
- There is no separate token/usage ledger retention env. Other retention knobs exist (`DLP_UNMASK_RETENTION_DAYS`, `chat_message_retention_days`, `upload_draft_retention_days`); `PRIVACY_LEDGER_RETENTION_DAYS` applies to ledger rows only, declared in [.env.example](../.env.example) (OCR section) and documented in [CONFIGURATION.md](CONFIGURATION.md).

## Verification story

- Suites: `privacyLedgerCoverage.test.ts` (per-surface + decision-sites + run-summary), `privacyLedgerMasking.test.ts` (masking/cap/fire-and-forget/prune), `privacyLedgerRoutes.test.ts` (guards), scoped+merge + synthesis-tag pins — plus the settings-UI battery for the panel.
- Live UAT (v0.29): cold-boot probe + per-message badge via Playwright + owner walkthrough recorded in the phase UAT artifacts.

## Related

- [ARCHITECTURE.md](ARCHITECTURE.md) — the privacy flow section + the done aggregate.
- [CONFIGURATION.md](CONFIGURATION.md) — `PRIVACY_LEDGER_RETENTION_DAYS`.
- [API.md](API.md) — the scoped endpoints + the `privacy` field of the `done` event.
- [DLP_DOCUMENT_PIPELINE.md](DLP_DOCUMENT_PIPELINE.md) — the masking machinery the ledger reuses.