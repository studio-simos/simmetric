// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Server-side document PII scan-and-mask core (Phase 192 plan 02 —
 * D-01/D-02/D-03).
 *
 * scanDocument(documentId): normalize → 3-tier scan (regex via
 * getActiveCompiledPatterns + checksum via dlpChecksum + LLM NER via
 * dlpNer/ollama) → document-wide placeholder map → mask chunkText →
 * persist masked chunks + FTS rewrite (dlpDocumentMasking) → reembed masked
 * text (collector /api/ingest/reembed) → entity rows with encrypted
 * originals (dlpEntityService) → dlpScannedAt/dlpScanState markers.
 *
 * Scan state rides dlpScannedAt + dlpScanState (never Document.status —
 * research scan-states recommendation). Per-doc failure marks
 * dlpScanState="failed" and RETHROWS — the pg-boss job layer (plan 04)
 * catches and resolves WITHOUT a retry storm.
 */
import prisma, { withSoftDelete } from "../utils/prisma";
import { logger } from "../utils/logger";
import { scanWithPatterns, type ScanPattern, type DLPResult } from "./dlpFilter";
import { getActiveCompiledPatterns } from "./dlpPatternService";
import { isValidCodiceFiscale, isValidPartitaIva, isValidIban } from "./dlpChecksum";
import { runNerOnChunk } from "./dlpNer";
import { resolveDlpModelConfig } from "./dlpModelService";
import { applyMaskedChunks, callMaskedReembed, type MaskedChunk } from "./dlpDocumentMasking";
import { writeEntityMap, type DlpEntityMapEntry } from "./dlpEntityService";
import {
  DLP_ENTITY_CLASSES,
  type DlpEntityClass,
  type DlpScanJobPayload,
} from "@simmetric-chat/shared";
import { dlpScanJobPayloadSchema } from "@simmetric-chat/shared";

// The $queryRaw-site disposition comment for the masked-chunk UPDATE lives in
// dlpDocumentMasking.ts (the write site) — carried verbatim from the
// documents.ts:1379-1385 precedent. scanDocument upstream guarantees the
// org-asserted scoped read feeding it (see step 1 below).

// Placeholder-guard regex (D-03): [CLASS_N] tokens are excluded from the
// pattern prefilter so already-masked text can never re-match (mask∘mask =
// mask, probe-verified in plan 01 fixtures). Bracket tokens are ALSO
// opaque to the LLM NER pass (dlpNer system prompt + postCheck drop arm).
const PLACEHOLDER_GUARD_REGEX = /\[[A-Z]+_\d+\]/g;

/** Entity-class lexical mapping for deterministic-tier hits. */
const GOV_ID_CLASS: DlpEntityClass = "GOV_ID";
const FINANCIAL_CLASS: DlpEntityClass = "FINANCIAL";
const CONTACT_CLASS: DlpEntityClass = "CONTACT";

/** Built-in pattern `type` → entity class (the deterministic tier). */
const BUILTIN_TYPE_TO_CLASS: Record<string, DlpEntityClass> = {
  it_codice_fiscale: GOV_ID_CLASS,
  it_vat_iva: GOV_ID_CLASS,
  iban: FINANCIAL_CLASS,
  email: CONTACT_CLASS,
  eu_phone: CONTACT_CLASS,
  credit_card: FINANCIAL_CLASS,
  ssn: GOV_ID_CLASS,
};

/**
 * Default lexical patterns for the deterministic tier when the org pattern
 * read FAILS entirely (graceful degradation — NEVER degrade to "no scan";
 * mirrors dlpFilter.scanContentAsync's built-in fallback but for the
 * document path we must at least keep the IT identifier rails).
 * Names match the seeded built-in rows so checksum routing applies.
 */
const FALLBACK_SCAN_PATTERNS: ScanPattern[] = [
  {
    type: "it_codice_fiscale",
    regex: /\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/gu,
    replacement: "[GOV_ID]",
  },
  {
    type: "it_vat_iva",
    regex: /\b(?:P\.\s?IVA\.?|Partita\s+IVA)[:\s]*(?:IT)?\s?([0-9]{11})\b/gu,
    replacement: "[GOV_ID]",
  },
  {
    type: "iban",
    regex: /\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?)\b/gu,
    replacement: "[FINANCIAL]",
  },
  {
    type: "email",
    regex: /(?<![\p{L}\p{N}_])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}(?![\p{L}\p{N}_])/gu,
    replacement: "[CONTACT]",
  },
];

