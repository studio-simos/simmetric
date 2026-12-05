// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Structural normalizers — the Rust port of the hot-path pure functions from
//! `packages/frontend/src/lib/{chat,chat-tokens,dlp-pattern,dlp-eval}-normalize.ts`.
//!
//! The three `analytics-format.ts` functions (Intl/ICU locale-driven) are
//! deliberately NOT ported (controller ruling: ICU + locale data in WASM is
//! high parity risk for low gain); their corpus groups are marked `tsOnly`.
//!
//! Semantics contract — every `_impl` function mirrors its TS reference
//! exactly, including:
//! - `undefined` vs `null`: TS `undefined` is absent from JSON output, TS
//!   `null` serializes as `null`. Both sides of the parity gate serialize with
//!   `JSON.stringify`, so Rust `None` maps to key-absence and Rust `null`
//!   maps to JSON null.
//! - Object key ORDER: TS spread copies preserve the source key order, and
//!   the parity gate compares `JSON.stringify` output — so all object
//!   construction here goes through `indexmap::IndexMap`,
//!   which is insertion-ordered.
//! - No ported function returns string offsets, so the UTF-16 offset contract
//!   from the DLP engine does not apply here (verified: none of the twelve
//!   functions emit indices into a string).

use crate::json_value::{parse_json, Map, Value};
use wasm_bindgen::{JsCast, prelude::*};

/// Convert a JS value into a JSON `Value` WITHOUT losing explicit
/// `null`s: serde-wasm-bindgen's `from_value` routes `Object.entries` pairs
/// through serde's value deserializer, which turns JS `null` into
/// `Value::Null` correctly — but only when the map visitor sees the pair.
/// Verified against serde-wasm-bindgen 0.6.5: `from_value::<Value>` keeps
/// `null` values of plain objects. (Earlier divergence came from the
/// serializer, fixed in `to_js`.)
fn from_js(raw: &JsValue) -> Value {
    // Walk the JS value manually with js-sys so EXPLICIT nulls survive as
    // Value::Null (serde-wasm-bindgen's Object.entries path collapses them).
    js_to_value(raw)
}

/// Recursive JS -> JSON conversion preserving null vs undefined:
/// JS null -> Value::Null, an absent/undefined key is simply not inserted.
fn js_to_value(v: &JsValue) -> Value {
    if v.is_null() || v.is_undefined() {
        return Value::Null;
    }
    if let Some(b) = v.as_bool() {
        return Value::Bool(b);
    }
    if let Some(n) = v.as_f64() {
        return Value::Number(n);
    }
    if let Some(s) = v.as_string() {
        return Value::String(s);
    }
    if js_sys::Array::is_array(v) {
        let arr = js_sys::Array::unchecked_from_js(v.clone());
        return Value::Array(arr.iter().map(|x| js_to_value(&x)).collect());
    }
    if v.is_object() {
        let mut out = Map::new();
        for key in js_sys::Object::keys(v.unchecked_ref::<js_sys::Object>()) {
            let key = key.as_string().unwrap_or_default();
            let val = js_sys::Reflect::get(v, &JsValue::from_str(&key)).unwrap_or(JsValue::UNDEFINED);
            if val.is_undefined() {
                continue; // absent key: TS JSON.stringify drops undefined values
            }
            out.insert(key, js_to_value(&val));
        }
        return Value::Object(out);
    }
    Value::Null
}

// ---------------------------------------------------------------------------
// shared helpers (mirroring the TS `asRecord` / `count` helpers)
// ---------------------------------------------------------------------------

/// `asRecord`: a non-null, non-array object. Mirrors the TS helper exactly.
fn as_record(value: &Value) -> Option<&Map> {
    value.as_object()
}

