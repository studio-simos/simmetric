// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Per-pattern unit tests for the Rust DLP engine.
//!
//! Every expectation mirrors the TypeScript reference
//! `packages/server/src/services/dlpFilter.ts` (`DLP_PATTERNS` +
//! `scanWithPatterns`). The Task 4 CI parity test compares outputs exactly.

use super::{DlpEngine, DlpMatch};

fn types(engine: &DlpEngine, text: &str) -> Vec<DlpMatch> {
    engine.scan(text)
}

// ---------------------------------------------------------------- email

#[test]
fn email_simple_ascii() {
    let eng = DlpEngine::new();
    let text = "contatto: mario.rossi@example.it";
    let m = types(&eng, text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "email");
    assert_eq!(m[0].index, 10); // byte offset of 'm' in "mario.rossi@example.it"
    assert_eq!(m[0].length, 22);
    assert_eq!(m[0].matched_text, "mario.rossi@example.it");
}

#[test]
fn email_unicode_local_and_domain() {
    let eng = DlpEngine::new();
    // \p{L} covers accented letters: both local part and domain are Unicode.
    let text = "scrivi a andrè.müller@esempio.it subito";
    let m = types(&eng, text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "email");
    assert_eq!(m[0].matched_text, "andrè.müller@esempio.it");
    // index/length are UTF-16 code units (JS semantics): the ASCII prefix
    // "scrivi a " is 9 units; è/ü are BMP chars = 1 unit each.
    assert_eq!(m[0].index, 9);
    assert_eq!(m[0].length, "andrè.müller@esempio.it".chars().count());
}

#[test]
fn scan_offsets_are_utf16_code_units_accented_prefix() {
    let eng = DlpEngine::new();
    // "café " = c,a,f,é(1 UTF-16 unit but 2 bytes),space -> email starts at
    // code-unit index 5, byte index 6. JS would report 5.
    let text = "café mario.rossi@example.it";
    let m = types(&eng, text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "email");
    assert_eq!(m[0].index, 5); // UTF-16 units, NOT the byte offset 6
    assert_eq!(m[0].length, 22); // all-ASCII match: units == bytes == chars
    assert_eq!(m[0].matched_text, "mario.rossi@example.it");
}

