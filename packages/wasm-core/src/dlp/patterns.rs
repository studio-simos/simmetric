// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Built-in DLP PII patterns — 1:1 port of `DLP_PATTERNS` in
//! `packages/server/src/services/dlpFilter.ts`.
//!
//! All patterns are compiled with the Rust `regex` crate, which is
//! linear-time (DFA-based automata) and therefore immune to ReDoS,
//! unlike JavaScript's backtracking RegExp engine. Patterns are compiled
//! once at engine construction and reused for every scan.
//!
//! ## Translation notes (JS RegExp -> Rust regex)
//!
//! The `regex` crate does NOT support look-around assertions
//! (`(?<!...)`, `(?![...])`, `\b`). Each JS pattern was decomposed into:
//!   1. a core regex without the zero-width look-around, and
//!   2. an explicit boundary check in Rust applied to every candidate match
//!      against the ORIGINAL text (semantically identical to the JS
//!      look-around, which also inspects the original input).
//!
//! JS flags:
//!  - `u` (Unicode)  -> Rust regexes are Unicode-aware by default;
//!    `\p{L}` / `\p{N}` work as-is.
//!  - `g` (global)  -> we iterate `captures_iter` / `find_iter` over all
//!    non-overlapping matches, same as a JS `while (re.exec(...))` loop.
//!  - word boundaries: JS `\b` is defined over ASCII `[A-Za-z0-9_]`.
//!    Where the TS source uses `\b`, the Rust port uses ASCII-only classes
//!    (`(?-u:\b)`) so behavior is byte-for-byte identical.
//!
//! ## Disabled patterns
//!
//! `eu_phone` is seeded DISABLED in the DB and in the TS fallback
//! (`enabled: false`) because of a high false-positive risk; the engine
//! mirrors that and never scans with it.

use regex::Regex;

/// One built-in DLP pattern: a compiled core regex, its PII type label,
/// and an optional boundary predicate implementing the JS look-around.
pub struct DlpPattern {
    pub r#type: &'static str,
    pub regex: Regex,
    /// Optional boundary check applied to a candidate match span
    /// `(start, end)` within the original text. Returns true if the match
    /// is accepted (JS look-around satisfied).
    pub boundary: Option<fn(&str, usize, usize) -> bool>,
}

/// JS `(?<![\p{L}\p{N}_]) ... (?![\p{L}\p{N}_])` around a match.
fn unicode_word_boundary(text: &str, start: usize, end: usize) -> bool {
    let before_ok = match text[..start].chars().next_back() {
        None => true,
        Some(c) => !(c.is_alphabetic() || c.is_numeric() || c == '_'),
    };
    let after_ok = match text[end..].chars().next() {
        None => true,
        Some(c) => !(c.is_alphabetic() || c.is_numeric() || c == '_'),
    };
    before_ok && after_ok
}

/// JS ASCII `\b` before and after a match (\b is ASCII-only in JS with `u`).
fn ascii_word_boundary(text: &str, start: usize, end: usize) -> bool {
    fn is_word_byte(b: u8) -> bool {
        b.is_ascii_alphanumeric() || b == b'_'
    }
    let before_ok = match start {
        0 => true,
        _ => !is_word_byte(text.as_bytes()[start - 1]),
    };
    let after_ok = match end {
        e if e == text.len() => true,
        _ => !is_word_byte(text.as_bytes()[end]),
    };
    before_ok && after_ok
}