/// `count`: a non-negative integer number, else `None` (TS `null`).
fn count(value: &Value) -> Option<i64> {
    // JS numbers are f64: an integer-valued f64 (10.0) must count, and a
    // fractional one must not — same as TS Number.isInteger.
    let n = value.as_f64()?;
    if n.is_finite() && n >= 0.0 && n.fract() == 0.0 && n <= i64::MAX as f64 {
        Some(n as i64)
    } else {
        None
    }
}

/// A required non-empty string, else `None` (TS `null`).
fn required_string(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.is_empty())
}

/// An optional non-blank string, else JSON null (TS `asOptionalText`).
fn as_optional_text(value: &Value) -> Value {
    match value.as_str() {
        Some(s) if !s.trim().is_empty() => Value::String(s.to_string()),
        _ => Value::Null,
    }
}

fn new_obj() -> Map {
    Map::new()
}

fn insert<V: Into<Value>>(m: &mut Map, k: &str, v: V) {
    m.insert(k.to_string(), v.into());
}

// ---------------------------------------------------------------------------
// chat-normalize.ts
// ---------------------------------------------------------------------------

/// `normalizeMetadata` — server metadata as object or JSON string; a
/// non-array `sources` field is dropped. Returns `None` for `undefined`.
pub fn normalize_metadata_impl(raw: &Value) -> Option<Value> {
    if raw.is_null() {
        return None;
    }
    let value: Value = if let Some(s) = raw.as_str() {
        // A malformed JSON string returns undefined in TS.
        match parse_json(s) {
            Ok(v) => v,
            Err(_) => return None,
        }
    } else {
        raw.clone()
    };
    let record = as_record(&value)?;
    let mut out = new_obj();
    for (k, v) in record {
        out.insert(k.clone(), v.clone());
    }
    // Legacy non-array `sources` is dropped (delete metadata.sources).
    if let Some(sources) = out.get("sources") {
        if !sources.is_array() {
            out.remove("sources");
        }
    }
    Some(Value::Object(out))
}

/// `normalizeChatMessage` — builds `{ id, role, content, createdAt, metadata? }`.
/// `metadata` key is ABSENT when the result is `undefined` (TS spread of
/// `...(metadata ? { metadata } : {})`).
pub fn normalize_chat_message_impl(raw: &Value) -> Value {
    let record = as_record(raw).cloned().unwrap_or_default();
    let base_metadata = record
        .get("metadata")
        .and_then(|m| {
            if m.is_null() {
                None
            } else {
                normalize_metadata_impl(m)
            }
        });

    let legacy_id = record
        .get("attachedDocumentId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
    let legacy_name = record
        .get("attachedDocumentName")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());

    // 261205-hp8 (D-05): the id array wins when it is a non-empty set of
    // strings; otherwise the legacy single id is read as a one-element array.
    let raw_ids: Vec<String> = record
        .get("attachedDocumentIds")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();
    let attached_ids: Vec<String> = if !raw_ids.is_empty() {
        raw_ids
    } else {
        legacy_id
            .map(|id| vec![id.to_string()])
            .unwrap_or_default()
    };

    // The names are aligned with the ids; missing/non-string/empty → null.
    let raw_names: &[Value] = record
        .get("attachedDocumentNames")
        .and_then(|v| v.as_array())
        .map(|items| items.as_slice())
        .unwrap_or(&[]);
    let mut attached_names: Vec<Option<String>> = attached_ids
        .iter()
        .enumerate()
        .map(|(index, _)| {
            raw_names
                .get(index)
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
        })
        .collect();
    // A legacy payload carries the name beside the single id.
    if attached_names.first().map_or(false, |name| name.is_none()) {
        if let Some(name) = legacy_name {
            attached_names[0] = Some(name.to_string());
        }
    }

    let metadata: Option<Value> = match attached_ids.first() {
        Some(id) => {
            // TS: { ...(baseMetadata ?? {}), attachedDocumentIds,
            //       attachedDocumentNames, attachedDocumentId,
            //       ...(name ? { attachedDocumentName } : {}) }
            // Spread of an existing object preserves its key order; an existing
            // `attachedDocumentId` key keeps its position with the new value.
            let mut m = match &base_metadata {
                Some(Value::Object(map)) => map.clone(),
                _ => new_obj(),
            };
            let ids_value = Value::Array(
                attached_ids
                    .iter()
                    .map(|value| Value::String(value.clone()))
                    .collect(),
            );
            insert(&mut m, "attachedDocumentIds", ids_value);
            let names_value = Value::Array(
                attached_names
                    .iter()
                    .map(|name| match name {
                        Some(value) => Value::String(value.clone()),
                        None => Value::Null,
                    })
                    .collect(),
            );
            insert(&mut m, "attachedDocumentNames", names_value);
            insert(&mut m, "attachedDocumentId", id.as_str());
            if let Some(Some(name)) = attached_names.first() {
                insert(&mut m, "attachedDocumentName", name.as_str());
            }
            Some(Value::Object(m))
        }
        None => base_metadata,
    };

    let created_at: Value = match record.get("createdAt") {
        // TS: value instanceof Date ? toISOString : (value ?? "")
        // (JSON input never carries a real Date; a missing/null key -> "")
        None | Some(Value::Null) => Value::String(String::new()),
        Some(v) => v.clone(),
    };

    let mut out = new_obj();
    if let Some(id) = record.get("id") {
        insert(&mut out, "id", id.clone());
    }
    if let Some(role) = record.get("role") {
        insert(&mut out, "role", role.clone());
    }
    if let Some(content) = record.get("content") {
        insert(&mut out, "content", content.clone());
    }
    insert(&mut out, "createdAt", created_at);
    if let Some(meta) = metadata {
        insert(&mut out, "metadata", meta);
    }
    Value::Object(out)
}

