// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Unit tests for the RRF core — the Rust mirror of the exported TS reference
//! functions `rrfFuse` / `rrfFuseWorkspaces` in
//! `packages/server/src/services/hybridSearchService.ts` (WASM RRF plan
//! Task 1). They deliberately pin the drift-sensitive corners:
//!
//! - exact scores `1/(k + rank + 1)` (the ARRAY INDEX is the rank)
//! - source flag accumulation vector/fts → `both`
//! - duplicate chunkIds across legs/workspaces (create-once fields)
//! - documentName/chunkText first-non-empty fill from the FTS leg
//! - per-workspace corpus-size normalization, `|| 1` guard for
//!   missing / 0 / NaN sizes
//! - sourceWorkspaceId = first workspace that produced the chunk
//! - archive-only and both-only workspace sources fall back to `fts`
//! - D-05 deterministic tiebreaker: score DESC, documentId ASC (UTF-16 code
//!   units, like JS `<`), chunkIndex ASC, stable for full ties.

use crate::rrf::{self, FusedItem, RankedItem, WorkspaceRankedItem};

fn item(id: &str, document_id: &str, document_name: Option<&str>, chunk_text: &str) -> RankedItem {
    RankedItem {
        id: id.to_string(),
        document_id: document_id.to_string(),
        document_name: document_name.map(str::to_string),
        chunk_text: chunk_text.to_string(),
    }
}

fn ws_item(
    id: &str,
    document_id: &str,
    document_name: Option<&str>,
    chunk_text: &str,
    source: &str,
) -> WorkspaceRankedItem {
    WorkspaceRankedItem {
        item: item(id, document_id, document_name, chunk_text),
        source: source.to_string(),
    }
}

/// Exact RRF contribution for a 0-based array rank.
fn s(rank: usize, k: u32) -> f64 {
    1.0 / (k as f64 + rank as f64 + 1.0)
}

fn ids(fused: &[FusedItem]) -> Vec<&str> {
    fused.iter().map(|f| f.chunk_id.as_str()).collect()
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-15,
        "expected {expected:.17}, got {actual:.17}"
    );
}

const K: u32 = 60;

mod fuse {
    use super::*;

    #[test]
    fn empty_legs_are_empty() {
        assert!(rrf::fuse(&[], &[], K).is_empty());
    }

    #[test]
    fn vector_only_uses_array_rank_and_keeps_fields() {
        let out = rrf::fuse(
            &[
                item("doc-a-0", "doc-a", Some("Doc A"), "va"),
                item("doc-b-0", "doc-b", Some("Doc B"), "vb"),
                item("doc-c-0", "doc-c", Some("Doc C"), "vc"),
            ],
            &[],
            K,
        );
        assert_eq!(ids(&out), ["doc-a-0", "doc-b-0", "doc-c-0"]);
        for (rank, entry) in out.iter().enumerate() {
            approx(entry.score, s(rank, K));
            assert_eq!(entry.source, "vector");
            assert_eq!(entry.chunk_index, 0);
        }
        assert_eq!(out[0].document_id, "doc-a");
        assert_eq!(out[0].document_name.as_deref(), Some("Doc A"));
        assert_eq!(out[0].chunk_text, "va");
    }

    #[test]
    fn fts_only_uses_array_rank_ignoring_any_rank_field() {
        // RankedItem has no rank field by construction: the array order is the
        // only rank input, matching the TS reference (FTSResult.rank ignored).
        let out = rrf::fuse(
            &[],
            &[
                item("doc-a-0", "doc-a", Some("Doc A"), "fa"),
                item("doc-b-0", "doc-b", Some("Doc B"), "fb"),
            ],
            K,
        );
        assert_eq!(ids(&out), ["doc-a-0", "doc-b-0"]);
        approx(out[0].score, s(0, K));
        approx(out[1].score, s(1, K));
        assert_eq!(out[0].source, "fts");
        assert_eq!(out[1].source, "fts");
    }

