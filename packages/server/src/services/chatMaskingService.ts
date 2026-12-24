// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 281 (DLP-02, D-02/D-04/D-09) — pure chat-secret masking core.
 *
 * One detector and one masking pass over the active DLP pattern set:
 * - createSecretAllocator: deterministic per-message [SECRET_N] numbering that
 *   skips reserved literals / active-pattern collisions and dedupes repeated
 *   values with an occurrence count.
 * - maskChatSecrets: single sequential pass over the evolving text using a
 *   FUNCTION replacer (the inserted token is literal — `$&`/`$1` in a value can
 *   never be reinterpreted), never re-scanning replaced output.
 * - createStreamingSecretScanner: pattern-aware holdback for the SSE stream so
 *   a secret split across arbitrary chunks (including multi-line private keys
 *   and unbounded runs) is only emitted as its placeholder once resolved or at
 *   flush.
 *
 * No Prisma access and no logging of matched values (placeholder/allocation
 * logging for the unbounded-DB-pattern fail-closed path carries the pattern
 * TYPE only). Document [CLASS_N] tokens are structurally outside this service
 * and must never be passed to the allocator.
 */
import {
  CHAT_SECRET_PLACEHOLDER_SOURCE,
} from "@simmetric-chat/shared";
import {
  DLP_PATTERNS,
  normalizeScanPatternRegex,
  type ScanPattern,
} from "./dlpFilter";
import type { ChatSecretEntry } from "./chatSecretService";
import { logger } from "../utils/logger";

export type { ChatSecretEntry } from "./chatSecretService";

/** Per-message allocation budget before failing closed to [REDACTED]. */
export const MAX_SECRET_ALLOCATION_ATTEMPTS = 10000;

/** Largest placeholder number accepted by the shared [SECRET_N] contract. */
const MAX_SECRET_PLACEHOLDER_NUMBER = 99999;

/** Format one chat-secret placeholder token. */
export function formatChatSecretPlaceholder(n: number): string {
  return `[SECRET_${n}]`;
}

export interface SecretAllocationResult {
  placeholder: string;
  occurrences: number;
}

export interface SecretAllocator {
  /** Allocate (or reuse) a placeholder. Returns null when exhausted (fail closed). */
  next(patternType: string, original: string): SecretAllocationResult | null;
  /** Every allocated entry in first-appearance order (copies — safe to hand out). */
  entries(): ChatSecretEntry[];
  isExhausted(): boolean;
}

export interface SecretAllocatorOptions {
  /** Active scan patterns — a candidate token matching any of them is skipped. */
  patterns: ScanPattern[];
  /** User text already present in the message; literal placeholder tokens in it are reserved. */
  reservedText?: string;
}

/**
 * Build a deterministic per-message placeholder allocator (D-04).
 *
 * - Numbering starts at 1 and advances monotonically.
 * - A candidate is skipped when its literal token already occurs in the
 *   reserved user text (either as a whole placeholder token or as a literal
 *   substring) or when it matches any active pattern (idempotence: a second
 *   scan must not re-match our own placeholder).
 * - Identical (patternType, original) values reuse one placeholder and
 *   increment its occurrence count.
 * - After MAX_SECRET_ALLOCATION_ATTEMPTS skipped candidates the allocator is
 *   permanently exhausted and `next` returns null (caller falls back to
 *   [REDACTED]).
 */
export function createSecretAllocator(
  options: SecretAllocatorOptions,
): SecretAllocator {
  const reservedText = options.reservedText ?? "";
  const reservedTokens = new Set<string>();
  const placeholderRe = new RegExp(CHAT_SECRET_PLACEHOLDER_SOURCE, "g");
  for (const match of reservedText.matchAll(placeholderRe)) {
    reservedTokens.add(match[0]);
  }

  const entriesByKey = new Map<string, ChatSecretEntry>();
  let nextNumber = 1;
  let exhausted = false;

  function matchesActivePattern(token: string): boolean {
    for (const pattern of options.patterns) {
      try {
        const regex = normalizeScanPatternRegex(pattern.regex);
        regex.lastIndex = 0;
        const hit = regex.test(token);
        regex.lastIndex = 0;
        if (hit) return true;
      } catch {
        // A pattern that cannot be evaluated cannot vouch for the token —
        // fail closed and skip it.
        return true;
      }
    }
    return false;
  }

  function next(
    patternType: string,
    original: string,
  ): SecretAllocationResult | null {
    const key = `${patternType}\u0000${original}`;
    const existing = entriesByKey.get(key);
    if (existing) {
      existing.occurrences += 1;
      return {
        placeholder: existing.placeholder,
        occurrences: existing.occurrences,
      };
    }
    if (exhausted) return null;

    let attempts = 0;
    while (attempts < MAX_SECRET_ALLOCATION_ATTEMPTS) {
      if (nextNumber > MAX_SECRET_PLACEHOLDER_NUMBER) {
        exhausted = true;
        return null;
      }
      attempts += 1;
      const candidate = formatChatSecretPlaceholder(nextNumber);
      nextNumber += 1;
      if (reservedTokens.has(candidate)) continue;
      if (reservedText.includes(candidate)) continue;
      if (matchesActivePattern(candidate)) continue;
      const entry: ChatSecretEntry = {
        placeholder: candidate,
        patternType,
        original,
        occurrences: 1,
      };
      entriesByKey.set(key, entry);
      return { placeholder: candidate, occurrences: 1 };
    }
    exhausted = true;
    return null;
  }

  function entries(): ChatSecretEntry[] {
    return Array.from(entriesByKey.values()).map((entry) => ({ ...entry }));
  }

  return {
    next,
    entries,
    isExhausted: () => exhausted,
  };
}

export interface MaskChatSecretsOptions {
  /** When false (thinking / non-local runs) every match becomes [REDACTED] (or the pattern replacement) and no entry is recorded. */
  allowVault: boolean;
}

export interface ChatSecretMaskMatch {
  type: string;
  index: number;
  length: number;
}

export interface ChatSecretMaskCount {
  type: string;
  count: number;
}

export interface MaskChatSecretsResult {
  maskedText: string;
  entries: ChatSecretEntry[];
  matches: ChatSecretMaskMatch[];
  counts: ChatSecretMaskCount[];
}

/**
 * Mask one text in a single pass over the active pattern list.
 *
 * Precedence mirrors scanWithPatterns: patterns are evaluated in list order
 * and the first pattern that matches wins on an overlapping span (matched
 * spans are never re-scanned). D-04 numbering is assigned in first-appearance
 * order in the text (ascending offset), NOT pattern-list order, so the
 * full-text pass and the streaming scanner — which emits and allocates in
 * text order — produce the same [SECRET_N] numbering for the same message.
 * Entries are recorded from the accepted spans only — never from a match an
 * earlier pattern swallowed — so overlapping spans cannot leave unreachable
 * vault rows (Pitfall 4).
 */
export function maskChatSecrets(
  text: string,
  patterns: ScanPattern[],
  allocator: SecretAllocator | null,
  opts: MaskChatSecretsOptions,
): MaskChatSecretsResult {
  return maskChatSecretsWithPrefix(
    text,
    0,
    text.length,
    patterns,
    allocator,
    opts,
  );
}

interface AcceptedSecretSpan {
  start: number;
  end: number;
  pattern: ScanPattern;
  original: string;
}

/**
 * Mask the `[skipBefore, keepLength)` window of `text`, leaving the leading
 * context and trailing lookahead untouched and returning only the masked
 * slice for the emitted region.
 *
 * WR-13/WR-14: the streaming scanner evaluates the mask pass with one held
 * code point on the right (lookahead) and the trailing code point of already
 * emitted masked text on the left (predecessor context). A match that lies
 * entirely inside the emitted region is masked; a match touching the leading
 * context or the held lookahead is left raw. This keeps `\b` and
 * lookbehind/lookahead assertions evaluated against real surrounding
 * characters instead of phantom chunk boundaries.
 */
