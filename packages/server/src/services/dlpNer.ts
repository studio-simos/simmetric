// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * LLM contextual NER for the document DLP scan (Phase 192 plan 02 — D-02;
 * Phase 280 D-05/D-07/D-08 — dedicated DLP model target).
 *
 * Runs against the dedicated DLP model resolved by `dlpModelService`
 * (`ResolvedDlpModel`) — never the chat provider chain. Ollama targets keep
 * structured output via the `format` JSON-schema (constrained decoding — the
 * model CANNOT emit non-conforming JSON); non-Ollama targets dispatch through
 * `callNonStreamingLLM` and rely on strict JSON parsing. Both arms share the
 * same verbatim-substring post-check (T-192-04 paraphrase guard: the model
 * cannot inject entity text absent from the chunk — entries whose `text` is
 * not an exact substring are DROPPED, never masked by fuzzy match).
 *
 * Air-gap gate (D-05): a cloud target is skipped with a warning BEFORE any
 * client is constructed or provider is called while `isImageEgressBlocked()`
 * is true — no provider call and no privacy-ledger row. Local targets still
 * run while egress is blocked.
 *
 * Graceful arms (fail-open to the deterministic tiers — a NER failure never
 * blocks the scan): null target → [] (skip), egress-blocked cloud → [],
 * timeout / thrown dispatch → [] per chunk, parse failure → [] per chunk.
 * Never retries or substitutes another model.
 */
import { getOllamaClient } from "./ollamaClient";
import { callNonStreamingLLM } from "./providerService";
import { getLlmTimeout } from "./runtimeSettingsService";
import { logger } from "../utils/logger";
import { isImageEgressBlocked } from "./images/egressGuard";
import type { ResolvedDlpModel } from "./dlpModelService";
import {
  nerResponseSchema,
  type NerResponse,
  type DlpEntityClass,
} from "@simmetric-chat/shared";

/**
 * NER output JSON-schema — the ollama `format` payload (constrained
 * decoding). enum mirrors shared DLP_ENTITY_CLASSES (kept literal because
 * ollama needs a raw JSON schema object, not a Zod schema).
 */
const NER_FORMAT = {
  type: "object",
  properties: {
    entities: {
      type: "array",
      items: {
        type: "object",
        properties: {
          text: { type: "string" },
          entityClass: {
            type: "string",
            enum: ["PERSON", "ADDRESS", "FINANCIAL", "GOV_ID", "CONTACT"],
          },
        },
        required: ["text", "entityClass"],
      },
    },
  },
  required: ["entities"],
} as const;

/**
 * System prompt. Italian (the domain language — D-13 spirit) + Pitfall 3(b):
 * bracketed placeholder tokens are OPAQUE — the model must never alter or
 * re-emit them as entity text (they contain no PII by construction).
 */
const NER_SYSTEM_PROMPT =
  "Estrai entità PII dal testo italiano. Rispondi SOLO con JSON conforme allo schema. " +
  "I token tra parentesi quadre sono opachi, non alterarli e non estrarli.";

/** Per-chunk NER options — num_ctx stays modest (research: single-chunk input). */
const NER_NUM_CTX = 2048;

/**
 * Run the LLM NER pass on ONE chunk (per-chunk input is naturally bounded —
 * collector chunks are ~1000 chars).
 *
 * `target` is the dedicated DLP model resolved once per document by
 * `resolveDlpModelConfig` (or null → NER skipped entirely). `ledgerCtx`
 * carries the scanned document id so every executed provider call produces
 * one privacy-ledger row attributed to the document (D-06).
 *
 * Returns `{ text, entityClass }[]` entries that PASSED the verbatim-substring
 * post-check, deduped by (text, entityClass) within the chunk. On null target /
 * egress-blocked cloud / timeout / thrown dispatch / parse failure → [] and
 * log (the degraded arm is safe: the deterministic tiers still mask). Never
 * retries or substitutes another model.
 */
