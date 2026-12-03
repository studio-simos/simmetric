// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Native napi binding for the pure RRF core in `simmetric_wasm_core::rrf`.
//!
//! This crate is the server-side twin of the `wasm_bindgen` wrappers in
//! `packages/wasm-core/src/lib.rs`. Both bindings MUST feed the core the same
//! PRE-NORMALIZED `RankedItem` values, so the extraction/normalization logic
//! below is a deliberate mirror of `ranked_from_vector`, `ranked_from_fts`,
//! `workspace_ranked` and `corpus_size_at` in that file:
//!
//! - vector leg: truthy `text` else truthy `metadata.chunkText` else `""`;
//!   truthy `metadata.documentId` else `""`; truthy `metadata.documentName`
//!   else `None` (the TS `|| undefined`); `id` missing -> `""`;
//! - FTS leg: every string taken verbatim (`documentName` keeps `""`);
//!   missing fields -> `""` / `None`;
//! - workspace leg: same FTS extraction plus `source` (missing -> `""`);
//! - corpus sizes: one `f64` per workspace id in `workspaceIds` order; a
//!   missing/non-numeric entry becomes `NaN`, which the core's `|| 1` guard
//!   maps to divisor 1 (mirrors the wasm `Map` lookup);
//! - output: `chunkId, documentId, documentName?, chunkText, score, source,
//!   chunkIndex[, sourceWorkspaceId?]`, omitting absent optional keys exactly
//!   like the wasm wrapper (JSON.stringify-identical to the TS reference).
//!
//! No `wasm-bindgen` / JS objects cross this boundary: napi converts the
//! structs below, keeping the core byte-comparable with the wasm path.
//! There is intentionally NO TypeScript fallback: a missing addon is a loud
//! import-time error (Q6=b discipline).

use napi_derive::napi;

use simmetric_wasm_core::rrf;

/// Vector-leg metadata object (`VectorSearchResult.metadata`).
#[napi(object)]
pub struct NativeMetadata {
    pub document_id: Option<String>,
    pub document_name: Option<String>,
    pub chunk_text: Option<String>,
}

/// `VectorSearchResult` as passed to `rrfFuse`.
#[napi(object)]
pub struct NativeVectorResult {
    pub id: Option<String>,
    pub text: Option<String>,
    pub metadata: Option<NativeMetadata>,
}

/// `FTSResult` as passed to `rrfFuse`.
#[napi(object)]
pub struct NativeFtsResult {
    pub chunk_id: Option<String>,
    pub document_id: Option<String>,
    pub document_name: Option<String>,
    pub chunk_text: Option<String>,
}

/// `HybridSearchResult` as passed to `rrfFuseWorkspaces`.
#[napi(object)]
pub struct NativeHybridResult {
    pub chunk_id: Option<String>,
    pub document_id: Option<String>,
    pub document_name: Option<String>,
    pub chunk_text: Option<String>,
    pub source: Option<String>,
}

/// Single-workspace fused row (TS `FusedEntry`).
#[napi(object)]
pub struct NativeFusedEntry {
    pub chunk_id: String,
    pub document_id: String,
    pub document_name: Option<String>,
    pub chunk_text: String,
    pub score: f64,
    pub source: String,
    pub chunk_index: i32,
}

/// Multi-workspace fused row (TS `FusedWorkspaceEntry`).
#[napi(object)]
pub struct NativeFusedWorkspaceEntry {
    pub chunk_id: String,
    pub document_id: String,
    pub document_name: Option<String>,
    pub chunk_text: String,
    pub score: f64,
    pub source: String,
    pub chunk_index: i32,
    pub source_workspace_id: Option<String>,
}

/// TS `||` truthiness for the vector-leg fields: `undefined`, `""` and any
/// non-string (already `None` after napi's conversion) are falsy.
fn truthy(value: Option<String>) -> Option<String> {
    value.filter(|s| !s.is_empty())
}