    #[test]
    fn both_legs_sum_and_flag_both_first_leg_fields_win() {
        let out = rrf::fuse(
            &[item("doc-a-0", "doc-a", Some("Doc A"), "vector text")],
            &[item("doc-a-0", "doc-a", Some("Doc A"), "fts text")],
            K,
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].source, "both");
        approx(out[0].score, s(0, K) + s(0, K));
        assert_eq!(out[0].chunk_text, "vector text");
        assert_eq!(out[0].document_name.as_deref(), Some("Doc A"));
    }

    #[test]
    fn duplicate_chunk_ids_accumulate_at_their_own_ranks() {
        // vector: x@0, y@1 | fts: y@0, x@1 → both get s(0)+s(1); tiebreak docId.
        let out = rrf::fuse(
            &[
                item("doc-x-0", "doc-x", Some("Doc X"), "x"),
                item("doc-y-0", "doc-y", Some("Doc Y"), "y"),
            ],
            &[
                item("doc-y-0", "doc-y", Some("Doc Y"), "y"),
                item("doc-x-0", "doc-x", Some("Doc X"), "x"),
            ],
            K,
        );
        assert_eq!(ids(&out), ["doc-x-0", "doc-y-0"]);
        approx(out[0].score, s(0, K) + s(1, K));
        approx(out[1].score, s(0, K) + s(1, K));
        assert_eq!(out[0].source, "both");
        assert_eq!(out[1].source, "both");
    }

    #[test]
    fn fills_missing_name_and_empty_text_from_fts() {
        let out = rrf::fuse(
            &[item("doc-a-0", "doc-a", None, "")],
            &[item("doc-a-0", "doc-a", Some("Resolved From FTS"), "fts text")],
            K,
        );
        assert_eq!(out[0].document_name.as_deref(), Some("Resolved From FTS"));
        assert_eq!(out[0].chunk_text, "fts text");
    }

    #[test]
    fn keeps_first_non_empty_document_name() {
        let out = rrf::fuse(
            &[item("doc-a-0", "doc-a", Some("Vector Name"), "v")],
            &[item("doc-a-0", "doc-a", Some("Fts Name"), "f")],
            K,
        );
        assert_eq!(out[0].document_name.as_deref(), Some("Vector Name"));
    }

    #[test]
    fn empty_fts_document_name_stays_present_as_empty_string() {
        // TS create-once from the FTS leg assigns documentName verbatim (no
        // `|| undefined`), so an empty string survives as a present key.
        let out = rrf::fuse(&[], &[item("doc-a-0", "doc-a", Some(""), "t")], K);
        assert_eq!(out[0].document_name.as_deref(), Some(""));
    }

    #[test]
    fn vector_missing_metadata_document_id_becomes_empty_string() {
        let out = rrf::fuse(&[item("doc-a-0", "", None, "from text")], &[], K);
        assert_eq!(out[0].document_id, "");
        assert_eq!(out[0].chunk_text, "from text");
    }

    #[test]
    fn ties_order_by_document_id_then_chunk_index() {
        // Same score s(0), same documentId → chunkIndex decides.
        let out = rrf::fuse(
            &[item("doc-a-2", "doc-a", Some("Doc A"), "two")],
            &[item("doc-a-1", "doc-a", Some("Doc A"), "one")],
            K,
        );
        assert_eq!(ids(&out), ["doc-a-1", "doc-a-2"]);
        approx(out[0].score, s(0, K));
        approx(out[1].score, s(0, K));
    }

    #[test]
    fn tiebreak_document_id_uses_utf16_code_unit_order() {
        // JS `<` compares UTF-16 code units: 😀 (U+1F600 → D83D DE00) sorts
        // BEFORE U+FFFD (FFFD). Plain UTF-8 byte order would invert this, so
        // this fixture pins the JS-compatible comparator.
        let out = rrf::fuse(
            &[item("chunk-emoji", "\u{1F600}", Some("Emoji"), "e")],
            &[item("chunk-bmp", "\u{FFFD}", Some("Bmp"), "b")],
            K,
        );
        assert_eq!(ids(&out), ["chunk-emoji", "chunk-bmp"]);
        approx(out[0].score, s(0, K));
        approx(out[1].score, s(0, K));
    }

    #[test]
    fn fully_tied_entries_keep_insertion_order_stable_sort() {
        // Equal score/docId/chunkIndex: comparator returns Equal, so the
        // original map insertion order (vector leg first) must survive.
        let out = rrf::fuse(
            &[item("z-0", "doc", Some("D"), "v")],
            &[item("a-0", "doc", Some("D"), "f")],
            K,
        );
        assert_eq!(ids(&out), ["z-0", "a-0"]);
    }

    #[test]
    fn chunk_index_is_derived_from_the_last_dash() {
        let out = rrf::fuse(
            &[item(
                "550e8400-e29b-41d4-a716-446655440000-12",
                "550e8400-e29b-41d4-a716-446655440000",
                None,
                "t",
            )],
            &[],
            K,
        );
        assert_eq!(out[0].chunk_index, 12);
    }
}