function maskChatSecretsWithPrefix(
  text: string,
  skipBefore: number,
  keepLength: number,
  patterns: ScanPattern[],
  allocator: SecretAllocator | null,
  opts: MaskChatSecretsOptions,
): MaskChatSecretsResult {
  const prefixStart = Math.max(0, Math.min(skipBefore, text.length));
  const boundary = Math.max(prefixStart, Math.min(keepLength, text.length));
  const matches: ChatSecretMaskMatch[] = [];
  const countMap = new Map<string, number>();
  const touched = new Map<string, ChatSecretEntry>();
  const touchedOrder: string[] = [];

  // 1. Candidate spans are collected per pattern in list order (precedence:
  // the first pattern wins on an overlap) against the ORIGINAL text, so a
  // prior replacement can never be re-scanned or shift later offsets.
  // CR-06: normalizeScanPatternRegex guarantees a global, non-sticky regex.
  const accepted: AcceptedSecretSpan[] = [];
  for (const pattern of patterns) {
    const regex = normalizeScanPatternRegex(pattern.regex);
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    let guard = 0;
    while ((match = regex.exec(text)) !== null) {
      if (match[0].length === 0) {
        regex.lastIndex += 1;
        if (regex.lastIndex > text.length) break;
        continue;
      }
      const start = match.index;
      const end = start + match[0].length;
      if (start >= prefixStart && end <= boundary) {
        let overlaps = false;
        for (const span of accepted) {
          if (start < span.end && end > span.start) {
            overlaps = true;
            break;
          }
        }
        if (!overlaps) {
          accepted.push({ start, end, pattern, original: match[0] });
        }
      }
      if (++guard > 100000) break;
    }
    regex.lastIndex = 0;
  }

  // 2. D-04: allocate placeholders in ascending offset order (first
  // appearance in the text), then rebuild the window from the original text.
  accepted.sort((a, b) => a.start - b.start || a.end - b.end);
  const parts: string[] = [];
  let cursor = prefixStart;
  for (const span of accepted) {
    matches.push({ type: span.pattern.type, index: 0, length: span.original.length });
    countMap.set(span.pattern.type, (countMap.get(span.pattern.type) ?? 0) + 1);
    parts.push(text.slice(cursor, span.start));
    let replacement = span.pattern.replacement ?? "[REDACTED]";
    if (opts.allowVault && allocator) {
      const allocation = allocator.next(span.pattern.type, span.original);
      if (allocation) {
        const key = `${span.pattern.type}\u0000${span.original}`;
        const prior = touched.get(key);
        if (prior) {
          prior.occurrences = allocation.occurrences;
        } else {
          touched.set(key, {
            placeholder: allocation.placeholder,
            patternType: span.pattern.type,
            original: span.original,
            occurrences: allocation.occurrences,
          });
          touchedOrder.push(key);
        }
        // Inserted literally (no `$&`/`$1` interpretation) and never re-scanned.
        replacement = allocation.placeholder;
      }
    }
    parts.push(replacement);
    cursor = span.end;
  }
  parts.push(text.slice(cursor, boundary));

  return {
    maskedText: parts.join(""),
    entries: touchedOrder.map((key) => {
      const entry = touched.get(key) as ChatSecretEntry;
      return { ...entry };
    }),
    matches,
    counts: Array.from(countMap.entries())
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => a.type.localeCompare(b.type)),
  };
}

// ─── Built-in holdback detectors (D-09) ──────────────────────────────────────

// Lazy map: computed on first scanner creation instead of at module load so
// importing this module never depends on a fully-populated dlpFilter export
// (partial test mocks of dlpFilter import the plugin path without DLP_PATTERNS).
let builtinSourceToType: Map<string, { type: string; flags: string }> | null = null;
function getBuiltinSourceToType(): Map<string, { type: string; flags: string }> {
  if (builtinSourceToType === null) {
    builtinSourceToType = new Map<string, { type: string; flags: string }>(
      DLP_PATTERNS.map((pattern) => [
        pattern.regex.source,
        { type: pattern.type, flags: pattern.regex.flags },
      ]),
    );
  }
  return builtinSourceToType;
}

/** Semantic flags only: `g`/`y` do not change what a source matches. */
function semanticRegexFlags(flags: string): string {
  return flags.replace(/[gy]/g, "").split("").sort().join("");
}

/**
 * A pattern reusing a built-in source is only allowed to use the hardcoded
 * built-in detector when its semantic flags match the built-in source's own
 * flags. `u` is NOT neutral: sources like `email`/`credit_card` use `\p{...}`,
 * so dropping `/u` silently changes what the regex matches (CR-05). Any
 * mismatch — including a missing `u` on a Unicode-property source — falls
 * back to the custom profile so holdback sees the same semantics as
 * maskChatSecrets (fail-closed).
 */
function hasCompatibleBuiltinFlags(regex: RegExp, builtinFlags: string): boolean {
  return semanticRegexFlags(regex.flags) === semanticRegexFlags(builtinFlags);
}

function isAsciiAlnumCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122)
  );
}

function isUpperAlnumCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90);
}

const CHAR_ASCII_WORD = /^[A-Za-z0-9_]$/;
const CHAR_UNICODE_WORD = /^[\p{L}\p{N}_]$/u;

/** Exact JS `\b` word-character test (ASCII [A-Za-z0-9_], even under /u). */
function isAsciiWordAt(buffer: string, index: number): boolean {
  if (index < 0 || index >= buffer.length) return false;
  return CHAR_ASCII_WORD.test(buffer[index]!);
}

/**
 * Unicode word character for `(?<![\p{L}\p{N}_])`-style lookbehinds.
 * WR-09: decode a full surrogate pair so an astral letter (\p{L}, e.g.
 * U+10400) is recognized just like a BMP letter instead of testing the lone
 * low-surrogate code unit.
 */
function isUnicodeWordAt(buffer: string, index: number): boolean {
  if (index < 0 || index >= buffer.length) return false;
  let start = index;
  const unit = buffer.charCodeAt(index);
  if (unit >= 0xdc00 && unit <= 0xdfff && index > 0) {
    const prev = buffer.charCodeAt(index - 1);
    if (prev >= 0xd800 && prev <= 0xdbff) start = index - 1;
  }
  const cp = buffer.codePointAt(start);
  if (cp === undefined) return false;
  return CHAR_UNICODE_WORD.test(String.fromCodePoint(cp));
}

/**
 * WR-09: when a partial prefix at the buffer end is rejected because its
 * immutable predecessor is a word character, hold that predecessor too.
 * Otherwise the boundary character would be emitted alone and the partial
 * prefix would start the next buffer at index 0, where `\b` / lookbehind
 * incorrectly treats it as the start of the message.
 */
function holdFromPartialPrefix(buffer: string, index: number): number {
  if (index === 0 || !isAsciiWordAt(buffer, index - 1)) return index;
  return index - 1;
}

/** Move an index back by one full code point (never splits a surrogate pair). */
function backOneCodePoint(text: string, index: number): number {
  if (index <= 0) return 0;
  let next = index - 1;
  if (next > 0) {
    const unit = text.charCodeAt(next);
    const prev = text.charCodeAt(next - 1);
    if (unit >= 0xdc00 && unit <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff) {
      next -= 1;
    }
  }
  return next;
}