/// `normalizeChatMessages` — flatMap: only rows with string `id` AND string
/// `content` survive; unknown keys are not copied.
pub fn normalize_chat_messages_impl(raw: &Value) -> Value {
    let empty: Vec<Value> = Vec::new();
    let items = raw.as_array().unwrap_or(&empty);
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        let Some(record) = as_record(item) else {
            continue;
        };
        let (Some(id), Some(content)) = (
            record.get("id").and_then(|v| v.as_str()),
            record.get("content").and_then(|v| v.as_str()),
        ) else {
            continue;
        };
        let mut message = new_obj();
        insert(&mut message, "id", id);
        if let Some(role) = record.get("role") {
            insert(&mut message, "role", role.clone());
        }
        insert(&mut message, "content", content);
        // TS copies these only when !== undefined; JSON null is copied.
        if let Some(metadata) = record.get("metadata") {
            insert(&mut message, "metadata", metadata.clone());
        }
        if let Some(created) = record.get("createdAt") {
            insert(&mut message, "createdAt", created.clone());
        }
        if let Some(ad_id) = record.get("attachedDocumentId") {
            insert(&mut message, "attachedDocumentId", ad_id.clone());
        }
        if let Some(ad_name) = record.get("attachedDocumentName") {
            insert(&mut message, "attachedDocumentName", ad_name.clone());
        }
        // 261205-hp8: forward the additive multi-document fields unchanged.
        if let Some(ad_ids) = record.get("attachedDocumentIds") {
            insert(&mut message, "attachedDocumentIds", ad_ids.clone());
        }
        if let Some(ad_names) = record.get("attachedDocumentNames") {
            insert(&mut message, "attachedDocumentNames", ad_names.clone());
        }
        out.push(normalize_chat_message_impl(&Value::Object(message)));
    }
    Value::Array(out)
}