/**
 * D-03 normalization pass — the document-wide identity key for entity
 * deduplication: uppercase, collapse whitespace, strip accents. Two
 * occurrences of the same normalized value share ONE placeholder number.
 */
export function normalizeForEntityMatch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // strip accent combining marks
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** One raw match from any tier, positioned in the document-wide text. */
export interface ScanEntityMatch {
  matchedText: string;
  type: string; // pattern type / "checksum:<CF|PIVA|IBAN>" / NER entityClass
  entityClass: DlpEntityClass;
  index: number; // offset in the document-wide (chunk-concatenated) text
  confidence: "high" | "low";
  source: "regex" | "checksum" | "ner";
}

export interface PlaceholderAssignment {
  placeholder: string; // e.g. "[PERSON_1]"
  entityClass: DlpEntityClass;
  normalizedValue: string;
  /** First representative original text (for the encrypted entity row). */
  representative: string;
  occurrences: number;
  firstIndex: number;
}

/**
 * D-03 — document-wide placeholder map. Instance numbers are assigned PER
 * CLASS ordered by first occurrence index AFTER dedupe-by-normalized-value:
 * two occurrences of the same normalized value (case/whitespace/accent
 * normalized) share one placeholder; a CF in chunk 1 and chunk 9 gets the
 * SAME [GOV_ID_N]. Deterministic on re-run (ordering by first occurrence).
 */