/** Scan backward over full code points while charTest matches; returns the run start. */
function trailingRunStart(buffer: string, charTest: RegExp): number {
  let i = buffer.length;
  while (i > 0) {
    let start = i - 1;
    const unit = buffer.charCodeAt(start);
    if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) {
      const prev = buffer.charCodeAt(start - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) start -= 1;
    }
    const ch = buffer.slice(start, i);
    charTest.lastIndex = 0;
    if (!charTest.test(ch)) break;
    i = start;
  }
  return i;
}

const CHAR_EMAIL_RUN = /^[\p{L}\p{N}._%+@-]$/u;
const CHAR_IBAN_RUN = /^[A-Z0-9 ]$/;
const CHAR_CREDIT_CARD_RUN = /^[\p{N}\x20-\x2D]$/u;
const CHAR_SSN_RUN = /^[\d-]$/;
const CHAR_EU_PHONE_RUN = /^[\d\s.+-]$/;
const CHAR_CODICE_FISCALE_RUN = /^[A-Z0-9]$/;

function holdForEmail(buffer: string): number {
  return trailingRunStart(buffer, CHAR_EMAIL_RUN);
}

function holdForApiKey(buffer: string): number {
  let hold = buffer.length;
  let from = 0;
  while (from < buffer.length) {
    const idx = buffer.indexOf("sk-", from);
    if (idx < 0) break;
    from = idx + 1;
    // `\b(sk-...)` cannot start after an ASCII word char; the preceding char
    // is immutable, so a future chunk can never turn this into a match.
    if (idx > 0 && isAsciiWordAt(buffer, idx - 1)) continue;
    let allAlnum = true;
    for (let i = idx + 3; i < buffer.length; i++) {
      if (!isAsciiAlnumCode(buffer.charCodeAt(i))) {
        allAlnum = false;
        break;
      }
    }
    if (allAlnum) {
      hold = Math.min(hold, idx);
      break; // leftmost unresolved candidate
    }
  }
  // Partial prefix at the buffer end — only when a word boundary can precede it.
  if (buffer.endsWith("sk")) {
    const idx = buffer.length - 2;
    hold = Math.min(hold, holdFromPartialPrefix(buffer, idx));
  } else if (buffer.endsWith("s")) {
    const idx = buffer.length - 1;
    hold = Math.min(hold, holdFromPartialPrefix(buffer, idx));
  }
  return hold;
}

function holdForAwsKey(buffer: string): number {
  let hold = buffer.length;
  let from = 0;
  while (from < buffer.length) {
    const idx = buffer.indexOf("AKIA", from);
    if (idx < 0) break;
    from = idx + 1;
    if (idx > 0 && isAsciiWordAt(buffer, idx - 1)) continue;
    let allUpperAlnum = true;
    for (let i = idx + 4; i < buffer.length; i++) {
      if (!isUpperAlnumCode(buffer.charCodeAt(i))) {
        allUpperAlnum = false;
        break;
      }
    }
    if (allUpperAlnum) {
      hold = Math.min(hold, idx);
      break;
    }
  }
  const prefix = "AKIA";
  for (let k = 3; k >= 1; k--) {
    if (buffer.length >= k && buffer.endsWith(prefix.slice(0, k))) {
      const idx = buffer.length - k;
      hold = Math.min(hold, holdFromPartialPrefix(buffer, idx));
      break;
    }
  }
  return hold;
}

const PRIVATE_KEY_TYPES = ["RSA", "EC", "DSA", "OPENSSH"] as const;
const PRIVATE_KEY_BEGIN_MARKERS = PRIVATE_KEY_TYPES.map(
  (type) => `-----BEGIN ${type} PRIVATE KEY-----`,
);
const PRIVATE_KEY_BEGIN_RE =
  /-----BEGIN (?:RSA|EC|DSA|OPENSSH) PRIVATE KEY-----/g;
const PRIVATE_KEY_END_RE =
  /-----END (?:RSA|EC|DSA|OPENSSH) PRIVATE KEY-----/g;
const PRIVATE_KEY_PARTIAL_PREFIXES: string[] = (() => {
  const set = new Set<string>();
  for (const marker of PRIVATE_KEY_BEGIN_MARKERS) {
    for (let k = 1; k < marker.length; k++) set.add(marker.slice(0, k));
  }
  return Array.from(set).sort((a, b) => b.length - a.length);
})();

interface PrivateKeySpan {
  start: number;
  end: number;
  closed: boolean;
}

function findPrivateKeySpans(buffer: string): PrivateKeySpan[] {
  const spans: PrivateKeySpan[] = [];
  PRIVATE_KEY_BEGIN_RE.lastIndex = 0;
  let begin: RegExpExecArray | null;
  while ((begin = PRIVATE_KEY_BEGIN_RE.exec(buffer)) !== null) {
    const beginEnd = begin.index + begin[0].length;
    PRIVATE_KEY_END_RE.lastIndex = beginEnd;
    const end = PRIVATE_KEY_END_RE.exec(buffer);
    if (!end) {
      spans.push({ start: begin.index, end: buffer.length, closed: false });
      break;
    }
    const endPos = end.index + end[0].length;
    spans.push({ start: begin.index, end: endPos, closed: true });
    PRIVATE_KEY_BEGIN_RE.lastIndex = endPos;
  }
  return spans;
}

function findUnclosedPrivateKeyStart(buffer: string): number {
  const spans = findPrivateKeySpans(buffer);
  for (const span of spans) {
    if (!span.closed) return span.start;
  }
  return -1;
}

function holdForPrivateKey(buffer: string): number {
  const spans = findPrivateKeySpans(buffer);
  let hold = buffer.length;
  let lastClosedEnd = 0;
  for (const span of spans) {
    if (!span.closed) {
      hold = Math.min(hold, span.start);
    } else {
      lastClosedEnd = span.end;
    }
  }
  // A trailing partial BEGIN marker could complete into a new block. Ignore
  // suffixes that overlap the tail of an already closed END marker (whose
  // dashes would otherwise look like a BEGIN prefix and cut the block).
  for (const prefix of PRIVATE_KEY_PARTIAL_PREFIXES) {
    if (!buffer.endsWith(prefix)) continue;
    const start = buffer.length - prefix.length;
    if (start >= lastClosedEnd) hold = Math.min(hold, start);
    break;
  }
  return hold;
}

function holdForIban(buffer: string): number {
  let hold = buffer.length;
  const runStart = trailingRunStart(buffer, CHAR_IBAN_RUN);
  // Candidate starts must live inside the trailing [A-Z0-9 ] run — anything
  // before it is already terminated by an out-of-class character.
  for (let p = runStart; p <= buffer.length - 4; p++) {
    const slice = buffer.slice(p, p + 4);
    if (!/^[A-Z]{2}\d{2}$/.test(slice)) continue;
    // `\b` cannot match after an ASCII word char (WR-07).
    if (p > 0 && isAsciiWordAt(buffer, p - 1)) continue;
    hold = Math.min(hold, p);
    break;
  }
  // Partial [A-Z]{2}\d{2} prefix at the buffer end.
  const tail = buffer.slice(runStart);
  let partial = -1;
  if (tail.length >= 3 && /^[A-Z]{2}\d$/.test(tail.slice(-3))) partial = 3;
  else if (tail.length >= 2 && /^[A-Z]{2}$/.test(tail.slice(-2))) partial = 2;
  else if (tail.length >= 1 && /^[A-Z]$/.test(tail.slice(-1))) partial = 1;
  if (partial > 0) {
    const start = buffer.length - partial;
    hold = Math.min(hold, holdFromPartialPrefix(buffer, start));
  }
  return hold;
}

/**
 * Hold one blocking context character with a trailing run so the mask pass
 * sees the real `\b` / negative-lookbehind boundary instead of a phantom
 * start-of-chunk boundary (WR-07).
 */
