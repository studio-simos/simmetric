// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Reciprocal Rank Fusion core (WASM RRF plan Task 2).
//!
//! Pure Rust mirror of the exported TS reference functions
//! `rrfFuse` / `rrfFuseWorkspaces` in
//! `packages/server/src/services/hybridSearchService.ts`. The exact semantics
//! pinned by `src/rrf-tests.rs` and the corpus parity gate
//! (`packages/frontend/src/lib/__tests__/rrf-parity.test.ts`) are:
//!
//! - the ARRAY INDEX is the rank; each leg contributes `1 / (k + rank + 1)`;
//! - entries are created ONCE from their first occurrence (vector legs /
//!   earlier workspaces run first), so later duplicates only accumulate
//!   score/source flags and never overwrite the create-time fields;
//! - a missing/empty `document_name` and an empty `chunk_text` are filled
//!   from the FTS leg in single-workspace fusion;
//! - `source` is `both` when both flags accumulated, else `vector` / `fts`;
//!   the multi-workspace mapper only tests the literal `vector`/`fts` flags,
//!   so an input source of `both` or `archive` falls back to `fts`;
//! - `chunk_index` is derived from the chunkId suffix with JS `parseInt`
//!   prefix semantics (`NaN` → 0);
//! - ordering is score DESC, documentId ASC (UTF-16 code units, like JS `<`),
//!   chunkIndex ASC, and the sort is STABLE for full ties (Rust `sort_by` is
//!   stable, matching JS `Array.prototype.sort`).
//!
//! No `serde_json`, no metadata: only strings/numbers/`Option<String>` cross
//! the boundary so the pure core stays byte-comparable across languages.

use indexmap::IndexMap;
use std::cmp::Ordering;

/// A pre-normalized input row for one fusion leg. `document_name: None`
/// represents a TS `undefined` (a falsy vector-leg name is normalized to
/// `undefined` by the binding before it reaches this core).
#[derive(Debug, Clone, PartialEq)]
pub struct RankedItem {
    pub id: String,
    pub document_id: String,
    pub document_name: Option<String>,
    pub chunk_text: String,
}

/// A multi-workspace input row: the shared ranking fields plus the
/// per-workspace `source` flag (`vector`/`fts`/`both`/`archive`) that the TS
/// `rrfFuseWorkspaces` accumulates into `matchSource`.
#[derive(Debug, Clone, PartialEq)]
pub struct WorkspaceRankedItem {
    pub item: RankedItem,
    pub source: String,
}

/// The parity-contract output row. Key order in the WASM object matches the
/// TS object literal: chunkId, documentId, documentName?, chunkText, score,
/// source, chunkIndex, sourceWorkspaceId?.
#[derive(Debug, Clone, PartialEq)]
pub struct FusedItem {
    pub chunk_id: String,
    pub document_id: String,
    pub document_name: Option<String>,
    pub chunk_text: String,
    pub score: f64,
    pub source: String,
    pub chunk_index: i32,
    pub source_workspace_id: Option<String>,
}

/// Create-once accumulator shared by both fusion variants. `has_vector`/
/// `has_fts` replace the TS `Set<string>` membership tests.
struct Accumulator {
    score: f64,
    chunk_text: String,
    document_id: String,
    document_name: Option<String>,
    has_vector: bool,
    has_fts: bool,
    source_workspace_id: Option<String>,
}

impl Accumulator {
    fn from_item(item: &RankedItem) -> Self {
        Accumulator {
            score: 0.0,
            chunk_text: item.chunk_text.clone(),
            document_id: item.document_id.clone(),
            document_name: item.document_name.clone(),
            has_vector: false,
            has_fts: false,
            source_workspace_id: None,
        }
    }

    fn into_fused(self, chunk_id: String) -> FusedItem {
        let source = if self.has_vector && self.has_fts {
            "both"
        } else if self.has_vector {
            "vector"
        } else {
            "fts"
        };
        let chunk_index = derive_chunk_index(&chunk_id);
        FusedItem {
            chunk_id,
            document_id: self.document_id,
            document_name: self.document_name,
            chunk_text: self.chunk_text,
            score: self.score,
            source: source.to_string(),
            chunk_index,
            source_workspace_id: self.source_workspace_id,
        }
    }
}

/// Single-workspace Reciprocal Rank Fusion: vector leg then FTS leg, array
/// index as rank, create-once fields, first-non-empty fills from FTS.
pub fn fuse(vector: &[RankedItem], fts: &[RankedItem], k: u32) -> Vec<FusedItem> {
    // IndexMap preserves first-insertion order, the equivalent of the TS
    // `Map` iteration order that the stable sort starts from.
    let mut scores: IndexMap<String, Accumulator> = IndexMap::new();

    for (rank, item) in vector.iter().enumerate() {
        let acc = scores
            .entry(item.id.clone())
            .or_insert_with(|| Accumulator::from_item(item));
        acc.score += 1.0 / (k as f64 + rank as f64 + 1.0);
        acc.has_vector = true;
    }

    for (rank, item) in fts.iter().enumerate() {
        let acc = scores
            .entry(item.id.clone())
            .or_insert_with(|| Accumulator::from_item(item));
        acc.score += 1.0 / (k as f64 + rank as f64 + 1.0);
        acc.has_fts = true;
        // Fill in chunk text from FTS if not already present (JS falsy check:
        // an empty string is the only string value that is falsy).
        if acc.chunk_text.is_empty() {
            acc.chunk_text = item.chunk_text.clone();
        }
        // ING-02: propagate documentName from the FTS leg when the create-time
        // value is falsy (None or an empty string).
        if acc.document_name.as_deref().map_or(true, str::is_empty) {
            acc.document_name = item.document_name.clone();
        }
    }

    let mut fused: Vec<FusedItem> = scores
        .into_iter()
        .map(|(chunk_id, acc)| acc.into_fused(chunk_id))
        .collect();
    fused.sort_by(compare_fused);
    fused
}