#[test]
fn scan_offsets_are_utf16_code_units_emoji_prefix() {
    let eng = DlpEngine::new();
    // Each emoji is > U+FFFF -> a surrogate pair in JS, counting as 2 UTF-16
    // code units (but 4 bytes in UTF-8). Prefix "🎉🚀 ssn " = 2+2+1+3+1 = 9
    // units (13 bytes). The ssn match must start at index 9, matching JS.
    let text = "🎉🚀 ssn 123-45-6789!";
    let m = types(&eng, text);
    let s: Vec<_> = m.iter().filter(|x| x.r#type == "ssn").collect();
    assert_eq!(s.len(), 1);
    assert_eq!(s[0].index, 9); // UTF-16 code units; byte offset would be 13
    assert_eq!(s[0].length, 11);
    assert_eq!(s[0].matched_text, "123-45-6789");
}

#[test]
fn scan_offsets_utf16_match_after_mixed_nonascii_and_emoji() {
    let eng = DlpEngine::new();
    // Mixed prefix: "àè" (2 BMP chars, 2 units, 4 bytes) + "😀" (1 char > U+FFFF,
    // 2 units, 4 bytes) + " " -> code-unit offset of the email = 2+2+1 = 5,
    // byte offset = 4+4+1 = 9. The match length itself is ASCII-only here.
    let text = "àè😀 a@b.co";
    let m = types(&eng, text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "email");
    assert_eq!(m[0].index, 5);
    assert_eq!(m[0].length, 6);
    assert_eq!(m[0].matched_text, "a@b.co");
}

#[test]
fn scan_offsets_utf16_length_counts_surrogate_pairs_in_match() {
    let eng = DlpEngine::new();
    // private_key's [\s\S]*? can span an astral char: the emoji inside the
    // PEM body counts as 2 UTF-16 code units (1 char, 4 bytes), so JS
    // `match[0].length` = byte length - 2. Pin that exact value.
    let text = "-----BEGIN RSA PRIVATE KEY-----\n😀\n-----END RSA PRIVATE KEY-----";
    let m = types(&eng, text);
    let p: Vec<_> = m.iter().filter(|x| x.r#type == "private_key").collect();
    assert_eq!(p.len(), 1);
    assert_eq!(p[0].index, 0);
    // byte length of text minus (4 bytes - 2 units) for the emoji
    assert_eq!(p[0].length, text.len() - 2);
    assert_eq!(p[0].matched_text, text);
}

#[test]
fn scan_offsets_utf16_prefix_with_astral_char_before_match() {
    let eng = DlpEngine::new();
    // "😀 codice fiscale RSSMRA85M01H501Z": prefix "😀 codice fiscale " =
    // 2 (emoji) + 1 + 14 + 1 = 18 UTF-16 units (20 bytes).
    let text = "😀 codice fiscale RSSMRA85M01H501Z fine";
    let m = types(&eng, text);
    let c: Vec<_> = m.iter().filter(|x| x.r#type == "it_codice_fiscale").collect();
    assert_eq!(c.len(), 1);
    assert_eq!(c[0].index, 18); // UTF-16 units; byte offset would be 20
    assert_eq!(c[0].length, 16); // ASCII match: units == bytes
    assert_eq!(c[0].matched_text, "RSSMRA85M01H501Z");
}

#[test]
fn email_not_prefixed_or_suffixed_by_word_char() {
    let eng = DlpEngine::new();
    // JS lookbehind (?<![\p{L}\p{N}_]) / lookahead (?![\p{L}\p{N}_]):
    // when the candidate is glued to a word char on the outside, the greedy
    // local part / TLD already absorbed it, so the look-around PASSES and JS
    // matches the whole run — the Rust port must reproduce exactly that.
    let x: Vec<_> = types(&eng, "xuser@example.com")
        .into_iter()
        .filter(|m| m.r#type == "email")
        .collect();
    assert_eq!(x.len(), 1);
    assert_eq!(x[0].matched_text, "xuser@example.com");
    assert_eq!(x[0].index, 0);
    let y: Vec<_> = types(&eng, "user@example.comx")
        .into_iter()
        .filter(|m| m.r#type == "email")
        .collect();
    assert_eq!(y.len(), 1);
    assert_eq!(y[0].matched_text, "user@example.comx");
    // but a leading/trailing separator char (space) is fine
    assert_eq!(types(&eng, " user@example.com ").len(), 1);
}

#[test]
fn email_requires_tld_of_two_or_more_letters() {
    let eng = DlpEngine::new();
    assert!(types(&eng, "a@b.c").is_empty()); // TLD too short (1 char)
    assert_eq!(types(&eng, "a@b.co").len(), 1); // 2 letters OK
}

// ------------------------------------------------------------ credit_card

#[test]
fn credit_card_plain_16_digits() {
    let eng = DlpEngine::new();
    let text = "card 4111111111111111 ok";
    let m = types(&eng, text);
    let cc: Vec<_> = m.iter().filter(|x| x.r#type == "credit_card").collect();
    assert_eq!(cc.len(), 1);
    assert_eq!(cc[0].matched_text, "4111111111111111");
    assert_eq!(cc[0].index, 5);
    assert_eq!(cc[0].length, 16);
}

#[test]
fn credit_card_with_dashes_and_spaces() {
    let eng = DlpEngine::new();
    let text = "4111-1111-1111-1111";
    let m = types(&eng, text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "credit_card");
    assert_eq!(m[0].matched_text, text);
    assert_eq!(m[0].length, 19);
}

#[test]
fn credit_card_too_few_digits_no_match() {
    let eng = DlpEngine::new();
    // 12 digits is below the {13,16} minimum
    assert!(types(&eng, "411111111111").is_empty());
}

#[test]
fn credit_card_boundary_word_char_no_match() {
    let eng = DlpEngine::new();
    // JS lookbehind/lookahead reject a match glued to a letter/digit/underscore
    assert!(types(&eng, "x4111111111111111").is_empty());
    assert!(types(&eng, "4111111111111111x").is_empty());
}

// ----------------------------------------------------------------- api_key

#[test]
fn api_key_matches_sk_prefix() {
    let eng = DlpEngine::new();
    let key = format!("sk-{}", "aB3".repeat(11)); // 33 chars after sk-
    let text = format!(" leaked {key} here");
    let m = types(&eng, &text);
    let k: Vec<_> = m.iter().filter(|x| x.r#type == "api_key").collect();
    assert_eq!(k.len(), 1);
    assert_eq!(k[0].matched_text, key);
    assert_eq!(k[0].index, text.find(&key).unwrap());
    assert_eq!(k[0].length, key.len());
}

#[test]
fn api_key_too_short_no_match() {
    let eng = DlpEngine::new();
    // 31 chars after sk- is below the {32,} minimum
    let key = format!("sk-{}", "a".repeat(31));
    assert!(types(&eng, &key).is_empty());
}

// -------------------------------------------------------------------- ssn

#[test]
fn ssn_matches_us_format() {
    let eng = DlpEngine::new();
    let text = "ssn: 123-45-6789!";
    let m = types(&eng, text);
    let s: Vec<_> = m.iter().filter(|x| x.r#type == "ssn").collect();
    assert_eq!(s.len(), 1);
    assert_eq!(s[0].matched_text, "123-45-6789");
    assert_eq!(s[0].index, 5);
    assert_eq!(s[0].length, 11);
}

#[test]
fn ssn_glued_to_digits_no_match() {
    let eng = DlpEngine::new();
    // \b between digit and digit is absent -> no match
    assert!(types(&eng, "9123-45-67899").is_empty());
}

// ---------------------------------------------------------------- aws_key

#[test]
fn aws_key_matches_akia() {
    let eng = DlpEngine::new();
    let key = "AKIAIOSFODNN7EXAMPLE";
    let text = format!("key={key}!");
    let m = types(&eng, &text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "aws_key");
    assert_eq!(m[0].matched_text, key);
    assert_eq!(m[0].index, 4);
    assert_eq!(m[0].length, 20);
}

// ------------------------------------------------------------ private_key

#[test]
fn private_key_matches_pem_block() {
    let eng = DlpEngine::new();
    let text = "-----BEGIN RSA PRIVATE KEY-----\nMIIBog==\n-----END RSA PRIVATE KEY-----";
    let m = types(&eng, &text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "private_key");
    assert_eq!(m[0].matched_text, text);
    assert_eq!(m[0].index, 0);
    assert_eq!(m[0].length, text.len());
}

#[test]
fn private_key_openssh_variant_matches() {
    let eng = DlpEngine::new();
    let text = "-----BEGIN OPENSSH PRIVATE KEY-----abc-----END OPENSSH PRIVATE KEY-----";
    let m = types(&eng, text);
    assert_eq!(m.len(), 1);
    assert_eq!(m[0].r#type, "private_key");
}

// ------------------------------------------------------------ it_vat_iva

#[test]
fn it_vat_iva_label_anchored_match() {
    let eng = DlpEngine::new();
    let text = "P.IVA: 12345678901 fattura";
    let m = types(&eng, text);
    let v: Vec<_> = m.iter().filter(|x| x.r#type == "it_vat_iva").collect();
    assert_eq!(v.len(), 1);
    assert_eq!(v[0].matched_text, "P.IVA: 12345678901");
    assert_eq!(v[0].index, 0);
    assert_eq!(v[0].length, 18);
}

#[test]
fn it_vat_iva_partita_iva_and_it_prefix() {
    let eng = DlpEngine::new();
    assert_eq!(types(&eng, "Partita IVA IT01234567890").len(), 1);
    assert_eq!(types(&eng, "P.IVA 01234567890").len(), 1);
}

#[test]
fn it_vat_iva_case_sensitive_label_matches_reference() {
    let eng = DlpEngine::new();
    // The TS parity reference (dlpFilter.ts:87 literal and prisma/seed.ts
    // patternFlags) is `gu` — case-SENSITIVE. Lowercase/mixed-case labels
    // must NOT match; only the exact uppercase forms do.
    assert!(types(&eng, "p.iva 12345678901").is_empty());
    assert!(types(&eng, "P.iva 12345678901").is_empty());
    assert!(types(&eng, "partita iva 12345678901").is_empty());
    assert_eq!(types(&eng, "P.IVA 12345678901").len(), 1);
    assert_eq!(types(&eng, "P.IVA: 12345678901").len(), 1);
    assert_eq!(types(&eng, "Partita IVA 12345678901").len(), 1);
}

#[test]
fn it_vat_iva_bare_11_digits_no_match() {
    let eng = DlpEngine::new();
    // label-anchored: a bare 11-digit invoice id must NOT match
    assert!(types(&eng, "invoice 12345678901").is_empty());
}

// ------------------------------------------------------ it_codice_fiscale

#[test]
fn it_codice_fiscale_matches_canonical_form() {
    let eng = DlpEngine::new();
    let cf = "RSSMRA85M01H501Z";
    let text = format!("cf: {cf}.");
    let m = types(&eng, &text);
    let c: Vec<_> = m.iter().filter(|x| x.r#type == "it_codice_fiscale").collect();
    assert_eq!(c.len(), 1);
    assert_eq!(c[0].matched_text, cf);
    assert_eq!(c[0].index, 4);
    assert_eq!(c[0].length, 16);
}

#[test]
fn it_codice_fiscale_lowercase_no_match() {
    let eng = DlpEngine::new();
    assert!(types(&eng, "rssmra85m01h501z").is_empty());
}

// -------------------------------------------------------------------- iban

#[test]
fn iban_compact_match() {
    let eng = DlpEngine::new();
    let iban = "IT60X0542811101000000123456";
    let text = format!("IBAN {iban} per bonifico");
    let m = types(&eng, &text);
    let i: Vec<_> = m.iter().filter(|x| x.r#type == "iban").collect();
    assert_eq!(i.len(), 1);
    assert_eq!(i[0].matched_text, iban);
    assert_eq!(i[0].index, 5);
    assert_eq!(i[0].length, 27);
}

#[test]
fn iban_grouped_with_spaces_match() {
    let eng = DlpEngine::new();
    let iban = "DE89 3704 0044 0532 0130 00";
    let m = types(&eng, &iban);
    let ib: Vec<_> = m.iter().filter(|x| x.r#type == "iban").collect();
    assert_eq!(ib.len(), 1);
    assert_eq!(ib[0].matched_text, iban);
    assert_eq!(ib[0].index, 0);
    assert_eq!(ib[0].length, iban.len());
}

#[test]
fn iban_lowercase_no_match() {
    let eng = DlpEngine::new();
    assert!(types(&eng, "it60x0542811101000000123456").is_empty());
}

#[test]
fn iban_too_short_no_match() {
    let eng = DlpEngine::new();
    // total length below 15 chars
    assert!(types(&eng, "IT60X05428111").is_empty());
}

// --------------------------------------------------------------- eu_phone
// Seeded DISABLED in the DB and in the TS fallback (enabled: false) —
// the engine must skip it entirely.

#[test]
fn eu_phone_disabled_by_default() {
    let eng = DlpEngine::new();
    assert!(types(&eng, "tel 02 1234 5678").is_empty());
    assert!(types(&eng, "+39 333 1234567").is_empty());
}

// ------------------------------------------------------------------ redact

#[test]
fn redact_replaces_matches_with_placeholder() {
    let eng = DlpEngine::new();
    let text = "email mario.rossi@example.it e ssn 123-45-6789";
    assert_eq!(
        eng.redact(text),
        "email [REDACTED] e ssn [REDACTED]"
    );
}

#[test]
fn redact_no_match_returns_original() {
    let eng = DlpEngine::new();
    let text = "nessun dato sensibile qui";
    assert_eq!(eng.redact(text), text);
}

#[test]
fn scan_no_pii_returns_empty() {
    let eng = DlpEngine::new();
    assert!(types(&eng, "ciao mondo, come stai?").is_empty());
}