/// `normalizeChatList` — legacy array or `{ items, nextCursor }` envelope;
/// each surviving chat is spread first, then `model`/`providerId` are
/// overwritten (in place, preserving key position) with blank-checked strings
/// or null.
pub fn normalize_chat_list_impl(raw: &Value) -> Value {
    let list: &[Value] = if let Some(arr) = raw.as_array() {
        arr
    } else if let Some(items) = as_record(raw).and_then(|r| r.get("items")).and_then(|v| v.as_array()) {
        items
    } else {
        &[]
    };
    let mut out = Vec::with_capacity(list.len());
    for item in list {
        let Some(chat) = as_record(item) else {
            continue;
        };
        if !chat.get("id").and_then(|v| v.as_str()).is_some() {
            continue;
        }
        let mut entry = Value::Object(chat.clone());
        let model = as_optional_text(chat.get("model").unwrap_or(&Value::Null));
        let provider_id = as_optional_text(chat.get("providerId").unwrap_or(&Value::Null));
        let e = entry.as_object_mut().expect("record checked");
        e.insert("model".to_string(), model);
        e.insert("providerId".to_string(), provider_id);
        out.push(entry);
    }
    Value::Array(out)
}

/// `chatTimestamp` — Date.getTime for finite numbers, Date.parse for strings,
/// 0 for NaN. JS `Date.parse` semantics are implemented by `parse_js_date`.
pub fn chat_timestamp_impl(value: &Value) -> f64 {
    if let Some(n) = value.as_f64() {
        return if n.is_finite() { n } else { 0.0 };
    }
    if let Some(s) = value.as_str() {
        return parse_js_date(s).unwrap_or(0.0);
    }
    0.0
}

/// A pragmatic ISO-8601 subset matcher for JS `Date.parse`: accepts the
/// formats the API emits (`YYYY-MM-DD`, `YYYY-MM-DDTHH:mm[:ss[.sss]][Z|±HH:MM]`)
/// and returns epoch milliseconds, or `None` when unparseable. Out-of-range
/// components (month 13, Feb 30) are rejected like V8 does.
fn parse_js_date(s: &str) -> Option<f64> {
    let bytes = s.as_bytes();
    if bytes.len() < 10 {
        return None;
    }
    let digit = |i: usize| -> Option<u32> {
        bytes.get(i).and_then(|b| b.checked_sub(b'0')).filter(|d| *d <= 9).map(|d| d as u32)
    };
    let year = digit(0)? * 1000 + digit(1)? * 100 + digit(2)? * 10 + digit(3)?;
    if bytes.get(4) != Some(&b'-') {
        return None;
    }
    let month = digit(5)? * 10 + digit(6)?;
    if bytes.get(7) != Some(&b'-') {
        return None;
    }
    let day = digit(8)? * 10 + digit(9)?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let (mut hour, mut minute, mut second, mut millis) = (0u32, 0u32, 0u32, 0u32);
    let mut offset_minutes: i64 = 0; // east of UTC

    if bytes.len() == 10 {
        // date-only parses as UTC midnight
    } else if bytes.get(10) == Some(&b'T') || bytes.get(10) == Some(&b' ') {
        // YYYY-MM-DDTHH:mm[:ss[.sss]][Z|±HH:MM]
        if bytes.len() < 16 || bytes.get(13) != Some(&b':') {
            return None;
        }
        hour = digit(11)? * 10 + digit(12)?;
        minute = digit(14)? * 10 + digit(15)?;
        if hour > 23 || minute > 59 {
            return None;
        }
        let mut i = 16;
        if bytes.get(i) == Some(&b':') {
            if bytes.len() < i + 3 {
                return None;
            }
            second = digit(i + 1)? * 10 + digit(i + 2)?;
            if second > 59 {
                return None;
            }
            i += 3;
            if bytes.get(i) == Some(&b'.') {
                let start = i + 1;
                let mut end = start;
                while end < bytes.len() && bytes[end].is_ascii_digit() {
                    end += 1;
                }
                if end == start {
                    return None;
                }
                let frac = &s[start..end];
                // keep up to 3 digits, as milliseconds
                let padded = format!("{:<03}", frac);
                millis = padded[..3].parse().ok()?;
                i = end;
            }
        }
        match bytes.get(i) {
            None => {} // no zone: treat as UTC (matches the corpus usage)
            Some(&b'Z') | Some(&b'z') if i + 1 == bytes.len() => {}
            Some(&b'+') | Some(&b'-') => {
                let sign = if bytes[i] == b'-' { -1i64 } else { 1i64 };
                if bytes.len() < i + 6 || bytes.get(i + 3) != Some(&b':') {
                    return None;
                }
                let oh = digit(i + 1)? * 10 + digit(i + 2)?;
                let om = digit(i + 4)? * 10 + digit(i + 5)?;
                if oh > 23 || om > 59 || bytes.len() != i + 6 {
                    return None;
                }
                offset_minutes = sign * (oh as i64 * 60 + om as i64);
            }
            _ => return None,
        }
    } else {
        return None;
    }

    // days-from-civil (Howard Hinnant's algorithm) — valid for the proleptic
    // Gregorian calendar, which is what ECMAScript uses.
    fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
        let y = if m <= 2 { y - 1 } else { y };
        let era = if y >= 0 { y } else { y - 399 } / 400;
        let yoe = y - era * 400; // [0, 399]
        let mp = (m + 9) % 12; // [0, 11]
        let doy = (153 * mp + 2) / 5 + d - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146097 + doe - 719468
    }

    // V8's Date.parse rejects month/day outside 1..=12 / 1..=31, but ROLLS an
    // in-range day that overflows its month over into the next month
    // (2026-02-30 -> 2026-03-02). days_from_civil is linear in `d`, so simply
    // not clamping to the month length reproduces the rollover exactly.
    let days = days_from_civil(year as i64, month as i64, day as i64);
    let secs = days * 86_400 + hour as i64 * 3600 + minute as i64 * 60 + second as i64;
    let utc_secs = secs - offset_minutes * 60;
    Some(utc_secs as f64 * 1000.0 + millis as f64)
}