function holdTrailingRunWithBoundary(
  buffer: string,
  charTest: RegExp,
  isBlocking: (b: string, index: number) => boolean,
): number {
  const runStart = trailingRunStart(buffer, charTest);
  if (runStart >= buffer.length) return buffer.length;
  if (runStart > 0 && isBlocking(buffer, runStart - 1)) return runStart - 1;
  return runStart;
}

function holdForCreditCard(buffer: string): number {
  return holdTrailingRunWithBoundary(
    buffer,
    CHAR_CREDIT_CARD_RUN,
    isUnicodeWordAt,
  );
}

function holdForSsn(buffer: string): number {
  return holdTrailingRunWithBoundary(buffer, CHAR_SSN_RUN, isAsciiWordAt);
}

function holdForEuPhone(buffer: string): number {
  return holdTrailingRunWithBoundary(
    buffer,
    CHAR_EU_PHONE_RUN,
    isAsciiWordAt,
  );
}

function holdForCodiceFiscale(buffer: string): number {
  const runStart = trailingRunStart(buffer, CHAR_CODICE_FISCALE_RUN);
  const runLength = buffer.length - runStart;
  // A run longer than 16 can never contain a \b-anchored 16-char match, and
  // future appends only lengthen it.
  if (runLength > 0 && runLength <= 16) {
    if (runStart > 0 && isAsciiWordAt(buffer, runStart - 1)) return runStart - 1;
    return runStart;
  }
  return buffer.length;
}

const IT_VAT_LABEL_RE = /(?:P\.\s?IVA\.?|Partita\s+IVA)/g;
const IT_VAT_P_PREFIX_RE =
  /^P(?:\.(?:\s?(?:I(?:V(?:A\.?)?)?)?)?)?$/;
const IT_VAT_PARTITA_PREFIX_RE =
  /^P(?:a(?:r(?:t(?:i(?:t(?:a(?:\s+(?:I(?:V(?:A)?)?)?)?)?)?)?)?)?)?$/;

function isVatContinuationOpen(after: string): boolean {
  const n = after.length;
  let i = 0;
  while (i < n && (after[i] === ":" || /\s/.test(after[i] as string))) i++;
  if (i < n) {
    if (after.startsWith("IT", i)) {
      i += 2;
    } else if (after[i] === "I" && i + 1 === n) {
      return true; // partial "IT" at end — could still complete
    }
    // Otherwise optional "IT" is absent; continue to the optional whitespace.
  }
  if (i >= n) return true;
  if (i < n && /\s/.test(after[i] as string)) i++;
  if (i >= n) return true;
  let digits = 0;
  while (i < n && after[i]! >= "0" && after[i]! <= "9") {
    i++;
    digits++;
    if (digits > 11) return false;
  }
  if (i === n) return true;
  return false;
}

function partialVatLabelStart(buffer: string): number {
  const p = buffer.lastIndexOf("P");
  if (p < 0) return -1;
  const suffix = buffer.slice(p);
  if (
    IT_VAT_P_PREFIX_RE.test(suffix) ||
    IT_VAT_PARTITA_PREFIX_RE.test(suffix)
  ) {
    return p;
  }
  return -1;
}

function holdForVatIva(buffer: string): number {
  let hold = buffer.length;
  IT_VAT_LABEL_RE.lastIndex = 0;
  let lastLabel: RegExpExecArray | null = null;
  let match: RegExpExecArray | null;
  while ((match = IT_VAT_LABEL_RE.exec(buffer)) !== null) {
    lastLabel = match;
    if (match[0].length === 0) IT_VAT_LABEL_RE.lastIndex += 1;
  }
  if (lastLabel) {
    const boundaryOk =
      lastLabel.index === 0 || !isAsciiWordAt(buffer, lastLabel.index - 1);
    const after = buffer.slice(lastLabel.index + lastLabel[0].length);
    if (boundaryOk && isVatContinuationOpen(after)) {
      hold = Math.min(hold, lastLabel.index);
    }
  }
  const partial = partialVatLabelStart(buffer);
  if (partial >= 0) {
    hold = Math.min(hold, holdFromPartialPrefix(buffer, partial));
  }
  return hold;
}

const BUILTIN_DETECTORS = new Map<string, (buffer: string) => number>([
  ["email", holdForEmail],
  ["credit_card", holdForCreditCard],
  ["api_key", holdForApiKey],
  ["ssn", holdForSsn],
  ["aws_key", holdForAwsKey],
  ["private_key", holdForPrivateKey],
  ["it_vat_iva", holdForVatIva],
  ["it_codice_fiscale", holdForCodiceFiscale],
  ["iban", holdForIban],
  ["eu_phone", holdForEuPhone],
]);

// ─── Custom DB/admin pattern holdback derivation ─────────────────────────────

