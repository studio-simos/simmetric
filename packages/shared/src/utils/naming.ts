// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Single source of truth for document-name derivation (Phase 211, DOCS-01/02).
 *
 * Roadmap-locked seam: EVERY ingest path mints its document/page name through
 * `deriveDocumentName` — no per-path ad-hoc naming logic. `sanitizeFileName`
 * (fileName.ts) remains the authority for PATH-SAFETY surfaces (storage keys,
 * disk filenames); the seam produces DISPLAY names: the exact source file
 * name for file-derived documents (spaces/accents preserved — the knowledge
 * list must show the file the user uploaded), and content-derived names for
 * OCR/URL/synthesis/archive-import documents (Phase 211 Plan 02).
 *
 * Contract:
 * 1. Single-line output: control characters (U+0000–U+001F, U+007F) collapse
 *    to a single space, space runs collapse — a display string never carries
 *    newlines/ANSI escapes into vector metadata or UI (T-211-01).
 * 2. Placeholder rejection at every arm via `isGenericPlaceholder` — a bare
 *    UUID, a `generated-<uuid>` string, or an empty result can never become
 *    the name (createPage D-12 idiom, moved upstream of every mint site).
 * 3. Length cap preserving the extension for file-derived arms (255); the
 *    content-derived chain caps per arm (80 chain / 60 terminal).
 * 4. Pure string module — no imports, no zod, no network, no LLM, no async
 *    (normalizeSource precedent; the grep gate pins the offline contract in
 *    the Plan 02 verification). `llmTitle` is CALLER-SUPPLIED only — the
 *    seam never invokes an LLM (D-04 arm-4 is caller-supplied only).
 *
 * Plan 01 ships the file-derived arms (kind "upload" | "connector").
 * Plan 02 extends the union ("ocr" | "url" | "synthesis" | "archive-import")
 * with the D-04 content-derived chain — additive only, existing call sites
 * compile unchanged.
 */

export type DocumentNameKind =
  | "upload"
  | "connector"
  | "ocr"
  | "url"
  | "synthesis"
  | "archive-import";

export interface DocumentNameSource {
  fileName?: string;
  /** Arm 1 — an explicit title the pipeline already extracted (OCR
   * extractedTitle / archive callback title / page title). */
  extractedTitle?: string;
  /** Raw content feeding arms 2/3/5 (markdown/text, frontmatter tolerated). */
  content?: string;
  /** Arm 4 — caller-supplied LLM one-liner. Consumed ONLY when the caller
   * passes it (their pipeline already ran the LLM); the seam never calls one. */
  llmTitle?: string;
}

/** Content-arm caps: chain arms (2/3/4) cap at 80; the 4b fileName arm
 * mirrors the file-derived arms (255 preserving the extension); terminal
 * truncation at 60. */
const CHAIN_CAP = 80;

/**
 * True when a candidate name is unusable as a display name: empty after trim,
 * a bare UUID, a UUID-like hex run, or the legacy `generated-` prefix
 * (archivePageService createPage D-12 rejection idiom — DOCS-02 "mai
 * generico tipo generated-<uuid>").
 */
export function isGenericPlaceholder(name: string): boolean {
  const trimmed = String(name ?? "").trim();
  if (!trimmed) return true;
  if (/^generated-/i.test(trimmed)) return true;
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(trimmed)) {
    return true;
  }
  return false;
}

/** Control characters → single space, space runs collapsed, trimmed. */
function toSingleLine(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

/** Word-boundary-friendly cap: cut at the last space before the cap when a
 * reasonably-placed one exists, else flat cap (D-04 "preserves whole words
 * where trivial"). */
function capAtWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  // Only honor the word cut when it does not gut the candidate (>40% kept).
  return lastSpace > Math.floor(max * 0.4) ? cut.slice(0, lastSpace) : cut;
}

/** Extension-aware 255 cap — mirrors fileName.ts's truncation shape without
 * its sanitization: when the name carries a plausible extension (1-10 chars
 * of [a-zA-Z0-9] after the last dot), the base is truncated and the
 * extension re-appended; otherwise a flat cap applies. */
function capPreservingExtension(name: string, max: number): string {
  if (name.length <= max) return name;
  const lastDot = name.lastIndexOf(".");
  if (lastDot > 0) {
    const candidate = name.slice(lastDot + 1);
    if (/^[a-zA-Z0-9]{1,10}$/.test(candidate)) {
      const extWithDot = `.${candidate}`;
      const maxBase = max - extWithDot.length;
      return `${name.slice(0, maxBase)}${extWithDot}`;
    }
  }
  return name.slice(0, max);
}

/** Strip light markdown formatting from a candidate line (ocrStages
 * extractedTitle idiom: heading markers, bold/italic, inline code, links). */
function stripMarkdownFormatting(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .trim();
}

/** Drop a leading `---` fenced frontmatter block (`---` opener + `---`
 * closer) so arms 2/3/5 read prose, not YAML. Content without a fence is
 * returned unchanged. */
function stripFrontmatter(content: string | undefined): string {
  const lines = String(content ?? "").split("\n");
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (lines[i]?.trim() === "---") return lines.slice(i + 1).join("\n");
    }
  }
  return String(content ?? "");
}