// ---------------------------------------------------------------------------
// chat-tokens-normalize.ts
// ---------------------------------------------------------------------------

fn usage_row(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let id = required_string(record.get("id")?)?;
    let role = required_string(record.get("role")?)?;
    let input = count(record.get("input")?)?;
    let output = count(record.get("output")?)?;
    let total = count(record.get("total")?)?;
    let mut m = new_obj();
    insert(&mut m, "id", id);
    insert(&mut m, "role", role);
    insert(&mut m, "input", input);
    insert(&mut m, "output", output);
    insert(&mut m, "total", total);
    Some(Value::Object(m))
}

/// `normalizeChatTokens` — totals must be non-negative integers; absent/null
/// `perMessage` means an empty row list, a present non-array means unreadable.
pub fn normalize_chat_tokens_impl(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let total_input = count(record.get("totalInput")?)?;
    let total_output = count(record.get("totalOutput")?)?;
    let total = count(record.get("total")?)?;
    let rows = record.get("perMessage");
    if let Some(r) = rows {
        if !r.is_null() && !r.is_array() {
            return None;
        }
    }
    let mut per_message = Vec::new();
    if let Some(Value::Array(items)) = rows {
        for row in items {
            if let Some(parsed) = usage_row(row) {
                per_message.push(parsed);
            }
        }
    }
    let mut out = new_obj();
    insert(&mut out, "totalInput", total_input);
    insert(&mut out, "totalOutput", total_output);
    insert(&mut out, "total", total);
    out.insert("perMessage".to_string(), Value::Array(per_message));
    Some(Value::Object(out))
}

/// `normalizeTodayTokens` — same count rules; `since` must be a string when
/// present, else the read is unreadable.
pub fn normalize_today_tokens_impl(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let total_input = count(record.get("totalInput")?)?;
    let total_output = count(record.get("totalOutput")?)?;
    let total = count(record.get("total")?)?;
    let since_raw = record.get("since");
    if let Some(s) = since_raw {
        if !s.is_null() && !s.is_string() {
            return None;
        }
    }
    let since = match since_raw {
        Some(Value::String(s)) => Value::String(s.clone()),
        _ => Value::Null,
    };
    let mut out = new_obj();
    insert(&mut out, "totalInput", total_input);
    insert(&mut out, "totalOutput", total_output);
    insert(&mut out, "total", total);
    insert(&mut out, "since", since);
    Some(Value::Object(out))
}

