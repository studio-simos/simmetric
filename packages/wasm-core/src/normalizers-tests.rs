// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Unit tests for the normalizer port set. They mirror the TS parity corpus
//! (`fixtures/normalizers-corpus.json`) against the pure `serde_json::Value`
//! implementations in `normalizers.rs`.

use crate::json_value::{parse_json, Map, Value};

use crate::normalizers;

fn obj(pairs: Vec<(&str, Value)>) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert(k.to_string(), v);
    }
    Value::Object(m)
}

/// Render a Value as a JSON string (integer-valued f64 renders without a dot).
fn render(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => {
            if n.fract() == 0.0 && n.abs() < 1e15 {
                format!("{}", *n as i64)
            } else {
                format!("{}", n)
            }
        }
        Value::String(s) => format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\"")),
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(render).collect();
            format!("[{}]", inner.join(","))
        }
        Value::Object(m) => {
            let inner: Vec<String> = m
                .iter()
                .map(|(k, v)| format!("\"{}\":{}", k.replace('"', "\\\""), render(v)))
                .collect();
            format!("{{{}}}", inner.join(","))
        }
    }
}

/// Minimal `json!`-style builder for the tests: parses a JSON literal.
/// Build a test Value from a JSON literal via a const string.
/// Build a test Value from a JSON string literal (use json_str! for composed
/// text). All test inputs are written as single string literals so the JSON
/// text is exact.
macro_rules! json {
    ($lit:literal) => {{
        // A bare Rust literal that is not valid JSON text is a JSON string.
        match $crate::json_value::parse_json($lit) {
            Ok(v) => v,
            Err(_) => $crate::json_value::Value::String($lit.to_string()),
        }
    }};
}

/// Parse a &str (e.g. built at runtime) as JSON.
macro_rules! json_str {
    ($e:expr) => {
        $crate::json_value::parse_json($e).expect("test JSON must parse")
    };
}

mod metadata {
    use super::*;

    #[test]
    fn null_is_none() {
        assert_eq!(normalizers::normalize_metadata_impl(&Value::Null), None);
    }

    #[test]
    fn parses_json_string() {
        let out = normalizers::normalize_metadata_impl(&json!("\"{\\\"modelUsed\\\":\\\"m1\\\",\\\"sources\\\":[]}\""))
            .expect("parsed");
        assert_eq!(out, obj(vec![("modelUsed", json!("m1")), ("sources", json!("[]"))]));
    }

    #[test]
    fn malformed_json_string_is_none() {
        assert_eq!(normalizers::normalize_metadata_impl(&json!("{not json")), None);
    }

    #[test]
    fn non_record_json_string_is_none() {
        assert_eq!(normalizers::normalize_metadata_impl(&json!("[1,2]")), None);
        assert_eq!(normalizers::normalize_metadata_impl(&json!("42")), None);
        assert_eq!(normalizers::normalize_metadata_impl(&json!("null")), None);
    }

    #[test]
    fn object_passes_through() {
        let input = json!("{ \"modelUsed\": \"m2\" }");
        let out = normalizers::normalize_metadata_impl(&input).expect("record");
        assert_eq!(out, input);
    }

    #[test]
    fn non_array_sources_dropped() {
        let out = normalizers::normalize_metadata_impl(&json!("{ \"modelUsed\": \"m3\", \"sources\": \"junk\" }"))
            .expect("record");
        assert_eq!(out, obj(vec![("modelUsed", json!("m3"))]));
    }

    #[test]
    fn array_sources_kept_and_key_order_preserved() {
        let out = normalizers::normalize_metadata_impl(&json!("{ \"sources\": [1, \"a\"], \"a\": 1 }"))
            .expect("record");
        assert_eq!(
            render(&out),
            "{\"sources\":[1,\"a\"],\"a\":1}"
        );
    }
}

mod chat_message {
    use super::*;