mod fuse_workspaces {
    use super::*;

    #[test]
    fn empty_inputs_are_empty() {
        assert!(rrf::fuse_workspaces(&[], &[], &[], K).is_empty());
    }

    #[test]
    fn divides_by_corpus_size_and_marks_both_with_first_workspace() {
        let per_ws = vec![
            vec![ws_item("doc-a-0", "doc-a", Some("Doc A"), "v", "vector")],
            vec![ws_item("doc-a-0", "doc-a", Some("Doc A"), "f", "fts")],
        ];
        let ids_v = vec!["ws-1".to_string(), "ws-2".to_string()];
        let out = rrf::fuse_workspaces(&per_ws, &ids_v, &[10.0, 4.0], K);
        assert_eq!(out.len(), 1);
        approx(out[0].score, s(0, K) / 10.0 + s(0, K) / 4.0);
        assert_eq!(out[0].source, "both");
        assert_eq!(out[0].source_workspace_id.as_deref(), Some("ws-1"));
        // Create-once fields keep the first occurrence's values.
        assert_eq!(out[0].chunk_text, "v");
        assert_eq!(out[0].document_name.as_deref(), Some("Doc A"));
    }

    #[test]
    fn missing_zero_and_nan_corpus_sizes_use_divisor_one() {
        let per_ws = vec![
            vec![ws_item("doc-a-0", "doc-a", None, "a", "vector")],
            vec![ws_item("doc-b-0", "doc-b", None, "b", "fts")],
            vec![ws_item("doc-c-0", "doc-c", None, "c", "vector")],
        ];
        let ids_v = vec![
            "ws-nan".to_string(),
            "ws-zero".to_string(),
            "ws-missing".to_string(),
        ];
        // ws-nan → NaN, ws-zero → 0, ws-missing has no entry at all.
        let out = rrf::fuse_workspaces(&per_ws, &ids_v, &[f64::NAN, 0.0], K);
        assert_eq!(out.len(), 3);
        for entry in &out {
            approx(entry.score, s(0, K) / 1.0);
        }
    }

    #[test]
    fn per_workspace_rank_and_first_source_workspace_id() {
        let per_ws = vec![
            // ws-b appears first in workspaceIds even though the chunk is also in ws-a.
            vec![ws_item("doc-a-0", "doc-a", None, "b", "vector")],
            vec![
                ws_item("doc-a-0", "doc-a", None, "a", "fts"),
                ws_item("doc-b-0", "doc-b", None, "a", "fts"),
            ],
        ];
        let ids_v = vec!["ws-b".to_string(), "ws-a".to_string()];
        let out = rrf::fuse_workspaces(&per_ws, &ids_v, &[2.0, 1.0], K);
        let by_id: std::collections::HashMap<&str, &FusedItem> =
            out.iter().map(|e| (e.chunk_id.as_str(), e)).collect();
        approx(by_id["doc-a-0"].score, s(0, K) / 2.0 + s(0, K) / 1.0);
        assert_eq!(by_id["doc-a-0"].source_workspace_id.as_deref(), Some("ws-b"));
        approx(by_id["doc-b-0"].score, s(1, K) / 1.0);
        assert_eq!(by_id["doc-b-0"].source_workspace_id.as_deref(), Some("ws-a"));
    }

    #[test]
    fn archive_only_falls_back_to_fts() {
        let per_ws = vec![vec![ws_item("doc-a-0", "doc-a", None, "t", "archive")]];
        let ids_v = vec!["ws-1".to_string()];
        let out = rrf::fuse_workspaces(&per_ws, &ids_v, &[], K);
        assert_eq!(out[0].source, "fts");
    }