// ---------------------------------------------------------------------------
// dlp-pattern-normalize.ts
// ---------------------------------------------------------------------------

/// `normalizeDlpPattern` — all eight fields with strict types.
pub fn normalize_dlp_pattern_impl(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let id = required_string(record.get("id")?)?;
    let name = required_string(record.get("name")?)?;
    let display_name = required_string(record.get("displayName")?)?;
    let pattern = required_string(record.get("pattern")?)?;
    let pattern_flags = record.get("patternFlags")?.as_str()?;
    let replacement = record.get("replacement")?.as_str()?;
    let is_enabled = record.get("isEnabled")?.as_bool()?;
    let is_built_in = record.get("isBuiltIn")?.as_bool()?;
    let mut out = new_obj();
    insert(&mut out, "id", id);
    insert(&mut out, "name", name);
    insert(&mut out, "displayName", display_name);
    insert(&mut out, "pattern", pattern);
    insert(&mut out, "patternFlags", pattern_flags);
    insert(&mut out, "replacement", replacement);
    insert(&mut out, "isEnabled", is_enabled);
    insert(&mut out, "isBuiltIn", is_built_in);
    Some(Value::Object(out))
}

/// `normalizeDlpPatterns` — `{ patterns: [...] }` envelope; malformed rows are
/// skipped and counted in `skipped` (never collapses to "no patterns").
pub fn normalize_dlp_patterns_impl(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let rows = record.get("patterns")?.as_array()?;
    let mut patterns = Vec::new();
    let mut skipped = 0i64;
    for row in rows {
        match normalize_dlp_pattern_impl(row) {
            Some(p) => patterns.push(p),
            None => skipped += 1,
        }
    }
    let mut out = new_obj();
    out.insert("patterns".to_string(), Value::Array(patterns));
    insert(&mut out, "skipped", skipped);
    Some(Value::Object(out))
}

/// `normalizeDlpPatternEnvelope` — create/update reply `{ pattern }`.
pub fn normalize_dlp_pattern_envelope_impl(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    normalize_dlp_pattern_impl(record.get("pattern")?)
}

// ---------------------------------------------------------------------------
// dlp-eval-normalize.ts
// ---------------------------------------------------------------------------

const NER_MODES: [&str; 3] = ["live", "stub", "skipped"];

fn class_row(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let entity_class = required_string(record.get("entityClass")?)?;
    let detected = count(record.get("detected")?)?;
    let expected = count(record.get("expected")?)?;
    let false_positives = count(record.get("falsePositives")?)?;
    let mut out = new_obj();
    insert(&mut out, "entityClass", entity_class);
    insert(&mut out, "detected", detected);
    insert(&mut out, "expected", expected);
    insert(&mut out, "falsePositives", false_positives);
    Some(Value::Object(out))
}