    #[test]
    fn json_metadata_and_iso_created_at() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m1\", \"role\": \"assistant\", \"content\": \"Ciao\", \"metadata\": \"{\\\"modelUsed\\\":\\\"m1\\\"}\", \"createdAt\": \"2026-11-03T10:00:00.000Z\", }"));
        assert_eq!(
            out,
            obj(vec![
                ("id", json!("m1")),
                ("role", json!("assistant")),
                ("content", json!("Ciao")),
                ("createdAt", json!("2026-11-03T10:00:00.000Z")),
                ("metadata", json!("{\"modelUsed\":\"m1\"}")),
            ])
        );
    }

    #[test]
    fn missing_metadata_and_created_at() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m2\", \"role\": \"user\", \"content\": \"x\", }"));
        // createdAt "" and NO metadata key (undefined is dropped by JSON).
        assert_eq!(
            render(&out),
            "{\"id\":\"m2\",\"role\":\"user\",\"content\":\"x\",\"createdAt\":\"\"}"
        );
    }

    #[test]
    fn attachment_fields_mapped_into_metadata() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m1\", \"role\": \"user\", \"content\": \"c\", \"attachedDocumentId\": \"d1\", \"attachedDocumentName\": \"Manuale.pdf\", \"createdAt\": \"2026-11-03T10:00:00Z\", }"));
        assert_eq!(
            out.get("metadata"),
            Some(&json!("{ \"attachedDocumentIds\": [\"d1\"], \"attachedDocumentNames\": [\"Manuale.pdf\"], \"attachedDocumentId\": \"d1\", \"attachedDocumentName\": \"Manuale.pdf\" }"))
        );
    }

    #[test]
    fn non_string_or_empty_attachment_ignored() {
        for raw in [
            json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"attachedDocumentId\": 123 }"),
            json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"attachedDocumentId\": \"\" }"),
            json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"attachedDocumentId\": null }"),
        ] {
            let out = normalizers::normalize_chat_message_impl(&raw);
            assert!(out.get("metadata").is_none(), "raw value");
        }
    }

    #[test]
    fn attachment_without_name_gets_id_only() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"attachedDocumentId\": \"d1\", }"));
        assert_eq!(
            out.get("metadata"),
            Some(&json!("{ \"attachedDocumentIds\": [\"d1\"], \"attachedDocumentNames\": [null], \"attachedDocumentId\": \"d1\" }"))
        );
    }

    #[test]
    fn attachment_overwrites_existing_metadata_key_in_place() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"metadata\": { \"attachedDocumentId\": \"old\", \"keep\": 1 }, \"attachedDocumentId\": \"d3\", \"attachedDocumentName\": \"\", }"));
        // indexmap-style: existing key keeps its position, empty name omitted.
        assert_eq!(
            render(out.get("metadata").unwrap()),
            "{\"attachedDocumentId\":\"d3\",\"keep\":1,\"attachedDocumentIds\":[\"d3\"],\"attachedDocumentNames\":[null]}"
        );
    }

    #[test]
    fn numeric_and_null_created_at() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"createdAt\": 1700000000000, }"));
        assert_eq!(out.get("createdAt"), Some(&json!("1700000000000")));
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"createdAt\": null, }"));
        assert_eq!(out.get("createdAt"), Some(&json!("")));
    }

    #[test]
    fn malformed_metadata_string_means_no_metadata_key() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"id\": \"m\", \"role\": \"user\", \"content\": \"c\", \"metadata\": \"{bad\", }"));
        assert_eq!(
            render(&out),
            "{\"id\":\"m\",\"role\":\"user\",\"content\":\"c\",\"createdAt\":\"\"}"
        );
    }

    #[test]
    fn missing_id_key_is_omitted_from_output() {
        let out = normalizers::normalize_chat_message_impl(&json!("{ \"role\": \"user\", \"content\": \"c\", }"));
        assert_eq!(
            render(&out),
            "{\"role\":\"user\",\"content\":\"c\",\"createdAt\":\"\"}"
        );
    }
}

mod chat_messages {
    use super::*;