interface CustomProfile {
  type: string;
  literalPrefix: string | null;
  caseInsensitive: boolean;
  prefixSearch: RegExp | null;
  sticky: RegExp | null;
  maxWidth: number | null;
  failClosed: boolean;
  /** WR-08: true when the consumed suffix can still extend into a match. */
  canStillMatch: ((input: string) => boolean) | null;
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const REGEX_META_CHARS = new Set([
  ".",
  "^",
  "$",
  "*",
  "+",
  "?",
  "(",
  ")",
  "[",
  "]",
  "{",
  "}",
  "|",
  "\\",
]);

function hasTopLevelAlternation(source: string): boolean {
  let depth = 0;
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      i++;
      while (i < source.length) {
        if (source[i] === "\\") {
          i += 2;
          continue;
        }
        if (source[i] === "]") {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    if (ch === "(") {
      depth++;
      i++;
      continue;
    }
    if (ch === ")") {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (ch === "|" && depth === 0) return true;
    i++;
  }
  return false;
}

/**
 * Extract a guaranteed leading literal prefix (>= 2 literal characters before
 * the first metacharacter). Returns null when no safe prefix exists.
 */
function extractLiteralPrefix(regex: RegExp): string | null {
  const source = regex.source;
  if (hasTopLevelAlternation(source)) return null;
  let prefix = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    if (ch === "\\") {
      const next = source[i + 1];
      if (next && ".^$*+?()[]{}|\\/-".includes(next)) {
        prefix += next;
        i += 2;
        continue;
      }
      break;
    }
    if (REGEX_META_CHARS.has(ch)) break;
    const cp = source.codePointAt(i)!;
    const width = cp > 0xffff ? 2 : 1;
    prefix += source.slice(i, i + width);
    i += width;
  }
  if (prefix.length === 0) return null;
  const stop = source[i];
  if (stop === "?" || stop === "*") {
    prefix = prefix.slice(0, -1);
  } else if (stop === "{") {
    const quantifier = /^\{(\d+)(?:,(\d*))?\}/.exec(source.slice(i));
    if (quantifier && Number(quantifier[1]) === 0) {
      prefix = prefix.slice(0, -1);
    }
  }
  return prefix.length >= 2 ? prefix : null;
}

/**
 * Conservative maximum code-unit width derived from bounded quantifiers.
 * Returns null when any unbounded quantifier, backreference or unsupported
 * construct is present (caller then fails closed or uses a literal prefix).
 */
function deriveMaxWidth(regex: RegExp): number | null {
  const source = regex.source;
  let pos = 0;

  const parseAlternation = (): number | null => {
    let best = parseSequence();
    if (best === null) return null;
    while (source[pos] === "|") {
      pos++;
      const branch = parseSequence();
      if (branch === null) return null;
      best = Math.max(best, branch);
    }
    return best;
  };

  const parseSequence = (): number | null => {
    let total = 0;
    while (pos < source.length) {
      const ch = source[pos]!;
      if (ch === "|" || ch === ")") break;
      const atom = parseAtomWithQuantifier();
      if (atom === null) return null;
      total += atom;
      if (total > 1_000_000) return null;
    }
    return total;
  };

  const parseAtomWithQuantifier = (): number | null => {
    const atom = parseAtom();
    if (atom === null) return null;
    const ch = source[pos];
    if (ch === "*" || ch === "+") return null;
    if (ch === "?") {
      pos++;
      if (source[pos] === "?") pos++;
      return atom;
    }
    if (ch === "{") {
      const quantifier = /^\{(\d+)(?:,(\d*))?\}/.exec(source.slice(pos));
      if (!quantifier) return null;
      pos += quantifier[0].length;
      if (source[pos] === "?") pos++;
      const min = Number(quantifier[1]);
      const hasComma = quantifier[2] !== undefined;
      if (!hasComma) return atom * min;
      if (quantifier[2] === "") return null; // {n,} is unbounded
      return atom * Number(quantifier[2]);
    }
    return atom;
  };

  const parseAtom = (): number | null => {
    if (pos >= source.length) return null;
    const ch = source[pos]!;
    if (ch === "\\") {
      const next = source[pos + 1];
      if (!next) return null;
      if (next === "p" || next === "P") {
        if (source[pos + 2] !== "{") return null;
        const close = source.indexOf("}", pos + 3);
        if (close < 0) return null;
        pos = close + 1;
        return 2;
      }
      if (next === "u") {
        if (source[pos + 2] === "{") {
          const close = source.indexOf("}", pos + 3);
          if (close < 0) return null;
          pos = close + 1;
          return 2;
        }
        pos += 6;
        return 2;
      }
      if (next === "x") {
        pos += 4;
        return 1;
      }
      if (next === "c") {
        pos += 3;
        return 1;
      }
      if (next === "k" || /[1-9]/.test(next)) return null; // backreference
      if (next === "b" || next === "B") return null; // context-sensitive word boundary
      if ("dDwWsS".includes(next)) {
        pos += 2;
        return 1;
      }
      if ("nrtvf0".includes(next)) {
        pos += 2;
        return 1;
      }
      const cp = source.codePointAt(pos + 1)!;
      pos += 1 + (cp > 0xffff ? 2 : 1);
      return cp > 0xffff ? 2 : 1;
    }
    if (ch === "[") {
      pos++;
      if (source[pos] === "^") pos++;
      while (pos < source.length) {
        const c = source[pos]!;
        if (c === "\\") {
          pos += 2;
          continue;
        }
        if (c === "]") {
          pos++;
          return 2;
        }
        pos++;
      }
      return null;
    }
    if (ch === "(") {
      // Lookarounds are context-sensitive (their required context lives
      // OUTSIDE the matched span), so a span-width bound cannot make the
      // boundary safe. Treat them as unsupported: the caller falls back to
      // the literal-prefix / full-hold path (CR-02).
      if (
        source.startsWith("(?=", pos) ||
        source.startsWith("(?!", pos) ||
        source.startsWith("(?<=", pos) ||
        source.startsWith("(?<!", pos)
      ) {
        return null;
      }
      if (source.startsWith("(?:", pos)) {
        pos += 3;
      } else if (source.startsWith("(?<", pos)) {
        const close = source.indexOf(">", pos + 3);
        if (close < 0) return null;
        pos = close + 1;
      } else if (source.startsWith("(?", pos)) {
        return null; // flags group or unsupported construct
      } else {
        pos++;
      }
      const inner = parseAlternation();
      if (inner === null) return null;
      if (source[pos] !== ")") return null;
      pos++;
      return inner;
    }
    if (ch === ".") {
      pos++;
      return 2;
    }
    if (ch === "^" || ch === "$") return null; // anchors depend on surrounding context
    if (ch === "|" || ch === ")") return null;
    if (ch === "*" || ch === "+" || ch === "?") return null;
    const cp = source.codePointAt(pos)!;
    pos += cp > 0xffff ? 2 : 1;
    return cp > 0xffff ? 2 : 1;
  };

  const total = parseAlternation();
  if (total === null) return null;
  if (pos !== source.length) return null;
  return total;
}

// ─── Partial-match check for custom literal-prefix patterns (WR-08) ──────────
//
// A sticky regex exec that fails tells us the suffix is not a complete match,
// but not whether a future chunk could still complete one (e.g. "AKIA12"
// awaiting ":") vs a provably dead candidate (e.g. "AKIA12a" where `a` can
// never be consumed). The AST + NFA below answers that precisely for the
// supported regex subset; unsupported constructs return null so the caller
// keeps failing closed (hold until flush).

type RegexAst =
  | { kind: "seq"; items: RegexAst[] }
  | { kind: "alt"; branches: RegexAst[] }
  | { kind: "char"; test: (symbol: string) => boolean }
  | { kind: "repeat"; node: RegexAst; min: number; max: number | null };

interface ParsedRegexAst {
  ast: RegexAst;
  unicodeMode: boolean;
}

function parseRegexAst(regex: RegExp): ParsedRegexAst | null {
  const source = regex.source;
  const baseFlags = regex.flags.replace(/[gy]/g, "");
  const unicodeMode = baseFlags.includes("u") || baseFlags.includes("v");
  let pos = 0;

  const compileSymbol = (slice: string): ((symbol: string) => boolean) | null => {
    try {
      const re = new RegExp(`^(?:${slice})$`, baseFlags);
      return (symbol: string) => re.test(symbol);
    } catch {
      return null;
    }
  };

  function parseAlternation(): RegexAst | null {
    const first = parseSequence();
    if (first === null) return null;
    const branches: RegexAst[] = [first];
    while (source[pos] === "|") {
      pos++;
      const branch = parseSequence();
      if (branch === null) return null;
      branches.push(branch);
    }
    return branches.length === 1 ? first : { kind: "alt", branches };
  }

  function parseSequence(): RegexAst | null {
    const items: RegexAst[] = [];
    while (pos < source.length && source[pos] !== "|" && source[pos] !== ")") {
      const item = parseTerm();
      if (item === null) return null;
      items.push(item);
    }
    if (items.length === 0) return { kind: "seq", items: [] };
    return items.length === 1 ? items[0]! : { kind: "seq", items };
  }

  function parseTerm(): RegexAst | null {
    const atom = parseAtom();
    if (atom === null) return null;
    const ch = source[pos];
    let min = 1;
    let max: number | null = 1;
    if (ch === "*") {
      pos++;
      if (source[pos] === "?") pos++;
      min = 0;
      max = null;
    } else if (ch === "+") {
      pos++;
      if (source[pos] === "?") pos++;
      min = 1;
      max = null;
    } else if (ch === "?") {
      pos++;
      if (source[pos] === "?") pos++;
      min = 0;
      max = 1;
    } else if (ch === "{") {
      const quantifier = /^\{(\d+)(?:,(\d*))?\}/.exec(source.slice(pos));
      if (!quantifier) return null;
      pos += quantifier[0].length;
      if (source[pos] === "?") pos++;
      min = Number(quantifier[1]);
      if (quantifier[2] === undefined) max = min;
      else if (quantifier[2] === "") max = null;
      else max = Number(quantifier[2]);
    }
    if (min === 1 && max === 1) return atom;
    return { kind: "repeat", node: atom, min, max };
  }

  function parseClass(): RegexAst | null {
    const start = pos;
    pos++; // "["
    if (source[pos] === "^") pos++;
    if (source[pos] === "]") pos++; // a leading "]" is a literal class char
    while (pos < source.length) {
      const c = source[pos]!;
      if (c === "\\") {
        pos += 2;
        continue;
      }
      if (c === "]") {
        pos++;
        const test = compileSymbol(source.slice(start, pos));
        return test ? { kind: "char", test } : null;
      }
      pos++;
    }
    return null;
  }

  function parseAtom(): RegexAst | null {
    if (pos >= source.length) return null;
    const ch = source[pos]!;
    if (ch === "\\") {
      const next = source[pos + 1];
      if (!next) return null;
      if (next === "b" || next === "B") return null;
      if (next === "k" || /[1-9]/.test(next)) return null;
      let end: number;
      if (next === "p" || next === "P") {
        if (source[pos + 2] !== "{") return null;
        const close = source.indexOf("}", pos + 3);
        if (close < 0) return null;
        end = close + 1;
      } else if (next === "u") {
        if (source[pos + 2] === "{") {
          const close = source.indexOf("}", pos + 3);
          if (close < 0) return null;
          end = close + 1;
        } else {
          end = pos + 6;
        }
      } else if (next === "x") {
        end = pos + 4;
      } else if (next === "c") {
        end = pos + 3;
      } else if ("dDwWsSnrtvf0".includes(next)) {
        end = pos + 2;
      } else {
        const cp = source.codePointAt(pos + 1);
        if (cp === undefined) return null;
        end = pos + 1 + (cp > 0xffff ? 2 : 1);
      }
      if (end > source.length) return null;
      const slice = source.slice(pos, end);
      const test = compileSymbol(slice);
      if (!test) return null;
      pos = end;
      return { kind: "char", test };
    }
    if (ch === "[") return parseClass();
    if (ch === "(") {
      if (source.startsWith("(?:", pos)) {
        pos += 3;
      } else if (
        source.startsWith("(?=", pos) ||
        source.startsWith("(?!", pos) ||
        source.startsWith("(?<=", pos) ||
        source.startsWith("(?<!", pos)
      ) {
        return null; // context-sensitive assertion
      } else if (source.startsWith("(?<", pos)) {
        const close = source.indexOf(">", pos + 3);
        if (close < 0) return null;
        pos = close + 1;
      } else if (source.startsWith("(?", pos)) {
        return null; // flags group or unsupported construct
      } else {
        pos++;
      }
      const inner = parseAlternation();
      if (inner === null) return null;
      if (source[pos] !== ")") return null;
      pos++;
      return inner;
    }
    if (ch === ".") {
      const test = compileSymbol(".");
      if (!test) return null;
      pos++;
      return { kind: "char", test };
    }
    if (ch === "^" || ch === "$") return null;
    if (ch === "|" || ch === ")" || ch === "*" || ch === "+" || ch === "?") {
      return null;
    }
    const cp = source.codePointAt(pos);
    if (cp === undefined) return null;
    const width = cp > 0xffff ? 2 : 1;
    const slice = source.slice(pos, pos + width);
    pos += width;
    if (width === 2 && !unicodeMode) {
      // Without /u an astral literal matches two UTF-16 code units.
      const high = slice[0]!;
      const low = slice[1]!;
      return {
        kind: "seq",
        items: [
          { kind: "char", test: (symbol) => symbol === high },
          { kind: "char", test: (symbol) => symbol === low },
        ],
      };
    }
    const test = compileSymbol(slice);
    if (!test) return null;
    return { kind: "char", test };
  }

  const ast = parseAlternation();
  if (ast === null) return null;
  if (pos !== source.length) return null;
  return { ast, unicodeMode };
}

/**
 * Compile the parsed AST into a small Thompson NFA and return a predicate
 * that answers "could some future input complete an anchored match from this
 * consumed prefix?". Unsupported regex constructs never reach this helper
 * (parseRegexAst returns null), so the caller keeps failing closed.
 */
function buildPartialMatcher(parsed: ParsedRegexAst): (input: string) => boolean {
  const eps: number[][] = [];
  const charEdges: Array<
    Array<{ to: number; test: (symbol: string) => boolean }>
  > = [];
  const newState = (): number => {
    eps.push([]);
    charEdges.push([]);
    return eps.length - 1;
  };
  const addEps = (from: number, to: number): void => {
    eps[from]!.push(to);
  };

  const build = (node: RegexAst): { start: number; end: number } => {
    switch (node.kind) {
      case "seq": {
        if (node.items.length === 0) {
          const state = newState();
          return { start: state, end: state };
        }
        let fragment = build(node.items[0]!);
        for (let i = 1; i < node.items.length; i++) {
          const next = build(node.items[i]!);
          addEps(fragment.end, next.start);
          fragment = { start: fragment.start, end: next.end };
        }
        return fragment;
      }
      case "alt": {
        const start = newState();
        const end = newState();
        for (const branch of node.branches) {
          const fragment = build(branch);
          addEps(start, fragment.start);
          addEps(fragment.end, end);
        }
        return { start, end };
      }
      case "char": {
        const start = newState();
        const end = newState();
        charEdges[start]!.push({ to: end, test: node.test });
        return { start, end };
      }
      case "repeat": {
        const start = newState();
        let cursor = start;
        for (let i = 0; i < node.min; i++) {
          const fragment = build(node.node);
          addEps(cursor, fragment.start);
          cursor = fragment.end;
        }
        if (node.max === null) {
          const fragment = build(node.node);
          const loopEnd = newState();
          addEps(cursor, fragment.start);
          addEps(cursor, loopEnd);
          addEps(fragment.end, fragment.start);
          addEps(fragment.end, loopEnd);
          return { start, end: loopEnd };
        }
        let end = cursor;
        const optionalCount = Math.max(0, node.max - node.min);
        for (let i = 0; i < optionalCount; i++) {
          const fragment = build(node.node);
          const join = newState();
          addEps(end, fragment.start);
          addEps(fragment.end, join);
          addEps(end, join);
          end = join;
        }
        return { start, end };
      }
    }
  };

  const root = build(parsed.ast);
  const closure = (initial: Iterable<number>): Set<number> => {
    const out = new Set<number>(initial);
    const stack = [...out];
    while (stack.length > 0) {
      const state = stack.pop()!;
      for (const next of eps[state]!) {
        if (!out.has(next)) {
          out.add(next);
          stack.push(next);
        }
      }
    }
    return out;
  };

  return (input: string): boolean => {
    const symbols = parsed.unicodeMode ? Array.from(input) : input.split("");
    let active = closure([root.start]);
    for (const symbol of symbols) {
      const next = new Set<number>();
      for (const state of active) {
        for (const edge of charEdges[state]!) {
          if (edge.test(symbol)) next.add(edge.to);
        }
      }
      active = closure(next);
      if (active.size === 0) return false;
    }
    return active.size > 0;
  };
}

function buildCustomProfile(pattern: ScanPattern): CustomProfile {
  const caseInsensitive = pattern.regex.flags.includes("i");
  const literalPrefix = extractLiteralPrefix(pattern.regex);
  const maxWidth = deriveMaxWidth(pattern.regex);
  const stickyFlags = pattern.regex.flags.replace(/[gy]/g, "") + "y";
  let sticky: RegExp | null = null;
  try {
    sticky = new RegExp(pattern.regex.source, stickyFlags);
  } catch {
    sticky = null;
  }
  const prefixSearch = literalPrefix
    ? new RegExp(
        escapeRegexLiteral(literalPrefix),
        caseInsensitive ? "gi" : "g",
      )
    : null;
  let canStillMatch: ((input: string) => boolean) | null = null;
  if (literalPrefix) {
    const parsed = parseRegexAst(pattern.regex);
    if (parsed) {
      try {
        canStillMatch = buildPartialMatcher(parsed);
      } catch {
        canStillMatch = null;
      }
    }
  }
  return {
    type: pattern.type,
    literalPrefix: literalPrefix && literalPrefix.length >= 2 ? literalPrefix : null,
    caseInsensitive,
    prefixSearch,
    sticky,
    maxWidth,
    failClosed: maxWidth === null && literalPrefix === null,
    canStillMatch,
  };
}

/**
 * Earliest literal-prefix occurrence whose sticky match is still unresolved.
 * Evaluates EVERY occurrence (not only the last): an earlier prefix that can
 * still grow into a complete match must be held too, otherwise a later prefix
 * would let maskChatSecrets emit the earlier fragment raw (CR-01).
 */
function firstUnresolvedPrefixIndex(
  profile: CustomProfile,
  buffer: string,
): number {
  const re = profile.prefixSearch;
  if (!re) return -1;
  re.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(buffer)) !== null) {
    const idx = match.index;
    if (isUnresolvedOccurrence(profile, buffer.slice(idx))) return idx;
    // CR-04: advance by ONE character, not past the whole match. Overlapping
    // occurrences of a self-overlapping literal prefix (e.g. "AKIA" inside
    // "AKIAKIA12:") must still be evaluated — otherwise the earlier dead
    // occurrence hides a later completable one and the fragment leaks raw.
    re.lastIndex = idx + 1;
  }
  return -1;
}

