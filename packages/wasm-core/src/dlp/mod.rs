// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! DLP PII scanning engine.
//!
//! Rust port of the server-side reference `packages/server/src/services/dlpFilter.ts`
//! (`DLP_PATTERNS` + `scanWithPatterns`). The compiled patterns are built once
//! with the linear-time `regex` crate (ReDoS-immune) and held in the engine.
//!
//! NOTE: the server-side DLP gate remains the authoritative enforcement point.
//! This WASM module is a client-side pre-filter only (privacy-first UX and
//! air-gap-friendly local scan); it must never be relied on as the sole
//! PII barrier.

pub mod patterns;

#[cfg(test)]
mod tests;

use serde::Serialize;

/// One PII match — mirrors the TS `DLPMatch` shape exactly
/// (`{ type, index, length, matchedText }`). Serialized to JS via
/// serde-wasm-bindgen with camelCase keys so the Task 4 parity test
/// compares field-for-field with the TS output.
///
/// `index` and `length` are UTF-16 CODE-UNIT offsets, exactly what JS
/// `RegExpExecArray.index` and `match[0].length` report (a char above
/// U+FFFF counts as 2). Internally the scan works on byte offsets; the
/// conversion happens at match construction.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DlpMatch {
    pub r#type: String,
    pub index: usize,
    pub length: usize,
    pub matched_text: String,
}

/// Number of UTF-16 code units in `s` — what JS `String#length` and
/// `RegExpExecArray.index` use (a char > U+FFFF encodes as a surrogate
/// pair and counts as 2).
fn utf16_len(s: &str) -> usize {
    s.chars().map(char::len_utf16).sum()
}

/// The DLP scanning engine. Compiled once, reused for every scan.
///
/// Exported to JS/WASM as `DlpEngine` via `#[wasm_bindgen]` in `lib.rs`.
pub struct DlpEngine {
    patterns: Vec<patterns::DlpPattern>,
}

impl DlpEngine {
    /// Compile all enabled built-in patterns (eu_phone stays disabled).
    pub fn new() -> Self {
        Self {
            patterns: patterns::enabled_patterns(),
        }
    }

    /// Scan `text` for PII. Returns every match across all enabled patterns,
    /// each reported against the ORIGINAL text (same as the TS reference,
    /// which runs `exec` per pattern over the pristine input). Matches are
    /// returned in pattern order, then by position — mirrors the TS loop.
    ///
    /// `index`/`length` are converted from byte offsets to UTF-16 code-unit
    /// offsets so they equal the JS `match.index` / `match[0].length` for
    /// any input, including non-ASCII text before the match.
    pub fn scan(&self, text: &str) -> Vec<DlpMatch> {
        let mut matches = Vec::new();
        for pattern in &self.patterns {
            let mut search_from = 0usize;
            while search_from <= text.len() {
                let Some(m) = pattern.regex.find_at(text, search_from) else {
                    break;
                };
                let (start, end) = (m.start(), m.end());
                let boundary_ok = match pattern.boundary {
                    Some(check) => check(text, start, end),
                    None => true,
                };
                if boundary_ok {
                    matches.push(DlpMatch {
                        r#type: pattern.r#type.to_string(),
                        // JS reports UTF-16 code-unit offsets, not bytes:
                        // convert byte offset -> code units in text[..start].
                        index: utf16_len(&text[..start]),
                        length: utf16_len(m.as_str()),
                        matched_text: m.as_str().to_string(),
                    });
                    // JS exec() resumes at lastIndex == end of the match.
                    search_from = if end > start { end } else { end + 1 };
                } else {
                    // Boundary rejected: the JS engine's look-around fails the
                    // whole match attempt starting at `start`, then retries
                    // one CHAR later — advance past the first char of the
                    // candidate (UTF-8 safe), NOT to `end`.
                    search_from = start + text[start..].chars().next().map_or(1, |c| c.len_utf8());
                }
            }
        }
        matches
    }

    /// Redact every match with the fixed `[REDACTED]` placeholder —
    /// identical replacement string to the TS `scanWithPatterns` default
    /// (`pattern.replacement ?? "[REDACTED]"`). Sequential per-pattern
    /// replacement mirroring the TS reference: each pattern pass replaces
    /// its matches (computed against the ORIGINAL text) on the already-
    /// mutated copy, so an earlier pattern's `[REDACTED]` can hide a
    /// later pattern's match — exactly like the JS `String.replace` loop.
    pub fn redact(&self, text: &str) -> String {
        // Mirror the TS reference exactly: each pattern pass runs its regex
        // over the CURRENT (already mutated) string with String.replace, so
        // offsets are computed against the live copy and never drift.
        let mut redacted = text.to_string();
        for pattern in &self.patterns {
            let mut out = String::with_capacity(redacted.len());
            let mut last = 0usize;
            let hay = redacted.as_str();
            let mut search_from = 0usize;
            while search_from <= hay.len() {
                let Some(m) = pattern.regex.find_at(hay, search_from) else {
                    break;
                };
                let (start, end) = (m.start(), m.end());
                let boundary_ok = match pattern.boundary {
                    Some(check) => check(hay, start, end),
                    None => true,
                };
                if boundary_ok {
                    out.push_str(&hay[last..start]);
                    out.push_str("[REDACTED]");
                    last = end;
                    search_from = if end > start { end } else { end + 1 };
                } else {
                    search_from = start
                        + hay[start..].chars().next().map_or(1, |c| c.len_utf8());
                }
            }
            out.push_str(&hay[last..]);
            redacted = out;
        }
        redacted
    }
}

impl Default for DlpEngine {
    fn default() -> Self {
        Self::new()
    }
}