/// Second-pass multi-workspace fusion with per-workspace corpus-size
/// normalization (`(1/(k+rank+1)) / (corpus_size || 1)`) and the first
/// workspace that produced a chunk recorded as `source_workspace_id`.
pub fn fuse_workspaces(
    per_workspace: &[Vec<WorkspaceRankedItem>],
    workspace_ids: &[String],
    corpus_sizes: &[f64],
    k: u32,
) -> Vec<FusedItem> {
    let mut scores: IndexMap<String, Accumulator> = IndexMap::new();

    for (ws_index, results) in per_workspace.iter().enumerate() {
        let ws_id = workspace_ids.get(ws_index);
        // JS `corpusSizes.get(wsId) || 1`: missing, 0 and NaN all fall back
        // to 1.0 (a negative or infinite size is truthy and passes through).
        let divisor = match corpus_sizes.get(ws_index).copied() {
            Some(size) if !size.is_nan() && size != 0.0 => size,
            _ => 1.0,
        };

        for (rank, entry) in results.iter().enumerate() {
            let acc = scores
                .entry(entry.item.id.clone())
                .or_insert_with(|| {
                    let mut acc = Accumulator::from_item(&entry.item);
                    // First workspace that produced this chunk wins; the
                    // create-once map guarantees this is the first occurrence.
                    acc.source_workspace_id = ws_id.cloned();
                    acc
                });
            acc.score += (1.0 / (k as f64 + rank as f64 + 1.0)) / divisor;
            if entry.source == "vector" {
                acc.has_vector = true;
            }
            if entry.source == "fts" {
                acc.has_fts = true;
            }
        }
    }

    let mut fused: Vec<FusedItem> = scores
        .into_iter()
        .map(|(chunk_id, acc)| acc.into_fused(chunk_id))
        .collect();
    fused.sort_by(compare_fused);
    fused
}

/// JS `parseInt(suffix, 10)` prefix semantics: optional leading whitespace,
/// optional sign, then digits until the first non-digit. No digits → `None`
/// (JS `NaN`, mapped to 0 by [`derive_chunk_index`]).
fn parse_js_int(suffix: &str) -> Option<i64> {
    // JS trims all Unicode whitespace; ASCII covers realistic chunkIds.
    let trimmed = suffix.trim_start();
    let bytes = trimmed.as_bytes();
    let mut index = 0usize;
    let mut negative = false;
    match bytes.first() {
        Some(b'+') => index = 1,
        Some(b'-') => {
            negative = true;
            index = 1;
        }
        _ => {}
    }
    let digits_start = index;
    let mut value: i64 = 0;
    let mut saturated = false;
    while let Some(byte) = bytes.get(index) {
        if !byte.is_ascii_digit() {
            break;
        }
        if !saturated {
            match value
                .checked_mul(10)
                .and_then(|v| v.checked_add((byte - b'0') as i64))
            {
                Some(next) => value = next,
                None => saturated = true,
            }
        }
        index += 1;
    }
    if index == digits_start {
        return None;
    }
    if saturated {
        // Clamp to the i64 range: chunkIndex is an i32 on the wire, and a
        // saturated value must not wrap around on the cast.
        return Some(if negative { i64::MIN } else { i64::MAX });
    }
    Some(if negative { -value } else { value })
}

/// D-01: chunkId format is `${documentId}-${chunkIndex}`. Parse the substring
/// after the LAST dash with JS `parseInt` semantics; no dash / no numeric
/// prefix → 0.
///
/// The i32 clamp intentionally diverges from JS `parseInt` (which yields an
/// unclamped double) for suffixes outside the i32 range. Real chunk indices
/// are far below that bound, so the case is unreachable for the corpus and
/// the store; the clamp keeps the wire type safe if it ever occurs.
pub fn derive_chunk_index(chunk_id: &str) -> i32 {
    let Some(last_dash) = chunk_id.rfind('-') else {
        return 0;
    };
    match parse_js_int(&chunk_id[last_dash + 1..]) {
        Some(value) => value.clamp(i32::MIN as i64, i32::MAX as i64) as i32,
        None => 0,
    }
}

/// Code-unit comparison matching JS `<` on strings (UTF-16), not Rust's
/// UTF-8 byte order. Needed for exact tiebreaker parity on non-ASCII ids.
fn cmp_utf16(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// D-05 deterministic comparator: score DESC, documentId ASC, chunkIndex ASC.
/// Scores are always finite here (computed as `1 / (k + rank + 1)` with a
/// guarded divisor). Were a NaN ever supplied, this comparator would fall
/// through to documentId/chunkIndex, whereas the TS reference's
/// `b.score - a.score` returns NaN (a stable sort treats that as equal).
pub fn compare_fused(a: &FusedItem, b: &FusedItem) -> Ordering {
    if a.score > b.score {
        return Ordering::Less;
    }
    if a.score < b.score {
        return Ordering::Greater;
    }
    match cmp_utf16(&a.document_id, &b.document_id) {
        Ordering::Equal => a.chunk_index.cmp(&b.chunk_index),
        ordering => ordering,
    }
}