function partialPrefixStart(
  buffer: string,
  prefix: string,
  caseInsensitive: boolean,
): number {
  const maxK = Math.min(prefix.length - 1, buffer.length);
  for (let k = maxK; k >= 1; k--) {
    const tail = buffer.slice(buffer.length - k);
    const head = prefix.slice(0, k);
    const equal = caseInsensitive
      ? tail.toLowerCase() === head.toLowerCase()
      : tail === head;
    if (equal) return buffer.length - k;
  }
  return -1;
}

function isUnresolvedOccurrence(profile: CustomProfile, suffix: string): boolean {
  const re = profile.sticky;
  if (!re) return true;
  re.lastIndex = 0;
  let match: RegExpExecArray | null;
  try {
    match = re.exec(suffix);
  } catch {
    return true;
  }
  if (!match) {
    // WR-08: distinguish "still completable" from a provably dead candidate.
    // With no partial matcher (unsupported regex construct) fail closed.
    if (profile.canStillMatch) {
      try {
        return profile.canStillMatch(suffix);
      } catch {
        return true;
      }
    }
    return true;
  }
  if (match[0].length === 0) return true;
  // A match that stops before the end of the suffix is terminated by a
  // concrete character — future appends cannot extend it.
  return match[0].length >= suffix.length;
}