/// All built-in patterns, in the same order as the TS `DLP_PATTERNS` array.
/// `eu_phone` is included for parity of the pattern SET but flagged disabled.
pub fn builtin_patterns() -> Vec<DlpPattern> {
    vec![
        DlpPattern {
            r#type: "email",
            // /(?<![\p{L}\p{N}_])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}(?![\p{L}\p{N}_])/gu
            // Greedy local part; the JS look-around is enforced as an explicit
            // boundary check (`unicode_word_boundary`) with start+1 re-scan on
            // rejection — the same retry semantics as the JS engine.
            regex: Regex::new(
                r"[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}",
            )
            .expect("email pattern must compile"),
            boundary: Some(unicode_word_boundary),
        },
        DlpPattern {
            r#type: "credit_card",
            // /(?<![\p{L}\p{N}_])(?:\p{N}[ -]*?){13,16}(?![\p{L}\p{N}_])/gu
            // JS lazy `[ -]*?` with {13,16} repetitions: each digit may be
            // followed by any run of spaces/dashes, lazily (so a trailing
            // separator is NOT consumed). Rust regex has no lazy `*?` for
            // this shape inside a counted group, so the faithful port is
            // `\p{N}` followed by 12..15 groups of `(?:[ -]*\p{N})` — the
            // separator run belongs to the PRECEDING digit, never trailing.
            regex: Regex::new(r"(?:\p{N}(?:[ -]*\p{N}){12,15})")
                .expect("credit_card pattern must compile"),
            boundary: Some(unicode_word_boundary),
        },
        DlpPattern {
            r#type: "api_key",
            // /\b(sk-[a-zA-Z0-9]{32,})\b/g
            regex: Regex::new(r"sk-[a-zA-Z0-9]{32,}").expect("api_key pattern must compile"),
            boundary: Some(ascii_word_boundary),
        },
        DlpPattern {
            r#type: "ssn",
            // /\b\d{3}-\d{2}-\d{4}\b/g  — \d is ASCII-only in JS with `u` flag.
            regex: Regex::new(r"[0-9]{3}-[0-9]{2}-[0-9]{4}").expect("ssn pattern must compile"),
            boundary: Some(ascii_word_boundary),
        },
        DlpPattern {
            r#type: "aws_key",
            // /\b(AKIA[0-9A-Z]{16})\b/g
            regex: Regex::new(r"AKIA[0-9A-Z]{16}").expect("aws_key pattern must compile"),
            boundary: Some(ascii_word_boundary),
        },
        DlpPattern {
            r#type: "private_key",
            // /-----BEGIN (RSA|EC|DSA|OPENSSH) PRIVATE KEY-----[\s\S]*?-----END ...-----/g
            // No word boundaries in the JS source; [\s\S] == (?s:.) in Rust.
            regex: Regex::new(
                r"-----BEGIN (?:RSA|EC|DSA|OPENSSH) PRIVATE KEY-----(?s:.)*?-----END (?:RSA|EC|DSA|OPENSSH) PRIVATE KEY-----",
            )
            .expect("private_key pattern must compile"),
            boundary: None,
        },
        DlpPattern {
            r#type: "it_vat_iva",
            // /\b(?:P\.\s?IVA\.?|Partita\s+IVA)[:\s]*(?:IT)?\s?([0-9]{11})\b/gu
            // The TS reference literal (dlpFilter.ts:87) and the DB seed
            // (prisma/seed.ts:1127-1128) both use flags `gu` — CASE-SENSITIVE.
            // No `(?i)`: the Rust port must match the reference exactly, so
            // "p.iva 12345678901" (lowercase label) must NOT match.
            regex: Regex::new(
                r"(?:P\.\s?IVA\.?|Partita\s+IVA)[:\s]*(?:IT)?\s?[0-9]{11}",
            )
            .expect("it_vat_iva pattern must compile"),
            // JS \b at start/end -> ASCII boundary check.
            boundary: Some(ascii_word_boundary),
        },
        DlpPattern {
            r#type: "it_codice_fiscale",
            // /\b[A-Z]{6}\d{2}[A-Z]\d{2}[A-Z]\d{3}[A-Z]\b/gu — \d ASCII-only.
            regex: Regex::new(r"[A-Z]{6}[0-9]{2}[A-Z][0-9]{2}[A-Z][0-9]{3}[A-Z]")
                .expect("it_codice_fiscale pattern must compile"),
            boundary: Some(ascii_word_boundary),
        },
        DlpPattern {
            r#type: "iban",
            // /\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?)\b/gu
            // The TS source groups the spaced form as (?: [A-Z0-9]{4}){2,7}.
            // Rust `regex` rejects a counted group nested inside another
            // counted group ("multiple repeat"), so the spaced branch is
            // compiled as 2 mandatory groups + up to 5 optional ones —
            // semantically identical to {2,7}, still linear-time.
            regex: Regex::new(
                r"[A-Z]{2}[0-9]{2}(?:[A-Z0-9]{11,30}| [A-Z0-9]{4} [A-Z0-9]{4}(?: [A-Z0-9]{4})?(?: [A-Z0-9]{4})?(?: [A-Z0-9]{4})?(?: [A-Z0-9]{4})?(?: [A-Z0-9]{4})?(?: [A-Z0-9]{1,4})?)",
            )
            .expect("iban pattern must compile"),
            boundary: Some(ascii_word_boundary),
        },
        DlpPattern {
            r#type: "eu_phone",
            // DISABLED (mirrors `enabled: false` in the TS fallback and the
            // isEnabled=false DB seed) — the engine never scans with it.
            regex: Regex::new(r"(?:\+39|39)?[\s.-]?[0-9]{3}[\s.-]?[0-9]{3,4}[\s.-]?[0-9]{4}")
                .expect("eu_phone pattern must compile"),
            boundary: Some(ascii_word_boundary),
        },
    ]
}

/// PII types that are enabled — mirrors filtering out `enabled: false`
/// entries in the TS `scanContent` / DB-down fallback.
pub fn enabled_patterns() -> Vec<DlpPattern> {
    builtin_patterns()
        .into_iter()
        .filter(|p| p.r#type != "eu_phone")
        .collect()
}