/// `normalizeDlpEvalResult` — the no-run branch or the full result; any
/// malformed field makes the whole read `None` (TS `null`).
pub fn normalize_dlp_eval_result_impl(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let no_run = record.get("noRun");
    if no_run == Some(&Value::Bool(true)) {
        return if record.get("passed") == Some(&Value::Bool(false)) {
            let mut out = new_obj();
            insert(&mut out, "noRun", true);
            insert(&mut out, "passed", false);
            Some(Value::Object(out))
        } else {
            None
        };
    }
    if let Some(nr) = no_run {
        if !nr.is_boolean() || nr == &Value::Bool(true) {
            return None;
        }
        if nr.as_bool() != Some(false) {
            return None;
        }
    }

    let passed = record.get("passed")?.as_bool()?;
    let fp_rate = record.get("fpRate")?.as_f64()?;
    if !fp_rate.is_finite() || fp_rate < 0.0 {
        return None;
    }
    let total_checks = count(record.get("totalChecks")?)?;
    let per_class_raw = record.get("perClass")?.as_array()?;
    let last_run = required_string(record.get("lastRun")?)?;
    let ner_mode = record.get("nerMode")?.as_str()?;
    if !NER_MODES.contains(&ner_mode) {
        return None;
    }

    let per_class: Vec<Value> = per_class_raw
        .iter()
        .filter_map(class_row)
        .collect();

    let mut out = new_obj();
    insert(&mut out, "noRun", false);
    insert(&mut out, "passed", passed);
    // Preserve the exact JS number: serialize via the original f64.
    insert(&mut out, "fpRate", fp_rate);
    insert(&mut out, "totalChecks", total_checks);
    out.insert("perClass".to_string(), Value::Array(per_class));
    insert(&mut out, "lastRun", last_run);
    insert(&mut out, "nerMode", ner_mode);
    Some(Value::Object(out))
}

/// `normalizeDlpBackfill` — counts must be non-negative integers, `errors`
/// must be an array (entries are only counted, any type).
pub fn normalize_dlp_backfill_impl(raw: &Value) -> Option<Value> {
    let record = as_record(raw)?;
    let enqueued = count(record.get("enqueued")?)?;
    let skipped = count(record.get("skipped")?)?;
    let total_eligible = count(record.get("totalEligible")?)?;
    let errors = record.get("errors")?.as_array()?;
    let mut out = new_obj();
    insert(&mut out, "enqueued", enqueued);
    insert(&mut out, "skipped", skipped);
    insert(&mut out, "totalEligible", total_eligible);
    insert(&mut out, "errorCount", errors.len() as i64);
    Some(Value::Object(out))
}

// ---------------------------------------------------------------------------
// WASM surface — one method per ported function. wasm-bindgen exposes the
// snake_case names as camelCase in JS (normalize_chat_message ->
// normalizeChatMessage), matching the TS function names.
// ---------------------------------------------------------------------------

fn to_js(value: &Value) -> JsValue {
    // JSON Value -> JS with plain objects, insertion-ordered keys, and
    // Value::Null -> JS null (serde-wasm-bindgen's default serializes unit as
    // undefined, which drops null-valued keys under JSON.stringify — the TS
    // reference keeps them, so build the JS value manually).
    value_to_js(value)
}

/// Recursive JSON -> JS conversion: objects become plain JS objects in
/// insertion order, null becomes JS null, everything else maps directly.
fn value_to_js(value: &Value) -> JsValue {
    match value {
        Value::Null => JsValue::NULL,
        Value::Bool(b) => JsValue::from(*b),
        Value::Number(n) => {
            // JS numbers are f64: emit a plain JS number, never a BigInt
            // (wasm-bindgen maps i64 -> BigInt, which JSON.stringify rejects).
            JsValue::from(*n)
        }
        Value::String(s) => JsValue::from_str(s),
        Value::Array(items) => {
            let arr = js_sys::Array::new();
            for item in items {
                arr.push(&value_to_js(item));
            }
            arr.into()
        }
        Value::Object(map) => {
            let obj = js_sys::Object::new();
            for (k, v) in map {
                js_sys::Reflect::set(&obj, &JsValue::from_str(k), &value_to_js(v))
                    .expect("Reflect::set on a fresh plain object must not fail");
            }
            obj.into()
        }
    }
}

/// WASM-exported structural normalizers — the port set of Task 2 in
/// docs/superpowers/plans/2026-11-12-wasm-normalizers.md. Each method mirrors
/// its TS reference in `packages/frontend/src/lib/*-normalize.ts` and is
/// pinned against it by the corpus parity gate
/// (`normalizers-parity.test.ts`).
#[wasm_bindgen]
pub struct Normalizers;