function customHoldStart(profile: CustomProfile, buffer: string): number {
  if (buffer.length === 0) return 0;
  if (profile.maxWidth !== null) {
    if (profile.maxWidth <= 0) return buffer.length;
    return Math.max(0, buffer.length - profile.maxWidth);
  }
  if (profile.literalPrefix) {
    let hold = buffer.length;
    const idx = firstUnresolvedPrefixIndex(profile, buffer);
    if (idx >= 0) {
      hold = Math.min(hold, idx);
    }
    const partial = partialPrefixStart(
      buffer,
      profile.literalPrefix,
      profile.caseInsensitive,
    );
    if (partial >= 0) hold = Math.min(hold, partial);
    return hold;
  }
  return 0; // Unbounded with no derivable safe start — fail closed.
}

// ─── Pattern-aware streaming scanner (D-09) ──────────────────────────────────

type ScannerDescriptor =
  | {
      kind: "builtin";
      pattern: ScanPattern;
      detector: (buffer: string) => number;
      matchRegex: RegExp;
    }
  | {
      kind: "custom";
      pattern: ScanPattern;
      profile: CustomProfile;
      matchRegex: RegExp;
    };

function buildMatchRegex(regex: RegExp): RegExp {
  return normalizeScanPatternRegex(regex);
}

export interface StreamingSecretScannerOptions {
  patterns: ScanPattern[];
  allowVault: boolean;
  reservedText?: string;
}

export interface StreamingSecretPushResult {
  safePrefix: string;
  remaining: string;
  matches: Array<{ type: string; length: number }>;
}

export interface StreamingSecretFlushResult {
  text: string;
  entries: ChatSecretEntry[];
  matches: Array<{ type: string; length: number }>;
}

export interface StreamingSecretScanner {
  push(chunk: string): StreamingSecretPushResult;
  flush(): StreamingSecretFlushResult;
  entries(): ChatSecretEntry[];
}

/**
 * Create a stateful per-message streaming scanner (D-09).
 *
 * One allocator is shared across every push and the final flush so numbering
 * stays continuous for the whole message. `push` returns a masked `safePrefix`
 * and the raw held-back `remaining` (the caller keeps it as the next buffer;
 * it is never emitted). Every active pattern is guarded by a holdback rule:
 * built-ins have explicit start/continuation detectors, bounded custom
 * patterns hold their derivable max width, custom patterns with a literal
 * prefix hold from its earliest unresolved occurrence, and unbounded custom
 * patterns with no derivable safe start fail closed by holding everything
 * until flush (logged once with the pattern type only).
 */