    #[test]
    fn filters_to_string_id_and_content() {
        let out = normalizers::normalize_chat_messages_impl(&json!("[ { \"id\": 1, \"content\": \"x\" }, { \"id\": \"ok\", \"content\": \"y\" }, { \"content\": \"no id\" }, { \"id\": \"noContent\" }, null, \"str\", 42, ]"));
        let arr = out.as_array().expect("array");
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0].get("id"), Some(&json!("ok")));
    }

    #[test]
    fn full_row_with_attachment_and_metadata_string() {
        let out = normalizers::normalize_chat_messages_impl(&json!("[{ \"id\": \"m\", \"content\": \"c\", \"metadata\": \"{\\\"k\\\":1}\", \"createdAt\": \"2026-01-01T00:00:00.000Z\", \"attachedDocumentId\": \"d\", \"attachedDocumentName\": \"n.pdf\", }]"));
        let msg = &out.as_array().unwrap()[0];
        assert_eq!(
            msg.get("metadata"),
            Some(&json!("{ \"k\": 1, \"attachedDocumentIds\": [\"d\"], \"attachedDocumentNames\": [\"n.pdf\"], \"attachedDocumentId\": \"d\", \"attachedDocumentName\": \"n.pdf\" }"))
        );
    }

    #[test]
    fn empty_and_unknown_keys() {
        assert_eq!(
            normalizers::normalize_chat_messages_impl(&json!("[]")),
            json!("[]")
        );
        let out = normalizers::normalize_chat_messages_impl(&json!("[ { \"id\": \"a\", \"content\": \"c\", \"extra\": \"dropped\" }, ]"));
        let msg = &out.as_array().unwrap()[0];
        assert!(msg.get("extra").is_none());
        // explicit nulls behave like the TS `!== undefined` copies
        let out = normalizers::normalize_chat_messages_impl(&json!("[ { \"id\": \"a\", \"content\": \"c\", \"metadata\": null, \"createdAt\": null, \"attachedDocumentId\": null }, ]"));
        assert_eq!(
            render(&out),
            "[{\"id\":\"a\",\"content\":\"c\",\"createdAt\":\"\"}]"
        );
    }
}

mod chat_list {
    use super::*;

    #[test]
    fn legacy_array_gets_null_model_fields() {
        let out = normalizers::normalize_chat_list_impl(&json!("[{ \"id\": \"c1\", \"name\": \"A\" }]"));
        assert_eq!(
            out,
            json!("[{ \"id\": \"c1\", \"name\": \"A\", \"model\": null, \"providerId\": null }]")
        );
    }

    #[test]
    fn paginated_envelope_and_blank_strings() {
        let out = normalizers::normalize_chat_list_impl(&json!("{ \"items\": [{ \"id\": \"c2\" }], \"nextCursor\": null }"));
        assert_eq!(out, json!("[{ \"id\": \"c2\", \"model\": null, \"providerId\": null }]"));
        let out = normalizers::normalize_chat_list_impl(&json!("[ { \"id\": 5 }, { \"id\": \"ok\", \"model\": \" \", \"providerId\": \"\" }, ]"));
        assert_eq!(out, json!("[{ \"id\": \"ok\", \"model\": null, \"providerId\": null }]"));
    }

    #[test]
    fn junk_inputs_are_empty_lists() {
        for raw in [Value::Null, json!("{ \"other\": 1 }"), json!("{ \"items\": \"x\" }"), json!("s")] {
            assert_eq!(normalizers::normalize_chat_list_impl(&raw), json!("[]"), "raw value");
        }
    }

    #[test]
    fn extra_keys_spread_first_then_model_overwritten_in_place() {
        let out = normalizers::normalize_chat_list_impl(&json!("[ { \"id\": \"c\", \"model\": \"m\", \"extra\": 1, \"providerId\": \"p\" }, ]"));
        assert_eq!(
            render(&out),
            "[{\"id\":\"c\",\"model\":\"m\",\"extra\":1,\"providerId\":\"p\"}]"
        );
        let out = normalizers::normalize_chat_list_impl(&json!("[{ \"id\": \"c\", \"model\": 42 }]"));
        assert_eq!(out, json!("[{ \"id\": \"c\", \"model\": null, \"providerId\": null }]"));
    }
}

mod timestamp {
    use super::*;

    #[test]
    fn iso_variants() {
        assert_eq!(
            normalizers::chat_timestamp_impl(&json!("2026-11-03T10:00:00.000Z")),
            1_793_700_000_000.0
        );
        // date-only is UTC midnight
        assert_eq!(
            normalizers::chat_timestamp_impl(&json!("2026-11-03")),
            1_793_664_000_000.0
        );
        // offsets
        assert_eq!(
            normalizers::chat_timestamp_impl(&json!("2026-11-03T10:00:00+02:00")),
            1_793_692_800_000.0
        );
        assert_eq!(
            normalizers::chat_timestamp_impl(&json!("2026-11-03T10:00:00-05:00")),
            1_793_718_000_000.0
        );
        assert_eq!(
            normalizers::chat_timestamp_impl(&json!("2026-11-03T10:00:00.500Z")),
            1_793_700_000_500.0
        );
        // hours/minutes/seconds without seconds field
        assert_eq!(
            normalizers::chat_timestamp_impl(&json!("2026-11-03T10:00Z")),
            1_793_700_000_000.0
        );
        // V8 rolls an over-range DAY over into the next month (Feb 30 -> Mar 2)
        assert_eq!(
            normalizers::chat_timestamp_impl(&json!("2026-02-30")),
            1_772_409_600_000.0
        );
    }