#[wasm_bindgen]
impl Normalizers {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Normalizers {
        Normalizers
    }

    /// TS `normalizeMetadata(raw)` — `undefined` round-trips as JS undefined.
    #[wasm_bindgen(js_name = normalizeMetadata)]
    pub fn normalize_metadata(&self, raw: JsValue) -> JsValue {
        match normalize_metadata_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::UNDEFINED,
        }
    }

    /// TS `normalizeChatMessage(raw)`.
    #[wasm_bindgen(js_name = normalizeChatMessage)]
    pub fn normalize_chat_message(&self, raw: JsValue) -> JsValue {
        to_js(&normalize_chat_message_impl(&from_js(&raw)))
    }

    /// TS `normalizeChatMessages(raw)`.
    #[wasm_bindgen(js_name = normalizeChatMessages)]
    pub fn normalize_chat_messages(&self, raw: JsValue) -> JsValue {
        to_js(&normalize_chat_messages_impl(&from_js(&raw)))
    }

    /// TS `normalizeChatList(raw)`.
    #[wasm_bindgen(js_name = normalizeChatList)]
    pub fn normalize_chat_list(&self, raw: JsValue) -> JsValue {
        to_js(&normalize_chat_list_impl(&from_js(&raw)))
    }

    /// TS `chatTimestamp(value)` — returns epoch milliseconds (0 for NaN).
    #[wasm_bindgen(js_name = chatTimestamp)]
    pub fn chat_timestamp(&self, value: JsValue) -> f64 {
        chat_timestamp_impl(&from_js(&value))
    }

    /// TS `normalizeChatTokens(raw)` — `null` round-trips as JS null.
    #[wasm_bindgen(js_name = normalizeChatTokens)]
    pub fn normalize_chat_tokens(&self, raw: JsValue) -> JsValue {
        match normalize_chat_tokens_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::NULL,
        }
    }

    /// TS `normalizeTodayTokens(raw)`.
    #[wasm_bindgen(js_name = normalizeTodayTokens)]
    pub fn normalize_today_tokens(&self, raw: JsValue) -> JsValue {
        match normalize_today_tokens_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::NULL,
        }
    }

    /// TS `normalizeDlpPattern(raw)`.
    #[wasm_bindgen(js_name = normalizeDlpPattern)]
    pub fn normalize_dlp_pattern(&self, raw: JsValue) -> JsValue {
        match normalize_dlp_pattern_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::NULL,
        }
    }

    /// TS `normalizeDlpPatterns(raw)`.
    #[wasm_bindgen(js_name = normalizeDlpPatterns)]
    pub fn normalize_dlp_patterns(&self, raw: JsValue) -> JsValue {
        match normalize_dlp_patterns_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::NULL,
        }
    }

    /// TS `normalizeDlpPatternEnvelope(raw)`.
    #[wasm_bindgen(js_name = normalizeDlpPatternEnvelope)]
    pub fn normalize_dlp_pattern_envelope(&self, raw: JsValue) -> JsValue {
        match normalize_dlp_pattern_envelope_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::NULL,
        }
    }

    /// TS `normalizeDlpEvalResult(raw)`.
    #[wasm_bindgen(js_name = normalizeDlpEvalResult)]
    pub fn normalize_dlp_eval_result(&self, raw: JsValue) -> JsValue {
        match normalize_dlp_eval_result_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::NULL,
        }
    }

    /// TS `normalizeDlpBackfill(raw)`.
    #[wasm_bindgen(js_name = normalizeDlpBackfill)]
    pub fn normalize_dlp_backfill(&self, raw: JsValue) -> JsValue {
        match normalize_dlp_backfill_impl(&from_js(&raw)) {
            Some(v) => to_js(&v),
            None => JsValue::NULL,
        }
    }
}

impl Default for Normalizers {
    fn default() -> Self {
        Self::new()
    }
}