export function createStreamingSecretScanner(
  options: StreamingSecretScannerOptions,
): StreamingSecretScanner {
  const { allowVault } = options;
  // CR-06: normalize the active set once so every descriptor, the allocator
  // and both mask passes observe the same global/non-sticky regex semantics.
  const patterns = options.patterns.map((pattern) => ({
    ...pattern,
    regex: normalizeScanPatternRegex(pattern.regex),
  }));
  const allocator = createSecretAllocator({
    patterns,
    reservedText: options.reservedText ?? "",
  });
  const descriptors: ScannerDescriptor[] = patterns.map((pattern) => {
    const builtinInfo = getBuiltinSourceToType().get(pattern.regex.source);
    const builtinType =
      builtinInfo && hasCompatibleBuiltinFlags(pattern.regex, builtinInfo.flags)
        ? builtinInfo.type
        : undefined;
    const detector = builtinType
      ? BUILTIN_DETECTORS.get(builtinType)
      : undefined;
    if (builtinType && detector) {
      return {
        kind: "builtin",
        pattern,
        detector,
        matchRegex: buildMatchRegex(pattern.regex),
      };
    }
    return {
      kind: "custom",
      pattern,
      profile: buildCustomProfile(pattern),
      matchRegex: buildMatchRegex(pattern.regex),
    };
  });

  const loggedFailClosed = new Set<string>();
  // Built-in detectors rely on `\b` / lookbehind context from the surrounding
  // text. Keeping one trailing character un-emitted guarantees every later
  // safeChunk starts with its real predecessor, so a chunk boundary can never
  // fabricate a match at a phantom start-of-string boundary (WR-07).
  const hasBoundarySensitiveDetector = descriptors.some(
    (descriptor) => descriptor.kind === "builtin",
  );
  let buffer = "";
  // WR-14: trailing code point of already-emitted MASKED text, used as left
  // context so the next chunk's first characters keep their real predecessor
  // even when another descriptor cut `safeEnd` early inside the buffer.
  let leftContext = "";

  function collectMatchSpans(): Array<{ start: number; end: number }> {
    const spans: Array<{ start: number; end: number }> = [];
    for (const descriptor of descriptors) {
      const re = descriptor.matchRegex;
      re.lastIndex = 0;
      let match: RegExpExecArray | null;
      let guard = 0;
      while ((match = re.exec(buffer)) !== null) {
        if (match[0].length === 0) {
          re.lastIndex += 1;
          if (re.lastIndex > buffer.length) break;
          continue;
        }
        spans.push({ start: match.index, end: match.index + match[0].length });
        if (++guard > 100000) break;
      }
      re.lastIndex = 0;
    }
    return spans;
  }

  function computeSafeEnd(): number {
    if (buffer.length === 0) return 0;
    let safeEnd = buffer.length;

    for (const descriptor of descriptors) {
      let start: number;
      if (descriptor.kind === "builtin") {
        start = descriptor.detector(buffer);
      } else {
        if (
          descriptor.profile.failClosed &&
          !loggedFailClosed.has(descriptor.profile.type)
        ) {
          loggedFailClosed.add(descriptor.profile.type);
          logger.warn(
            "[chat-masking] unbounded custom pattern holds pending buffer until flush",
            { patternType: descriptor.profile.type },
          );
        }
        start = customHoldStart(descriptor.profile, buffer);
      }
      if (start < safeEnd) safeEnd = start;
    }

    // WR-07: keep one trailing code point as lookahead context when the
    // boundary is the buffer end. WR-14 is handled by the left-context window
    // in push/flush, which keeps the real predecessor of the next chunk's
    // first characters visible to the mask pass.
    if (
      hasBoundarySensitiveDetector &&
      buffer.length > 0 &&
      safeEnd >= buffer.length
    ) {
      safeEnd = backOneCodePoint(buffer, safeEnd);
    }

    // Complete-span protection and UTF-16 discipline must hold together:
    // - a complete private-key block is atomic: never let another detector's
    //   holdback cut inside it;
    // - never cut through a match that is already complete in the buffer
    //   (e.g. a context-blind digit-run holdback landing inside a terminated
    //   api_key);
    // - never split a surrogate pair at the boundary, and never let an
    //   unpaired high surrogate act as the lookahead terminator of a match
    //   ending at the boundary (WR-13).
    // UTF-16 back-offs move the boundary backward and can land inside a
    // complete span (CR-08), while pulling back to a span start can in turn
    // land on a surrogate boundary. Every adjustment only moves safeEnd
    // backward, so iterate to a fixed point.
    let completeSpans: Array<{ start: number; end: number }> | null = null;
    let previousEnd = -1;
    let guard = 0;
    while (safeEnd !== previousEnd && guard++ < 1000) {
      previousEnd = safeEnd;

      if (safeEnd > 0 && safeEnd < buffer.length) {
        const prevUnit = buffer.charCodeAt(safeEnd - 1);
        const nextUnit = buffer.charCodeAt(safeEnd);
        if (
          prevUnit >= 0xd800 &&
          prevUnit <= 0xdbff &&
          nextUnit >= 0xdc00 &&
          nextUnit <= 0xdfff
        ) {
          safeEnd -= 1;
        } else if (nextUnit >= 0xd800 && nextUnit <= 0xdbff) {
          // WR-13: an unpaired high surrogate could pair with the next chunk
          // into an astral code point (\p{L}), so it must not act as the
          // lookahead terminator of a match ending at the boundary. Hold the
          // preceding code point as real lookahead instead.
          const following =
            safeEnd + 1 < buffer.length ? buffer.charCodeAt(safeEnd + 1) : -1;
          if (!(following >= 0xdc00 && following <= 0xdfff)) {
            safeEnd = backOneCodePoint(buffer, safeEnd);
          }
        }
      } else if (safeEnd >= buffer.length && buffer.length > 0) {
        // A trailing lone high surrogate is held for the next chunk.
        const lastUnit = buffer.charCodeAt(buffer.length - 1);
        if (lastUnit >= 0xd800 && lastUnit <= 0xdbff) {
          safeEnd = buffer.length - 1;
        }
      }

      if (safeEnd > 0) {
        if (!completeSpans) {
          completeSpans = [
            ...findPrivateKeySpans(buffer),
            ...collectMatchSpans(),
          ];
        }
        let changed = true;
        let spanGuard = 0;
        while (changed && spanGuard++ < 1000) {
          changed = false;
          for (const span of completeSpans) {
            if (span.start < safeEnd && span.end > safeEnd) {
              let cut = span.start;
              // Pulling back to a span start must not split a surrogate pair.
              if (cut > 0 && cut < buffer.length) {
                const before = buffer.charCodeAt(cut - 1);
                const at = buffer.charCodeAt(cut);
                if (
                  before >= 0xd800 &&
                  before <= 0xdbff &&
                  at >= 0xdc00 &&
                  at <= 0xdfff
                ) {
                  cut -= 1;
                }
              }
              safeEnd = cut;
              changed = true;
            }
          }
        }
      }
    }

    return safeEnd;
  }

  /** First full code point of held text, used as WR-13 lookahead context. */
  function nextCodePointPrefix(text: string): string {
    if (text.length === 0) return "";
    const first = text.charCodeAt(0);
    if (first >= 0xd800 && first <= 0xdbff && text.length > 1) {
      const second = text.charCodeAt(1);
      if (second >= 0xdc00 && second <= 0xdfff) return text.slice(0, 2);
    }
    return text.slice(0, 1);
  }

  /** Last full code point of emitted masked text, used as WR-14 left context. */
  function trailingCodePoint(text: string): string {
    if (text.length === 0) return "";
    let start = text.length - 1;
    const unit = text.charCodeAt(start);
    if (unit >= 0xdc00 && unit <= 0xdfff && start > 0) {
      const prev = text.charCodeAt(start - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) start -= 1;
    }
    return text.slice(start);
  }

  /**
   * Mask `chunk` with WR-13 lookahead and WR-14 left-context windows; returns
   * only the masked emitted region.
   */
  function maskWithContext(
    chunk: string,
    lookahead: string,
  ): MaskChatSecretsResult {
    const left = leftContext;
    return maskChatSecretsWithPrefix(
      left + chunk + lookahead,
      left.length,
      left.length + chunk.length,
      patterns,
      allocator,
      { allowVault },
    );
  }

  function push(chunk: string): StreamingSecretPushResult {
    buffer += chunk;
    const safeEnd = computeSafeEnd();
    const safeChunk = buffer.slice(0, safeEnd);
    const remaining = buffer.slice(safeEnd);
    buffer = remaining;
    if (safeChunk.length === 0) {
      return { safePrefix: "", remaining, matches: [] };
    }
    // WR-13/WR-14: mask with the real surrounding context (one held code
    // point right, last emitted code point left) so boundary assertions see
    // actual neighbouring characters instead of phantom chunk boundaries
    // (a value that the full-text pass does not mask must stay raw).
    const lookahead = nextCodePointPrefix(remaining);
    const masked = maskWithContext(safeChunk, lookahead);
    if (masked.maskedText.length > 0) {
      leftContext = trailingCodePoint(masked.maskedText);
    }
    return {
      safePrefix: masked.maskedText,
      remaining,
      matches: masked.matches.map((match) => ({
        type: match.type,
        length: match.length,
      })),
    };
  }

  function flush(): StreamingSecretFlushResult {
    const raw = buffer;
    buffer = "";
    const matches: Array<{ type: string; length: number }> = [];
    const unclosed = findUnclosedPrivateKeyStart(raw);
    let text: string;
    if (unclosed >= 0) {
      const prefix = raw.slice(0, unclosed);
      const block = raw.slice(unclosed);
      const maskedPrefix = maskWithContext(prefix, "");
      for (const match of maskedPrefix.matches) {
        matches.push({ type: match.type, length: match.length });
      }
      matches.push({ type: "private_key", length: block.length });
      let replacement = "[REDACTED]";
      if (allowVault) {
        const allocation = allocator.next("private_key", block);
        if (allocation) replacement = allocation.placeholder;
      }
      text = maskedPrefix.maskedText + replacement;
    } else {
      const masked = maskWithContext(raw, "");
      for (const match of masked.matches) {
        matches.push({ type: match.type, length: match.length });
      }
      text = masked.maskedText;
    }
    return { text, entries: allocator.entries(), matches };
  }

  return {
    push,
    flush,
    entries: () => allocator.entries(),
  };
}