    #[test]
    fn numbers_and_invalid() {
        assert_eq!(normalizers::chat_timestamp_impl(&json!("1000")), 1000.0);
        assert_eq!(normalizers::chat_timestamp_impl(&json!("0")), 0.0);
        assert_eq!(normalizers::chat_timestamp_impl(&json!("-5")), -5.0);
        for raw in [
            json!("not a date"),
            json!(""),
            json!("2026-13-01T00:00:00Z"),
            json!("2026-00-10"),
            json!("2026-11-00"),
            json!("2026-11-32"),
            json!("2026-11-03T25:00:00Z"),
            json!("2026-11-03T10:61:00Z"),
            json!("2026-11-03T10:00:61Z"),
            json!("2026-11-03T10:00:00+25:00"),
            json!("\"20261103\""),
        ] {
            assert_eq!(normalizers::chat_timestamp_impl(&raw), 0.0, "raw value");
        }
    }
}

mod tokens {
    use super::*;

    #[test]
    fn chat_tokens_full_and_malformed_rows() {
        let out = normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": 10, \"totalOutput\": 5, \"total\": 15, \"perMessage\": [{ \"id\": \"r1\", \"role\": \"user\", \"input\": 10, \"output\": 0, \"total\": 10 }], }"))
        .expect("read");
        assert_eq!(
            out,
            json!("{ \"totalInput\": 10, \"totalOutput\": 5, \"total\": 15, \"perMessage\": [{ \"id\": \"r1\", \"role\": \"user\", \"input\": 10, \"output\": 0, \"total\": 10 }], }")
        );
        let out = normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3, \"perMessage\": [ { \"id\": \"\", \"role\": \"r\", \"input\": 1, \"output\": 1, \"total\": 2 }, { \"id\": \"ok\", \"role\": \"r\", \"input\": 0, \"output\": 0, \"total\": 0 }, null, { \"id\": \"x\" }, ], }"))
        .expect("read");
        assert_eq!(
            out.get("perMessage"),
            Some(&json!("[{ \"id\": \"ok\", \"role\": \"r\", \"input\": 0, \"output\": 0, \"total\": 0 }]"))
        );
    }

    #[test]
    fn chat_tokens_null_cases() {
        assert_eq!(normalizers::normalize_chat_tokens_impl(&Value::Null), None);
        assert_eq!(normalizers::normalize_chat_tokens_impl(&json!("[]")), None);
        assert_eq!(
            normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": -1, \"totalOutput\": 0, \"total\": 0 }")),
            None
        );
        assert_eq!(
            normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": 1.5, \"totalOutput\": 0, \"total\": 0 }")),
            None
        );
        assert_eq!(
            normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": \"10\", \"totalOutput\": 0, \"total\": 0 }")),
            None
        );
        assert_eq!(
            normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3, \"perMessage\": \"x\" }")),
            None
        );
        // absent / null perMessage -> empty rows
        let out = normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": 0, \"totalOutput\": 0, \"total\": 0 }")).unwrap();
        assert_eq!(out.get("perMessage"), Some(&json!("[]")));
        let out = normalizers::normalize_chat_tokens_impl(&json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3, \"perMessage\": null }")).unwrap();
        assert_eq!(out.get("perMessage"), Some(&json!("[]")));
    }

    #[test]
    fn today_tokens() {
        let out = normalizers::normalize_today_tokens_impl(&json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3, \"since\": \"2026-11-12T00:00:00.000Z\", }"))
        .expect("read");
        assert_eq!(
            out,
            json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3, \"since\": \"2026-11-12T00:00:00.000Z\" }")
        );
        let out = normalizers::normalize_today_tokens_impl(&json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3 }")).unwrap();
        assert_eq!(out.get("since"), Some(&Value::Null));
        let out = normalizers::normalize_today_tokens_impl(&json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3, \"since\": \"\" }")).unwrap();
        assert_eq!(out.get("since"), Some(&json!("")));
        assert_eq!(
            normalizers::normalize_today_tokens_impl(&json!("{ \"totalInput\": 1, \"totalOutput\": 2, \"total\": 3, \"since\": 42 }")),
            None
        );
        assert_eq!(normalizers::normalize_today_tokens_impl(&Value::Null), None);
    }
}

mod dlp_patterns {
    use super::*;