export function buildPlaceholderMap(
  matches: ScanEntityMatch[],
): Map<string, PlaceholderAssignment> {
  // Key: normalized value + class → assignment. Dedupe by normalized value
  // (per research: "identical normalized entity text gets the SAME number").
  const byKey = new Map<string, PlaceholderAssignment>();
  for (const m of matches) {
    const normalized = normalizeForEntityMatch(m.matchedText);
    const key = `${m.entityClass}\u0000${normalized}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.occurrences += 1;
      // Keep the earliest firstIndex (deterministic ordering).
      if (m.index < existing.firstIndex) existing.firstIndex = m.index;
      continue;
    }
    byKey.set(key, {
      placeholder: "", // assigned below, after ordering
      entityClass: m.entityClass,
      normalizedValue: normalized,
      representative: m.matchedText,
      occurrences: 1,
      firstIndex: m.index,
    });
  }

  // Number per class by firstIndex (stable across re-runs).
  const counters = new Map<DlpEntityClass, number>();
  const sorted = [...byKey.values()].sort((a, b) => {
    if (a.entityClass !== b.entityClass) {
      return DLP_ENTITY_CLASSES.indexOf(a.entityClass) - DLP_ENTITY_CLASSES.indexOf(b.entityClass);
    }
    return a.firstIndex - b.firstIndex;
  });
  for (const assignment of sorted) {
    const next = (counters.get(assignment.entityClass) ?? 0) + 1;
    counters.set(assignment.entityClass, next);
    assignment.placeholder = `[${assignment.entityClass}_${next}]`;
  }
  return byKey;
}

/**
 * Resolve overlapping match spans into the disjoint spans that actually get
 * masked (review CR-01): sort by start ascending (longer span first on equal
 * start), then keep each span's uncovered remainder — a fully nested span is
 * dropped, and a crossing span is clipped to start at the end of the previous
 * kept span, so no tail can stay raw. Deterministic and idempotent on the
 * same match list.
 */
export function resolveOverlappingMatches<T extends { index: number; matchedText: string }>(
  matches: T[],
): Array<{ start: number; end: number; match: T }> {
  const spans = matches
    .map((m) => ({ start: m.index, end: m.index + m.matchedText.length, match: m }))
    .filter((span) => span.end > span.start);
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const resolved: Array<{ start: number; end: number; match: T }> = [];
  let lastEnd = -1;
  for (const span of spans) {
    if (span.end <= lastEnd) continue; // fully covered by an earlier outer span
    const start = Math.max(span.start, lastEnd);
    resolved.push({ start, end: span.end, match: span.match });
    lastEnd = span.end;
  }
  return resolved;
}

function placeholderKey(match: ScanEntityMatch): string {
  return `${match.entityClass}\u0000${normalizeForEntityMatch(match.matchedText)}`;
}

/**
 * Mask already-resolved, non-overlapping spans (ascending, disjoint) from
 * the end so earlier indices stay valid. Idempotent: the placeholder tokens
 * it writes contain no PII and the prefilter excludes them from re-scans.
 */
function maskResolvedSpans(
  text: string,
  spans: Array<{ start: number; end: number; match: ScanEntityMatch }>,
  placeholderMap: Map<string, PlaceholderAssignment>,
): string {
  if (spans.length === 0) return text;
  const resolved: Array<{ start: number; end: number; placeholder: string }> = [];
  for (const span of spans) {
    const assignment = placeholderMap.get(placeholderKey(span.match));
    if (!assignment) continue;
    resolved.push({ start: span.start, end: span.end, placeholder: assignment.placeholder });
  }
  let out = text;
  for (let i = resolved.length - 1; i >= 0; i--) {
    const span = resolved[i];
    if (!span) continue;
    out = out.slice(0, span.start) + span.placeholder + out.slice(span.end);
  }
  return out;
}

/**
 * Mask `text` by replacing match spans with their document-wide placeholders.
 *
 * Overlaps are resolved by `resolveOverlappingMatches` (outermost span first,
 * crossing spans clipped to their uncovered tail) before masking, so every
 * PII-bearing character is covered exactly once and a nested/crossing mention
 * never leaves its enclosing or trailing text raw.
 */
export function maskWithPlaceholders(
  text: string,
  matches: ScanEntityMatch[],
  placeholderMap: Map<string, PlaceholderAssignment>,
): string {
  return maskResolvedSpans(text, resolveOverlappingMatches(matches), placeholderMap);
}

/**
 * The placeholder prefilter (D-03): text with [PERSON_1]-style tokens gets
 * ZERO new matches in the scan pass — the guard runs BEFORE the pattern
 * passes and the tokens simply do not match any PII pattern (probe-verified
 * in plan 01). This function is the explicit proof seam used by tests.
 */
export function hasPlaceholderTokens(text: string): boolean {
  PLACEHOLDER_GUARD_REGEX.lastIndex = 0;
  return PLACEHOLDER_GUARD_REGEX.test(text);
}

interface ScanChunkRow {
  id: string;
  chunkText: string;
  embeddingId: string;
  metadata: string | null;
}

/**
 * Validate a pg-boss payload against the shared schema (T-192-11): a forged
 * payload fails validation → the handler degrades to a no-op skip, never a
 * cross-org write (the document re-read below is org-scoped regardless).
 */
export function parseScanJobPayload(data: unknown): DlpScanJobPayload | null {
  const safe = dlpScanJobPayloadSchema.safeParse(data);
  return safe.success ? safe.data : null;
}

/**
 * Deterministic tier routing: pattern type → checksum validation.
 * CF/PIVA/IBAN regex hits run through dlpChecksum — checksum-valid are
 * high-confidence; checksum-invalid-but-regex-matching are ALSO masked,
 * tagged lower-confidence (research Pitfall 2 two-tier policy: masking is
 * not skipped on checksum failure, only confidence is lowered).
 */
function checksumTier(
  matchedText: string,
  type: string,
): { entityClass: DlpEntityClass; confidence: "high" | "low"; source: "regex" | "checksum" } {
  if (type === "it_codice_fiscale" || type === "ssn") {
    // ssn's shape is US-only; CF routing is for the IT pattern.
    if (type === "it_codice_fiscale") {
      const valid = isValidCodiceFiscale(matchedText);
      return {
        entityClass: GOV_ID_CLASS,
        confidence: valid ? "high" : "low",
        source: valid ? "checksum" : "regex",
      };
    }
  }
  if (type === "it_vat_iva") {
    const digits = matchedText.replace(/[^0-9]/g, "").slice(-11);
    const valid = digits.length === 11 && isValidPartitaIva(digits);
    return {
      entityClass: GOV_ID_CLASS,
      confidence: valid ? "high" : "low",
      source: valid ? "checksum" : "regex",
    };
  }
  if (type === "iban") {
    const compact = matchedText.replace(/\s+/g, "");
    const valid = isValidIban(compact);
    return {
      entityClass: FINANCIAL_CLASS,
      confidence: valid ? "high" : "low",
      source: valid ? "checksum" : "regex",
    };
  }
  // Non-checksum lexical patterns (email, credit_card, …): regex source.
  const cls = BUILTIN_TYPE_TO_CLASS[type] ?? GOV_ID_CLASS;
  return { entityClass: cls, confidence: "high", source: "regex" };
}

/**
 * NER prefilter lexical triggers (research A5): address markers or
 * capitalized-word density — chunks with these (or with zero deterministic
 * hits) go to the LLM; others are skipped (cost gate, T-192-07).
 */
function hasLexicalNerTrigger(text: string): boolean {
  // Italian address markers
  if (/\b(Via|Corso|Piazza|Viale|Piazza|Largo|Via\/Piazza)\b/u.test(text)) return true;
  // Capitalized-word density: >= 2 capitalized words mid-text suggests names.
  const capitalized = text.match(/(?:^|[\s,.:;!?()[\]"])([A-ZÀÈÉÌÒÙ][a-zà-ù']{2,})/gu);
  return (capitalized?.length ?? 0) >= 2;
}

/**
 * THE orchestrator (D-01/D-02/D-03). Sequence:
 * 1. org-asserted withSoftDelete scoped read (doc + chunks + workspace);
 *    soft-deleted doc → skip + log (race guard, T-192-08).
 * 2. Workspace toggle OFF → skip (no-op).
 * 3. Deterministic tier over chunk texts (prefilter: placeholder guard FIRST
 *    — already-masked chunks never re-match).
 * 4. Checksum routing (two-tier confidence policy, Pitfall 2).
 * 5. NER pass on chunks with lexical triggers or zero deterministic hits
 *    (cost gate — T-192-07).
 * 6. Document-wide placeholder map (D-03) + mask every chunk.
 * 7. applyMaskedChunks (FTS UPDATE) → callMaskedReembed (D-06/D-07).
 * 8. writeEntityMap (encrypted originals, D-04).
 * 9. Markers: dlpScannedAt=now, dlpScanState = entities>0 ? "scanned" :
 *    "clean". Any thrown error → dlpScanState="failed" + rethrow.
 */
export async function scanDocument(documentId: string): Promise<void> {
  try {
    // Org-asserted scoped read (T-192-05/T-192-08): withSoftDelete +
    // deletedAt: null — soft-deleted docs skip (scan-bypass race guard).
    const doc = await prisma.document.findFirst({
      where: withSoftDelete({ id: documentId, deletedAt: null }),
      include: {
        workspace: { select: { id: true, dlpDocumentScanEnabled: true } },
        chunks: {
          orderBy: { id: "asc" },
        },
      },
    });

    if (!doc) {
      logger.info(`[dlp-scan] Document ${documentId} not found (or deleted) — scan skipped`);
      return;
    }

    // Per-consume toggle re-read (the row was just read — same read, no cache).
    if (!doc.workspace?.dlpDocumentScanEnabled) {
      logger.info(`[dlp-scan] Workspace DLP toggle off for document ${documentId} — scan skipped`);
      return;
    }

    // Idempotency marker (D-12): an already-scanned doc is NOT re-scanned by
    // the backfill arm; the live-scan enqueue arms clear the marker.
    if (doc.dlpScannedAt) {
      logger.info(`[dlp-scan] Document ${documentId} already scanned (dlpScannedAt set) — scan skipped`);
      return;
    }

    // Mark scanning start (UX state; the marker column is the truth).
    await prisma.document.update({
      where: { id: doc.id },
      data: { dlpScanState: "scanning" },
    });

    // ── Tier 1: deterministic regex over the chunk texts ──────────────────
    let patterns: ScanPattern[];
    try {
      patterns = await getActiveCompiledPatterns(doc.organizationId);
    } catch (err: unknown) {
      // Graceful degradation (dlpFilter precedent): DB failure → built-in
      // rails — NEVER degrade to "no scan" (fail-open to deterministic tiers).
      logger.warn("[dlp-scan] pattern read failed — falling back to built-in IT patterns", {
        error: err instanceof Error ? err.message : String(err),
      });
      patterns = FALLBACK_SCAN_PATTERNS;
    }

    interface ChunkScanOutcome {
      chunk: ScanChunkRow;
      matches: ScanEntityMatch[];
      nerEligible: boolean;
      deterministicHits: number;
    }
    const chunkResults: ChunkScanOutcome[] = [];

    // NER target resolved ONCE per document through the dedicated DLP model
    // resolver (D-02 — never inherits the chat provider chain; call-time here,
    // never at module load so dlpEvalService's import stays DB-free).
    const dlpModel = await resolveDlpModelConfig();

    // Document-wide offset base per chunk: chunks are read ordered by id
    // (asc = chunkIndex asc per the Bug A id alignment); each chunk's
    // base offset accumulates the previous chunk's length + separator so
    // match offsets are MONOTONIC document-wide (dedupe + ordering only —
    // the per-chunk masking consumes chunk-local indices).
    let offsetBase = 0;
    for (const chunk of doc.chunks) {
      const matches: ScanEntityMatch[] = [];

      // Prefilter: skip chunks that are ALREADY masked (idempotent re-runs).
      if (hasPlaceholderTokens(chunk.chunkText)) {
        chunkResults.push({ chunk, matches, nerEligible: false, deterministicHits: 0 });
        offsetBase += chunk.chunkText.length + 1;
        continue;
      }

      // Tier 1 — lexical regex (org-scoped compiled patterns).
      let scan: DLPResult;
      try {
        scan = scanWithPatterns(chunk.chunkText, patterns);
      } catch (scanErr: unknown) {
        // Zero-length guards inside scanWithPatterns protect admin patterns;
        // any residual throw is contained per-chunk (one bad chunk never
        // fails the document).
        logger.warn(`[dlp-scan] regex tier failed for chunk ${chunk.id} — chunk skipped`, {
          error: scanErr instanceof Error ? scanErr.message : String(scanErr),
        });
        chunkResults.push({ chunk, matches, nerEligible: false, deterministicHits: 0 });
        offsetBase += chunk.chunkText.length + 1;
        continue;
      }

      // Checksum routing on the lexical hits (Tier 2).
      let deterministicHits = 0;
      for (const m of scan.matches) {
        const route = checksumTier(m.matchedText, m.type);
        matches.push({
          matchedText: m.matchedText,
          type: route.source === "checksum" ? `checksum:${m.type}` : m.type,
          entityClass: route.entityClass,
          index: offsetBase + m.index,
          confidence: route.confidence,
          source: route.source,
        });
        if (route.source === "checksum") deterministicHits += 1;
      }

      // Tier 3 — LLM NER (cost gate: only NER-eligible chunks). Chunks with
      // zero checksum-valid hits OR lexical triggers go to the LLM.
      const nerEligible =
        !!dlpModel &&
        (deterministicHits === 0 || hasLexicalNerTrigger(chunk.chunkText));
      if (nerEligible && dlpModel) {
        const nerEntries = await runNerOnChunk(chunk.chunkText, dlpModel, {
          documentId: doc.id,
        });
        for (const entry of nerEntries) {
          // CR-02 / Gap 3: postCheckNerEntries emits ONE entry per distinct
          // (entityClass, text), so expand it to EVERY non-overlapping literal
          // occurrence in the chunk. Literal indexOf keeps the D-07 exact
          // verbatim-substring contract (no case folding, no fuzzy match).
          if (entry.text.length === 0) continue;
          let from = 0;
          const isWordChar = (c: string | undefined) =>
            c !== undefined && /[\p{L}\p{N}]/u.test(c);
          while (from < chunk.chunkText.length) {
            const at = chunk.chunkText.indexOf(entry.text, from);
            if (at < 0) break; // runNerOnChunk already guards; belt-and-braces
            const end = at + entry.text.length;
            // Review WR-02: mask whole-token occurrences only — a short
            // substring inside a longer word ("Li" in "Milano") must not
            // corrupt unrelated text.
            if (
              !isWordChar(at > 0 ? chunk.chunkText[at - 1] : undefined) &&
              !isWordChar(end < chunk.chunkText.length ? chunk.chunkText[end] : undefined)
            ) {
              matches.push({
                matchedText: entry.text,
                type: entry.entityClass,
                entityClass: entry.entityClass,
                index: offsetBase + at,
                confidence: "high",
                source: "ner",
              });
            }
            from = at + entry.text.length;
          }
        }
      }

      chunkResults.push({ chunk, matches, nerEligible, deterministicHits });
      offsetBase += chunk.chunkText.length + 1;
    }

    // ── Document-wide entity merge + placeholder map (D-03) ────────────────
    // Each chunk's matches carry document-wide offsets (offsetBase
    // accumulation above), so numbering is stable across chunks (a CF in
    // chunk 1 and chunk 9 → the SAME [GOV_ID_N]). Overlapping spans from the
    // SAME chunk (checksum-adjacency edge) merge inside maskWithPlaceholders
    // — one entity occurrence per checksum class, never double-counted.
    const allMatches: ScanEntityMatch[] = [];
    for (const r of chunkResults) allMatches.push(...r.matches);
    // Resolve overlaps ONCE document-wide before numbering and masking so a
    // dropped nested/crossing duplicate can never get a phantom placeholder or
    // an inflated occurrence count (review CR-01/WR-01).
    const resolvedMatches = resolveOverlappingMatches(allMatches);
    const placeholderMap = buildPlaceholderMap(resolvedMatches.map((s) => s.match));

    // ── Mask every chunk ────────────────────────────────────────────────────
    // Mask the chunk-local text using the document-wide resolved spans whose
    // document offsets fall inside this chunk (chunk ranges are separated by
    // the offsetBase gap, so no span crosses a chunk boundary).
    const maskedChunks: MaskedChunk[] = [];
    let base = 0;
    for (const r of chunkResults) {
      const chunkEnd = base + r.chunk.chunkText.length;
      const chunkSpans = resolvedMatches
        .filter((s) => s.start >= base && s.end <= chunkEnd)
        .map((s) => ({ start: s.start - base, end: s.end - base, match: s.match }));
      const masked = maskResolvedSpans(r.chunk.chunkText, chunkSpans, placeholderMap);
      maskedChunks.push({
        id: r.chunk.id,
        chunkText: masked,
        embeddingId: r.chunk.embeddingId,
        metadata: r.chunk.metadata,
      });
      base += r.chunk.chunkText.length + 1;
    }

    // ── Order contract: mask-in-DB → reembed → entity rows ────────────────
    await applyMaskedChunks(doc, maskedChunks);
    await callMaskedReembed(doc, maskedChunks);

    // Entity rows (encrypted originals — D-04; the one-way door walked after
    // the checkpoint-approved decision).
    const entityEntries: DlpEntityMapEntry[] = [...placeholderMap.values()].map((a) => ({
      entityClass: a.entityClass,
      placeholder: a.placeholder,
      original: a.representative,
      occurrences: a.occurrences,
    }));
    if (entityEntries.length > 0) {
      await writeEntityMap(doc.id, entityEntries);
    }

    // ── Markers ─────────────────────────────────────────────────────────────
    await prisma.document.update({
      where: { id: doc.id },
      data: {
        dlpScannedAt: new Date(),
        dlpScanState: entityEntries.length > 0 ? "scanned" : "clean",
      },
    });
    logger.info(
      `[dlp-scan] Document ${doc.id} scanned: ${entityEntries.length} entities, masked ${maskedChunks.length} chunks`,
    );
  } catch (err: unknown) {
    // Per-doc failure → dlpScanState="failed" + RETHROW to the job layer
    // (the plan 04 consumer catches + resolves — no retry storm; the failed
    // marker prevents the backfill from re-enqueueing an already-failed doc
    // until an operator intervenes).
    try {
      await prisma.document.updateMany({
        where: { id: documentId },
        data: { dlpScanState: "failed" },
      });
    } catch (markErr: unknown) {
      logger.error("[dlp-scan] failed-state write also failed", {
        documentId,
        error: markErr instanceof Error ? markErr.message : String(markErr),
      });
    }
    logger.error("[dlp-scan] scan failed", {
      documentId,
      error: err instanceof Error ? err.message : String(err),
    });
    // Rethrow to the job layer (plan 04 consumer catches + resolves).
    throw err;
  }
}