fn ranked_from_vector(value: NativeVectorResult) -> rrf::RankedItem {
    let metadata = value.metadata;
    let chunk_text = truthy(value.text)
        .or_else(|| truthy(metadata.as_ref().and_then(|m| m.chunk_text.clone())))
        .unwrap_or_default();
    rrf::RankedItem {
        id: value.id.unwrap_or_default(),
        document_id: truthy(metadata.as_ref().and_then(|m| m.document_id.clone()))
            .unwrap_or_default(),
        document_name: truthy(metadata.as_ref().and_then(|m| m.document_name.clone())),
        chunk_text,
    }
}

fn ranked_from_fts(value: NativeFtsResult) -> rrf::RankedItem {
    rrf::RankedItem {
        id: value.chunk_id.unwrap_or_default(),
        document_id: value.document_id.unwrap_or_default(),
        // Verbatim: an empty documentName survives as `Some("")`, matching
        // the create-once assignment in the TS reference.
        document_name: value.document_name,
        chunk_text: value.chunk_text.unwrap_or_default(),
    }
}

fn workspace_ranked(value: NativeHybridResult) -> rrf::WorkspaceRankedItem {
    rrf::WorkspaceRankedItem {
        item: rrf::RankedItem {
            id: value.chunk_id.unwrap_or_default(),
            document_id: value.document_id.unwrap_or_default(),
            document_name: value.document_name,
            chunk_text: value.chunk_text.unwrap_or_default(),
        },
        source: value.source.unwrap_or_default(),
    }
}

impl From<rrf::FusedItem> for NativeFusedEntry {
    fn from(item: rrf::FusedItem) -> Self {
        NativeFusedEntry {
            chunk_id: item.chunk_id,
            document_id: item.document_id,
            document_name: item.document_name,
            chunk_text: item.chunk_text,
            score: item.score,
            source: item.source,
            chunk_index: item.chunk_index,
        }
    }
}

impl From<rrf::FusedItem> for NativeFusedWorkspaceEntry {
    fn from(item: rrf::FusedItem) -> Self {
        NativeFusedWorkspaceEntry {
            chunk_id: item.chunk_id,
            document_id: item.document_id,
            document_name: item.document_name,
            chunk_text: item.chunk_text,
            score: item.score,
            source: item.source,
            chunk_index: item.chunk_index,
            source_workspace_id: item.source_workspace_id,
        }
    }
}

/// TS `rrfFuse(vectorResults, ftsResults, k)`.
#[napi]
pub fn fuse(
    vector: Vec<NativeVectorResult>,
    fts: Vec<NativeFtsResult>,
    k: f64,
) -> Vec<NativeFusedEntry> {
    let vector_items: Vec<rrf::RankedItem> = vector.into_iter().map(ranked_from_vector).collect();
    let fts_items: Vec<rrf::RankedItem> = fts.into_iter().map(ranked_from_fts).collect();
    rrf::fuse(&vector_items, &fts_items, k as u32)
        .into_iter()
        .map(NativeFusedEntry::from)
        .collect()
}

/// TS `rrfFuseWorkspaces(perWorkspaceResults, workspaceIds, corpusSizes, k)`.
///
/// `corpusSizes` is the JS `Map<string, number>` flattened by the TS loader
/// to one entry per `workspaceId` in order (`NaN` for a missing/non-numeric
/// entry) — the exact `corpus_size_at` projection the wasm wrapper performs.
#[napi]
pub fn fuse_workspaces(
    per_workspace: Vec<Vec<NativeHybridResult>>,
    workspace_ids: Vec<String>,
    corpus_sizes: Vec<f64>,
    k: f64,
) -> Vec<NativeFusedWorkspaceEntry> {
    let per_workspace_items: Vec<Vec<rrf::WorkspaceRankedItem>> = per_workspace
        .into_iter()
        .map(|results| results.into_iter().map(workspace_ranked).collect())
        .collect();
    rrf::fuse_workspaces(
        &per_workspace_items,
        &workspace_ids,
        &corpus_sizes,
        k as u32,
    )
    .into_iter()
    .map(NativeFusedWorkspaceEntry::from)
    .collect()
}