    fn row(id: &str) -> Value {
        obj(vec![
            ("id", Value::String(id.to_string())),
            ("name", json!("n")),
            ("displayName", json!("D")),
            ("pattern", json!("x")),
            ("patternFlags", json!("g")),
            ("replacement", json!("r")),
            ("isEnabled", Value::Bool(true)),
            ("isBuiltIn", Value::Bool(true)),
        ])
    }

    #[test]
    fn pattern_valid_and_invalid() {
        let out = normalizers::normalize_dlp_pattern_impl(&row("p")).expect("row");
        assert_eq!(
            render(&out),
            "{\"id\":\"p\",\"name\":\"n\",\"displayName\":\"D\",\"pattern\":\"x\",\"patternFlags\":\"g\",\"replacement\":\"r\",\"isEnabled\":true,\"isBuiltIn\":true}"
        );
        assert_eq!(normalizers::normalize_dlp_pattern_impl(&Value::Null), None);
        assert_eq!(normalizers::normalize_dlp_pattern_impl(&json!("[]")), None);
        assert_eq!(normalizers::normalize_dlp_pattern_impl(&json!("s")), None);
        // empty required strings
        let mut bad = row("p");
        bad.as_object_mut().unwrap().insert("id".into(), json!(""));
        assert_eq!(normalizers::normalize_dlp_pattern_impl(&bad), None);
        // wrong types
        let mut bad = row("p");
        bad.as_object_mut().unwrap().insert("isEnabled".into(), json!("yes"));
        assert_eq!(normalizers::normalize_dlp_pattern_impl(&bad), None);
        let mut bad = row("p");
        bad.as_object_mut().unwrap().insert("patternFlags".into(), json!("5"));
        assert_eq!(normalizers::normalize_dlp_pattern_impl(&bad), None);
        // missing keys
        assert_eq!(normalizers::normalize_dlp_pattern_impl(&json!("{ \"id\": \"p\" }")), None);
        // empty flags/replacement allowed, extra dropped
        let mut ok = row("p");
        let m = ok.as_object_mut().unwrap();
        m.insert("patternFlags".into(), json!(""));
        m.insert("replacement".into(), json!(""));
        m.insert("extra".into(), json!("dropped"));
        let out = normalizers::normalize_dlp_pattern_impl(&ok).expect("row");
        assert!(out.get("patternFlags") == Some(&json!("")));
        assert!(out.get("extra").is_none());
    }

    #[test]
    fn patterns_envelope_counts_skipped() {
        let out = normalizers::normalize_dlp_patterns_impl(&obj(vec![
            ("patterns", Value::Array(vec![row("p1"), json!("{ \"bad\": true }"), row("p2")])),
            ("extra", json!("1")),
        ]))
        .expect("read");
        assert_eq!(out.get("skipped"), Some(&json!("1")));
        assert_eq!(out.get("patterns").unwrap().as_array().unwrap().len(), 2);
        assert_eq!(normalizers::normalize_dlp_patterns_impl(&json!("{ \"other\": 1 }")), None);
        assert_eq!(normalizers::normalize_dlp_patterns_impl(&json!("{ \"patterns\": \"x\" }")), None);
        assert_eq!(normalizers::normalize_dlp_patterns_impl(&Value::Null), None);
        let out = normalizers::normalize_dlp_patterns_impl(&json!("{ \"patterns\": [null, 42, \"s\", []] }")).unwrap();
        assert_eq!(out, json!("{ \"patterns\": [], \"skipped\": 4 }"));
        // server-sent skipped is recomputed, not trusted
        let out = normalizers::normalize_dlp_patterns_impl(&obj(vec![
            ("patterns", Value::Array(vec![row("p")])),
            ("skipped", json!("99")),
        ])).unwrap();
        assert_eq!(out.get("skipped"), Some(&json!("0")));
    }

    #[test]
    fn envelope_unwraps_pattern_key() {
        let out = normalizers::normalize_dlp_pattern_envelope_impl(&obj(vec![("pattern", row("p"))])).expect("row");
        assert_eq!(out.get("id"), Some(&json!("p")));
        assert_eq!(normalizers::normalize_dlp_pattern_envelope_impl(&json!("{ \"pattern\": { \"bad\": 1 } }")), None);
        assert_eq!(normalizers::normalize_dlp_pattern_envelope_impl(&json!("{ \"other\": 1 }")), None);
        assert_eq!(normalizers::normalize_dlp_pattern_envelope_impl(&Value::Null), None);
        assert_eq!(normalizers::normalize_dlp_pattern_envelope_impl(&json!("x")), None);
        assert_eq!(normalizers::normalize_dlp_pattern_envelope_impl(&Value::Array(vec![row("p")])), None);
    }
}