export async function runNerOnChunk(
  chunkText: string,
  target: ResolvedDlpModel | null,
  ledgerCtx?: { documentId?: string },
): Promise<Array<{ text: string; entityClass: DlpEntityClass }>> {
  if (!target) return [];
  if (chunkText.length === 0) return [];

  // D-05 runtime air-gap gate: cloud target skipped BEFORE constructing any
  // client or calling any provider — no provider call and no ledger row.
  if (target.cloud && isImageEgressBlocked()) {
    logger.warn(
      "[dlp-ner] cloud NER skipped — network egress is blocked",
      { providerId: target.providerId, model: target.model },
    );
    return [];
  }

  const messages = [
    { role: "system" as const, content: NER_SYSTEM_PROMPT },
    { role: "user" as const, content: chunkText },
  ];
  const timeoutMs = await getLlmTimeout();

  let raw: string;
  try {
    if (target.providerConfig.type === "ollama") {
      // Non-streaming chat with constrained-decoding format (research §LLM NER
      // Design). temperature 0 = deterministic extraction. NOTE: we never call
      // client.abort() — the timeout rides the client's wrapped fetch
      // (AbortSignal.timeout inside ollamaClient.fetchWithTimeout).
      const client = getOllamaClient(
        target.providerConfig.baseUrl,
        {
          timeoutMs,
          ...(target.providerConfig.apiKey
            ? { apiKey: target.providerConfig.apiKey }
            : {}),
        },
        {
          pipeline: "ner",
          providerId: target.providerId,
          documentId: ledgerCtx?.documentId,
        },
      );
      const response = await client.chat({
        model: target.providerConfig.model,
        messages,
        format: NER_FORMAT,
        options: { temperature: 0, num_ctx: NER_NUM_CTX },
        stream: false,
      });
      raw = response.message?.content ?? "";
    } else {
      const result = await callNonStreamingLLM(
        target.providerConfig,
        messages,
        timeoutMs,
        {
          pipeline: "ner",
          providerId: target.providerId,
          documentId: ledgerCtx?.documentId,
          isCloudModel: target.cloud,
        },
      );
      raw = result.content;
    }
  } catch (err: unknown) {
    // Timeout / network / unsupported dispatch — the graceful arm: skip NER
    // for this chunk, the deterministic tiers still mask. Never re-throw and
    // never retry or substitute another model (fail-open).
    logger.warn("[dlp-ner] NER call failed — chunk skipped (deterministic tiers unaffected)", {
      model: target.model,
      error: err instanceof Error ? err.message : String(err),
    });
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    logger.warn("[dlp-ner] non-JSON response — NER skipped for chunk", {
      model: target.model,
    });
    return [];
  }

  const safe = nerResponseSchema.safeParse(parsed);
  if (!safe.success) {
    logger.warn("[dlp-ner] schema-violating response — NER skipped for chunk", {
      model: target.model,
    });
    return [];
  }

  return postCheckNerEntries(chunkText, safe.data);
}

/**
 * T-192-04 paraphrase guard (verbatim-substring post-check): keep only
 * entries whose text occurs VERBATIM in the chunk, dedupe identical
 * (text, entityClass) pairs. Never mask by fuzzy match.
 */
function postCheckNerEntries(
  chunkText: string,
  parsed: NerResponse,
): Array<{ text: string; entityClass: DlpEntityClass }> {
  const seen = new Set<string>();
  const out: Array<{ text: string; entityClass: DlpEntityClass }> = [];
  for (const entry of parsed.entities) {
    // Review WR-01/WR-02: the all-occurrence expansion in scanDocument would
    // turn a whitespace-only, single-character or 2-char stopword model false
    // positive into chunk-wide masking. Require at least three non-whitespace
    // characters and at least one letter/digit before accepting an entry.
    const trimmed = entry.text.trim();
    if (trimmed.length < 3) continue;
    if (!/[\p{L}\p{N}]/u.test(trimmed)) continue;
    if (!chunkText.includes(entry.text)) continue; // paraphrase guard — DROP
    // Placeholder tokens contain no PII; a model echoing them as entities
    // would mask nothing (they are dropped by the scan prefilter anyway).
    if (entry.text.startsWith("[") && entry.text.endsWith("]")) continue;
    const key = `${entry.entityClass}\u0000${entry.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: entry.text, entityClass: entry.entityClass });
  }
  return out;
}