    #[test]
    fn both_only_also_falls_back_to_fts_like_the_ts_mapping() {
        // The TS mapper only tests the literal "vector"/"fts" flags, so an
        // input source of "both" (no vector/fts member) maps to "fts".
        let per_ws = vec![vec![ws_item("doc-a-0", "doc-a", None, "t", "both")]];
        let ids_v = vec!["ws-1".to_string()];
        let out = rrf::fuse_workspaces(&per_ws, &ids_v, &[], K);
        assert_eq!(out[0].source, "fts");
    }

    #[test]
    fn applies_tiebreaker_across_workspaces() {
        let per_ws = vec![
            vec![
                ws_item("doc-b-0", "doc-b", None, "b", "vector"),
                ws_item("doc-a-2", "doc-a", None, "a2", "vector"),
            ],
            vec![ws_item("doc-a-1", "doc-a", None, "a1", "fts")],
        ];
        let ids_v = vec!["ws-1".to_string(), "ws-2".to_string()];
        let out = rrf::fuse_workspaces(&per_ws, &ids_v, &[], K);
        // Scores: doc-b-0 s(0), doc-a-2 s(1), doc-a-1 s(0).
        // doc-b-0 and doc-a-1 tie at s(0) → documentId ASC → doc-a-1 first.
        assert_eq!(ids(&out), ["doc-a-1", "doc-b-0", "doc-a-2"]);
    }

    #[test]
    fn empty_workspace_arrays_contribute_nothing() {
        let per_ws = vec![vec![], vec![ws_item("doc-a-0", "doc-a", None, "t", "vector")]];
        let ids_v = vec!["ws-1".to_string(), "ws-2".to_string()];
        let out = rrf::fuse_workspaces(&per_ws, &ids_v, &[5.0, 5.0], K);
        assert_eq!(out.len(), 1);
        approx(out[0].score, s(0, K) / 5.0);
        assert_eq!(out[0].source_workspace_id.as_deref(), Some("ws-2"));
    }
}

mod derive_chunk_index {
    use crate::rrf::derive_chunk_index;

    #[test]
    fn parses_the_numeric_suffix_after_the_last_dash() {
        assert_eq!(
            derive_chunk_index("550e8400-e29b-41d4-a716-446655440000-12"),
            12
        );
        assert_eq!(derive_chunk_index("doc-0"), 0);
    }

    #[test]
    fn returns_zero_for_missing_or_non_numeric_suffix() {
        assert_eq!(derive_chunk_index("nodash"), 0);
        assert_eq!(derive_chunk_index("doc-notanumber"), 0);
        assert_eq!(derive_chunk_index("doc-"), 0);
    }

    #[test]
    fn matches_javascript_parse_int_prefix_semantics() {
        // parseInt("12abc", 10) === 12 — it stops at the first non-digit.
        assert_eq!(derive_chunk_index("doc-12abc"), 12);
        assert_eq!(derive_chunk_index("doc- 7"), 7);
        assert_eq!(derive_chunk_index("doc--5"), 5);
        // radix 10 on "0x10" parses "0" then stops at "x".
        assert_eq!(derive_chunk_index("doc-0x10"), 0);
    }
}

mod comparator {
    use crate::rrf::compare_fused;
    use crate::rrf::FusedItem;
    use std::cmp::Ordering;

    fn fused(score: f64, document_id: &str, chunk_index: i32) -> FusedItem {
        FusedItem {
            chunk_id: "c".to_string(),
            document_id: document_id.to_string(),
            document_name: None,
            chunk_text: String::new(),
            score,
            source: "vector".to_string(),
            chunk_index,
            source_workspace_id: None,
        }
    }

    #[test]
    fn orders_score_desc_then_document_id_asc_then_chunk_index_asc() {
        assert_eq!(compare_fused(&fused(0.5, "z", 9), &fused(0.1, "a", 0)), Ordering::Less);
        assert_eq!(compare_fused(&fused(0.1, "a", 0), &fused(0.5, "z", 9)), Ordering::Greater);
        assert_eq!(compare_fused(&fused(0.5, "a", 9), &fused(0.5, "b", 0)), Ordering::Less);
        assert_eq!(compare_fused(&fused(0.5, "a", 1), &fused(0.5, "a", 2)), Ordering::Less);
        assert_eq!(compare_fused(&fused(0.5, "a", 2), &fused(0.5, "a", 1)), Ordering::Greater);
        assert_eq!(compare_fused(&fused(0.5, "a", 1), &fused(0.5, "a", 1)), Ordering::Equal);
    }
}