mod dlp_eval {
    use super::*;

    fn full() -> Value {
        json!("{ \"noRun\": false, \"passed\": true, \"fpRate\": 0.012, \"totalChecks\": 120, \"perClass\": [{ \"entityClass\": \"GOV_ID\", \"detected\": 40, \"expected\": 40, \"falsePositives\": 0 }], \"lastRun\": \"2026-11-04T09:00:00.000Z\", \"nerMode\": \"stub\", }")
    }

    #[test]
    fn no_run_branch() {
        assert_eq!(
            normalizers::normalize_dlp_eval_result_impl(&json!("{ \"noRun\": true, \"passed\": false }")),
            Some(json!("{ \"noRun\": true, \"passed\": false }"))
        );
        assert_eq!(
            normalizers::normalize_dlp_eval_result_impl(&json!("{ \"noRun\": true, \"passed\": true }")),
            None
        );
        assert_eq!(normalizers::normalize_dlp_eval_result_impl(&json!("{ \"noRun\": 1 }")), None);
    }

    #[test]
    fn full_result_and_absent_no_run() {
        assert_eq!(
            normalizers::normalize_dlp_eval_result_impl(&full()),
            Some(full())
        );
        let mut without = full();
        without.as_object_mut().unwrap().remove("noRun");
        let out = normalizers::normalize_dlp_eval_result_impl(&without).expect("read");
        assert_eq!(out.get("noRun"), Some(&json!("false")));
    }

    #[test]
    fn invalid_results_are_none() {
        for key in ["passed", "fpRate", "totalChecks", "perClass", "lastRun", "nerMode"] {
            let mut bad = full();
            let m = bad.as_object_mut().unwrap();
            match key {
                "passed" => { m.insert("passed".into(), json!("yes")); }
                "fpRate" => { m.insert("fpRate".into(), json!("-0.1")); }
                "totalChecks" => { m.insert("totalChecks".into(), json!("1.5")); }
                "perClass" => { m.insert("perClass".into(), json!("x")); }
                "lastRun" => { m.insert("lastRun".into(), json!("")); }
                _ => { m.insert("nerMode".into(), json!("magic")); }
            }
            assert_eq!(normalizers::normalize_dlp_eval_result_impl(&bad), None, "key={key}");
        }
        assert_eq!(normalizers::normalize_dlp_eval_result_impl(&Value::Null), None);
    }

    #[test]
    fn malformed_per_class_rows_skipped() {
        let mut raw = full();
        raw.as_object_mut().unwrap().insert(
            "perClass".into(),
            json!("[ { \"entityClass\": \"\", \"detected\": 1, \"expected\": 1, \"falsePositives\": 0 }, null, { \"entityClass\": \"OK\", \"detected\": 1, \"expected\": 1, \"falsePositives\": 0 }, ]"),
        );
        let out = normalizers::normalize_dlp_eval_result_impl(&raw).expect("read");
        assert_eq!(
            out.get("perClass"),
            Some(&json!("[{ \"entityClass\": \"OK\", \"detected\": 1, \"expected\": 1, \"falsePositives\": 0 }]"))
        );
    }

    #[test]
    fn backfill() {
        assert_eq!(
            normalizers::normalize_dlp_backfill_impl(&json!("{ \"enqueued\": 3, \"skipped\": 1, \"totalEligible\": 4, \"errors\": [\"x\", 7], }")),
            Some(json!("{ \"enqueued\": 3, \"skipped\": 1, \"totalEligible\": 4, \"errorCount\": 2 }"))
        );
        assert_eq!(
            normalizers::normalize_dlp_backfill_impl(&json!("{ \"enqueued\": -1, \"skipped\": 0, \"totalEligible\": 0, \"errors\": [] }")),
            None
        );
        assert_eq!(
            normalizers::normalize_dlp_backfill_impl(&json!("{ \"enqueued\": 1, \"skipped\": 0, \"totalEligible\": 1, \"errors\": \"x\" }")),
            None
        );
        assert_eq!(normalizers::normalize_dlp_backfill_impl(&json!("{}")), None);
        assert_eq!(normalizers::normalize_dlp_backfill_impl(&Value::Null), None);
    }
}