/** First markdown H1 (first line matching /^#\s+/) of the body. */
function firstH1(body: string): string | undefined {
  for (const line of body.split("\n")) {
    const match = line.match(/^#\s+(.+)$/);
    if (match && match[1]!.trim()) return match[1]!.trim();
  }
  return undefined;
}

const SENTENCE_ABBREVIATIONS =
  /\b(?:Dr|Mr|Mrs|Ms|Prof|St|Sr|Jr|vs|etc|approx|fig)\.$/i;

/** First sentence of a single line — abbreviation-safe (a "Dr." or
 * "Prof." inside the line never terminates it). Returns undefined when the
 * line carries NO real sentence terminator (the caller falls through to the
 * next line / terminal truncation arm). */
function firstSentence(line: string): string | undefined {
  const upTo = line.slice(0, 2000);
  for (let i = 0; i < upTo.length; i++) {
    const ch = upTo[i]!;
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    if (ch === "." && SENTENCE_ABBREVIATIONS.test(upTo.slice(Math.max(0, i - 8), i + 1))) {
      continue;
    }
    const next = upTo[i + 1];
    // Terminator must end the line or be followed by whitespace.
    if (next === undefined || /\s/.test(next)) {
      return upTo.slice(0, i + 1).trim();
    }
  }
  return undefined;
}

/**
 * Derive the display name for an ingest path.
 *
 * Plan 01 (file-derived arms): `kind` "upload" | "connector" produce the
 * EXACT source file name (D-01) — trimmed, control characters stripped,
 * single-line, capped at 255 preserving the extension. Generic placeholders
 * fall back to "untitled" rather than becoming the name.
 *
 * Plan 02 (content-derived chain, D-04, first hit wins — every arm passes
 * placeholder rejection): (1) explicit source title (extractedTitle), (2)
 * first markdown H1, (3) first non-empty sentence (abbreviation-safe), (4)
 * caller-supplied llmTitle, (4b) the source fileName — quick 261006-s8v: a
 * file ingest whose content carries NO usable structure (no H1, no sentence
 * terminator) or an entirely empty body still shows the file that generated
 * it, mirroring the file-derived treatment (toSingleLine, placeholder
 * rejection, 255 cap preserving the extension); (5) terminal fallback =
 * first 60 chars of the content single-line; only when the content is
 * entirely empty AND no usable fileName exists: `<kind> <ISO date>` (honest,
 * rare). The chain arms cap at 80, the fileName arm at 255, the terminal at
 * 60, cutting at whole words where trivial.
 */
export function deriveDocumentName(source: DocumentNameSource, kind: DocumentNameKind): string {
  const fileNameArm = kind === "upload" || kind === "connector";

  if (fileNameArm) {
    // Plan 01: the file-derived arms share one behavior — the exact file name.
    const raw = toSingleLine(source?.fileName);
    if (isGenericPlaceholder(raw)) {
      return "untitled";
    }
    return capPreservingExtension(raw, 255);
  }

  // ---- Content-derived chain (D-04) — non-file kinds ----
  const body = stripFrontmatter(source?.content);

  // Arm 1: explicit source title (OCR extractedTitle / callback title).
  const explicit = toSingleLine(source?.extractedTitle);
  if (explicit) {
    const candidate = capAtWords(explicit, CHAIN_CAP);
    if (!isGenericPlaceholder(candidate)) return candidate;
  }

  if (body.trim()) {
    // Arm 2: first markdown H1 (frontmatter skipped).
    const h1 = firstH1(body);
    if (h1) {
      const candidate = capAtWords(toSingleLine(stripMarkdownFormatting(h1)), CHAIN_CAP);
      if (!isGenericPlaceholder(candidate)) return candidate;
    }

    // Arm 3: first non-empty sentence — abbreviation-safe ("Dr." never
    // terminates). Lines WITHOUT a real terminator fall through: a clean
    // sentence must end at [.!?]+whitespace, else the terminal truncation
    // arm (5) takes over at 60 chars.
    for (const line of body.split("\n")) {
      if (!line.trim()) continue;
      const sentence = firstSentence(stripMarkdownFormatting(line));
      if (!sentence) continue;
      const candidate = capAtWords(toSingleLine(sentence), CHAIN_CAP);
      if (!isGenericPlaceholder(candidate)) return candidate;
    }
  }

  // Arm 4: caller-supplied llmTitle (only when the pipeline already has an
  // LLM in flight — the seam itself NEVER invokes one). Reachable even when
  // the content is empty: priority order is literal (4 precedes 4b/5/terminal).
  const llm = toSingleLine(source?.llmTitle);
  if (llm) {
    const candidate = capAtWords(llm, CHAIN_CAP);
    if (!isGenericPlaceholder(candidate)) return candidate;
  }

  // Arm 4b (quick 261006-s8v): the source fileName fallback — a file ingest
  // whose content yields NO structured name above (no extractedTitle/H1/
  // sentence, no llmTitle) STILL shows the file that generated it, exactly
  // mirroring the file-derived arms (toSingleLine, placeholder rejection,
  // 255 cap preserving the extension). Deliberately NOT guarded by
  // body.trim(): an entirely empty body falls here instead of the kind+date
  // terminal, which fires only when NO usable fileName exists either. It
  // loses ONLY to the structured content arms (1-4) — a content-derived
  // name stays preferred per DOCS-02 D-04.
  const rawName = toSingleLine(source?.fileName);
  if (rawName && !isGenericPlaceholder(rawName)) {
    return capPreservingExtension(rawName, 255);
  }

  if (body.trim()) {
    // Arm 5: terminal fallback — first 60 chars of the raw content
    // (placeholder lines skipped; the raw truncation always yields when
    // any prose exists).
    for (const line of body.split("\n")) {
      if (!line.trim()) continue;
      const candidate = capAtWords(toSingleLine(stripMarkdownFormatting(line)), 60);
      if (!isGenericPlaceholder(candidate)) return candidate;
    }
  }

  // Terminal: content entirely empty AND no usable fileName (arm 4b) →
  // honest kind + timestamp fallback.
  return `${kind} ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
}