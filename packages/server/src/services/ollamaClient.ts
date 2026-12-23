// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * getOllamaClient() — Map-keyed lazy singleton factory for the official
 * `ollama` (ollama-js) client (Phase 92-01, D-02).
 *
 * Prohibitions (phase-locked):
 *  - NEVER call `client.abort()` on the shared singleton — it aborts ALL
 *    in-flight streams process-wide (Pitfall 2). Per-request abort is
 *    `AbortableAsyncIterator.abort()` at the call site (migration plans 92-02+).
 *  - Headers/auth are constructor-bound in ollama-js (Pitfall 4), so auth is
 *    part of the cache key — never mutate a cached client's config.
 *
 * Cache key: `${host}|${timeoutMs ?? 0}|${apiKey ? "auth" : ""}|${pipeline} |
 * ${chatId}`. The keyspace stays small (per-site timeouts + optional Bearer
 * auth + Phase 221 pipeline/chatId tags); per-call records live in the
 * LEDGER, never in this cache.
 *
 * Phase 221 (PRIVLOG-01, D-03): the returned client's ollama-side calls are
 * privacy-ledger instrumented — EVERY direct consumer (dlpNer, topic,
 * planRunner, providerService listing/config probes, auto-detector, OCR
 * vision — inventory in 221-RESEARCH.md) records ONE row per provider call
 * with the online|local split (`:cloud` models ⇒ online even when the daemon
 * is local — RESEARCH: the local daemon relays the payload to ollama.com).
 * The payload passes the unconditional DLP masking + the 64KB head cap
 * BEFORE write; local rows keep METADATA ONLY; images are never recorded
 * (bytes only). `show` stays un-instrumented by design (pure model probe,
 * no prompt data — Claude's Discretion 221-DISCUSSION-LOG).
 *
 * Pitfall 6: this module is DUPLICATED in
 * packages/collector/src/services/ollamaClient.ts (strict modularity —
 * packages/shared is types/schemas only, and server/collector never
 * cross-import). Update BOTH (the collector copy stays un-instrumented —
 * it cannot write the DB; its calls mark the JOB RESULT instead per D-05).
 */
import { Ollama } from "ollama";
import type { ChatRequest, EmbedRequest, GenerateRequest } from "ollama";
import { logger } from "../utils/logger";
import { recordPrivacyLedgerEntry } from "./privacyLedgerService";
import { isLocalDestination } from "@simmetric-chat/shared";

/** Phase 221 (D-04): optional caller-declared ledger context (pipeline tag +
 * provenance ids). Absent → pipeline "other", no ids. */
export interface OllamaLedgerCtx {
  pipeline?: string;
  chatId?: string;
  userId?: string;
  providerId?: string;
  documentId?: string;
}

const clients = new Map<string, Ollama>();

/**
 * ollama-js has NO timeout option (Pitfall 1) — a timeout must be injected as
 * a wrapped fetch at construction. timeoutMs <= 0 preserves the existing
 * LLM_TIMEOUT=0 "no timeout" semantics by passing the global fetch through
 * untouched. AbortSignal.any needs Node >= 20 (project runs Node 24).
 */
function fetchWithTimeout(timeoutMs: number): typeof fetch {
  if (timeoutMs <= 0) return fetch;
  return (input, init) =>
    fetch(input, {
      ...init,
      signal: AbortSignal.any(
        [init?.signal, AbortSignal.timeout(timeoutMs)].filter(
          Boolean,
        ) as AbortSignal[],
      ),
    });
}

/**
 * Extract the TEXT payload of one ollama call for the ledger (masked +
 * capped by the service). `generate` → prompt(+system); `chat` → the message
 * text contents; images NEVER (byte-count only). Returns "" for a call with
 * no text (local metadata-only rows ignore it anyway — D-07).
 */
function ledgerTextPayload(firstArg: unknown): { text: string; imageBytes: number } {
  const arg = firstArg as {
    prompt?: string;
    system?: string;
    messages?: Array<{ content?: unknown }>;
    images?: string[];
  } | undefined;
  let text = "";
  let imageBytes = 0;
  if (Array.isArray(arg?.images)) {
    for (const image of arg.images) {
      if (typeof image === "string") imageBytes += Math.floor((image.length * 3) / 4);
    }
  }
  if (typeof arg?.prompt === "string") text += arg.prompt;
  if (typeof arg?.system === "string") text += `\n${arg.system}`;
  if (Array.isArray(arg?.messages)) {
    for (const message of arg.messages) {
      const content = message?.content;
      if (typeof content === "string") {
        text += `\n${content}`;
      } else if (Array.isArray(content)) {
        for (const part of content) {
          const partRecord = part as { type?: string; text?: string; image?: string };
          if (partRecord?.type === "text" && typeof partRecord.text === "string") {
            text += `\n${partRecord.text}`;
          } else if (partRecord?.type === "image_url" && typeof partRecord.image === "string") {
            // base64 image data — NEVER stored (T-221-01): byte footprint only.
            imageBytes += Math.floor((partRecord.image.length * 3) / 4);
          } else if (typeof (part as { image?: unknown })?.image === "string") {
            imageBytes += Math.floor(
              ((part as { image: string }).image.length * 3) / 4,
            );
          }
        }
      }
    }
  }
  return { text, imageBytes };
}

/** One ledger row for one ollama call (client-method wrapper body). */
function recordOllamaCall(
  host: string,
  ledgerCtx: OllamaLedgerCtx | undefined,
  model: string | undefined,
  kindOfCall: "chat" | "generate" | "embed",
  streaming: boolean,
  firstArg: unknown,
): void {
  const isCloud = typeof model === "string" && model.endsWith(":cloud");
  const online = isCloud || !isLocalDestination(host);
  const { text, imageBytes } = ledgerTextPayload(firstArg);
  const bytes = Buffer.byteLength(text, "utf8") + imageBytes;
  void recordPrivacyLedgerEntry({
    kind: online ? "online" : "local",
    origin: "server",
    pipeline: ledgerCtx?.pipeline,
    providerId: ledgerCtx?.providerId,
    userId: ledgerCtx?.userId,
    chatId: ledgerCtx?.chatId,
    documentId: ledgerCtx?.documentId,
    model,
    statusCode: undefined, // streaming calls complete outside the wrapper
    bytes: bytes > 0 ? bytes : undefined,
    // ONLINE rows: masked+head-capped text (images excluded). LOCAL rows:
    // payload=null (metadata-only, D-07).
    payload: online && text ? text : null,
  });
  void kindOfCall;
}

/**
 * Phase 221 (D-03): wrap the ollama-client methods that make an actual
 * provider request (chat — incl. the streaming arm, generate, embed).
 *
 * For streaming calls the row is written AT CALL TIME (the stream is consumed
 * outside the wrapper — consumption-side outcomes stay out of the ledger v1);
 * for non-streaming calls the row is written after the call resolves, carrying
 * the statusCode arm when available. The record NEVER throws (fire-and-
 * forget contract D-01) and the method's own rejection propagates untouched.
 */
function wrapWithPrivacyLedger(client: Ollama, host: string, ledgerCtx?: OllamaLedgerCtx): Ollama {
  const instrumented = client as unknown as Record<string, unknown> & { __privacyWrapped?: boolean };
  if (instrumented.__privacyWrapped) return client;

  const originalChat = client.chat.bind(client) as (request: ChatRequest) => ReturnType<typeof client.chat>;
  const originalGenerate = client.generate.bind(client) as (request: GenerateRequest) => ReturnType<typeof client.generate>;
  const originalEmbed = client.embed.bind(client) as (request: EmbedRequest) => ReturnType<typeof client.embed>;

  instrumented.chat = (firstArg: ChatRequest) => {
    recordOllamaCall(host, ledgerCtx, firstArg?.model, "chat", firstArg?.stream === true, firstArg);
    return originalChat(firstArg);
  };

  // CALL-TIME records for generate/embed too (the row captures WHAT WOULD
  // LEAVE the machine at the moment it leaves — statusCode stays out of the
  // ledger v1; the original rejection propagates untouched).
  instrumented.generate = (firstArg: GenerateRequest) => {
    recordOllamaCall(host, ledgerCtx, firstArg?.model, "generate", false, firstArg);
    return originalGenerate(firstArg);
  };

  instrumented.embed = (firstArg: EmbedRequest) => {
    recordOllamaCall(host, ledgerCtx, firstArg?.model, "embed", false, firstArg);
    return originalEmbed(firstArg);
  };

  instrumented.__privacyWrapped = true;
  return instrumented as unknown as Ollama;
}

function createOllama(
  host: string,
  opts: { timeoutMs?: number; apiKey?: string },
): Ollama {
  return new Ollama({
    host, // formatHost() strips trailing slash, defaults :11434
    fetch: fetchWithTimeout(opts.timeoutMs ?? 0),
    headers: opts.apiKey
      ? { Authorization: `Bearer ${opts.apiKey}` }
      : undefined,
  });
}

export function getOllamaClient(
  host: string,
  opts: { timeoutMs?: number; apiKey?: string } = {},
  // Phase 221 (D-04): the optional pipeline/provenance tag. Coverage is NOT
  // conditional on it (every call records); it only enriches the row.
  ledgerCtx?: OllamaLedgerCtx,
): Ollama {
  // Phase 280 (DLP-01, D-06): NER scans are per-document and carry a
  // documentId. A shared pipeline:"ner" cache entry would attribute later
  // documents to the first one, while a document-scoped cache would grow
  // without eviction — so a documentId context gets a fresh ephemeral client
  // and never touches the shared clients Map.
  if (typeof ledgerCtx?.documentId === "string" && ledgerCtx.documentId.length > 0) {
    return wrapWithPrivacyLedger(createOllama(host, opts), host, ledgerCtx);
  }
  const ctxKey = `${ledgerCtx?.pipeline ?? ""}|${ledgerCtx?.chatId ?? ""}`;
  const key = `${host}|${opts.timeoutMs ?? 0}|${opts.apiKey ? "auth" : ""}|${ctxKey}`;
  let client = clients.get(key);
  if (!client) {
    client = createOllama(host, opts);
    // D-03: instrument the ollama-side calls (chat/generate/embed) on every
    // created client — the local|online split rides host + `:cloud`.
    client = wrapWithPrivacyLedger(client, host, ledgerCtx);
    clients.set(key, client);
    logger.info(
      `[ollama-client] Created client for ${host} ` +
        `(timeoutMs=${opts.timeoutMs ?? 0}, auth=${opts.apiKey ? "yes" : "no"})`,
    );
  }
  return client;
}