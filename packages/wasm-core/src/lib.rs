// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

//! Simmetric Chat WASM core.
//!
//! Compiled to `wasm32-unknown-unknown` via `wasm-pack build --target web`,
//! emitted into `packages/wasm-core/pkg/` and served same-origin by the
//! frontend (air-gap safe: no runtime egress).
//!
//! Security note: the WASM DLP engine is a CLIENT-SIDE PRE-FILTER only.
//! The server-side DLP gate (`packages/server/src/services/dlpFilter.ts`)
//! remains the authoritative enforcement point; this module never replaces it.

use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;

pub mod dlp;
pub mod json_value;
pub mod normalizers;
pub mod rrf;

#[cfg(test)]
#[path = "normalizers-tests.rs"]
mod normalizers_tests;

#[cfg(test)]
#[path = "rrf-tests.rs"]
mod rrf_tests;

/// WASM-exported DLP PII scanning engine.
///
/// Thin `wasm_bindgen` wrapper around [`dlp::DlpEngine`]; `scan` returns a
/// `JsValue` array of `{ type, index, length, matchedText }` objects via
/// serde-wasm-bindgen (camelCase keys, same shape as the TS `DLPMatch`).
#[wasm_bindgen]
pub struct DlpEngine {
    inner: dlp::DlpEngine,
}

#[wasm_bindgen]
impl DlpEngine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> DlpEngine {
        DlpEngine {
            inner: dlp::DlpEngine::new(),
        }
    }

    /// Scan `text` for PII. Returns an array of match objects with camelCase
    /// fields `{ type, index, length, matchedText }` (TS `DLPMatch` shape).
    pub fn scan(&self, text: &str) -> JsValue {
        let matches = self.inner.scan(text);
        serde_wasm_bindgen::to_value(&matches)
            .expect("DlpMatch serialization to JsValue must not fail")
    }

    /// Redact every PII match with the fixed `[REDACTED]` placeholder
    /// (same replacement string as the TS `scanWithPatterns` default).
    pub fn redact(&self, text: &str) -> String {
        self.inner.redact(text)
    }
}

/// Minimal liveness probe consumed by the loader smoke check: the frontend
/// calls `ping()` right after instantiation to confirm the module is usable.
#[wasm_bindgen]
pub fn ping() -> String {
    "pong".into()
}

// ---------------------------------------------------------------------------
// RRF surface — free module functions mirroring the TS names `rrfFuse` /
// `rrfFuseWorkspaces`. Inputs are the SAME plain-object shapes the TS
// reference consumes (vector results with a `metadata` object; FTS results
// with flat fields; per-workspace HybridSearchResult arrays), and the output
// is an array of plain objects with camelCase keys in the TS key order.
// `documentName`/`sourceWorkspaceId` keys are omitted when absent, matching
// `JSON.stringify` on the TS `undefined` values.
// ---------------------------------------------------------------------------

/// `Reflect::get` on a plain object; `undefined` for non-objects (mirrors TS
/// optional chaining over a missing `metadata`).
fn js_get(value: &JsValue, key: &str) -> JsValue {
    if value.is_object() {
        js_sys::Reflect::get(value, &JsValue::from_str(key)).unwrap_or(JsValue::UNDEFINED)
    } else {
        JsValue::UNDEFINED
    }
}

fn js_string(value: &JsValue, key: &str) -> Option<String> {
    js_get(value, key).as_string()
}

/// A truthy string field: `""` and non-strings are falsy, exactly like the
/// TS `||` chain used by the vector-leg extraction.
fn js_truthy_string(value: &JsValue, key: &str) -> Option<String> {
    js_string(value, key).filter(|s| !s.is_empty())
}

fn js_array_items(value: &JsValue) -> Vec<JsValue> {
    match value.dyn_ref::<js_sys::Array>() {
        Some(array) => array.iter().collect(),
        None => Vec::new(),
    }
}

/// Vector leg: `id`, `text`, and the `metadata.{documentId,documentName,
/// chunkText}` fallbacks exactly as `rrfFuse` extracts them.
fn ranked_from_vector(value: &JsValue) -> rrf::RankedItem {
    let metadata = js_get(value, "metadata");
    let chunk_text = js_truthy_string(value, "text")
        .or_else(|| js_truthy_string(&metadata, "chunkText"))
        .unwrap_or_default();
    rrf::RankedItem {
        id: js_string(value, "id").unwrap_or_default(),
        document_id: js_truthy_string(&metadata, "documentId").unwrap_or_default(),
        document_name: js_truthy_string(&metadata, "documentName"),
        chunk_text,
    }
}

/// FTS leg: flat fields. `documentName` is kept verbatim (including `""`),
/// matching the create-once assignment in `rrfFuse`.
fn ranked_from_fts(value: &JsValue) -> rrf::RankedItem {
    rrf::RankedItem {
        id: js_string(value, "chunkId").unwrap_or_default(),
        document_id: js_string(value, "documentId").unwrap_or_default(),
        document_name: js_string(value, "documentName"),
        chunk_text: js_string(value, "chunkText").unwrap_or_default(),
    }
}

/// Per-workspace `HybridSearchResult` row: shared ranking fields plus the
/// `source` flag that feeds the `matchSource` set.
fn workspace_ranked(value: &JsValue) -> rrf::WorkspaceRankedItem {
    rrf::WorkspaceRankedItem {
        item: rrf::RankedItem {
            id: js_string(value, "chunkId").unwrap_or_default(),
            document_id: js_string(value, "documentId").unwrap_or_default(),
            document_name: js_string(value, "documentName"),
            chunk_text: js_string(value, "chunkText").unwrap_or_default(),
        },
        source: js_string(value, "source").unwrap_or_default(),
    }
}

/// Look up a workspace's corpus size from the TS `Map`. A missing key yields
/// `NaN`, which the core's `|| 1` guard maps to a divisor of 1.
fn corpus_size_at(corpus_sizes: &JsValue, workspace_id: &str) -> f64 {
    let key = JsValue::from_str(workspace_id);
    let value = if let Some(map) = corpus_sizes.dyn_ref::<js_sys::Map>() {
        map.get(&key)
    } else if corpus_sizes.is_object() {
        js_sys::Reflect::get(corpus_sizes, &key).unwrap_or(JsValue::UNDEFINED)
    } else {
        JsValue::UNDEFINED
    };
    value.as_f64().unwrap_or(f64::NAN)
}

fn set_prop(obj: &js_sys::Object, key: &str, value: JsValue) {
    js_sys::Reflect::set(obj, &JsValue::from_str(key), &value)
        .expect("Reflect::set on a fresh plain object must not fail");
}

/// Fused rows -> JS array of plain objects in the exact TS key order.
fn fused_to_js(items: &[rrf::FusedItem]) -> JsValue {
    let array = js_sys::Array::new();
    for item in items {
        let obj = js_sys::Object::new();
        set_prop(&obj, "chunkId", JsValue::from_str(&item.chunk_id));
        set_prop(&obj, "documentId", JsValue::from_str(&item.document_id));
        if let Some(name) = &item.document_name {
            set_prop(&obj, "documentName", JsValue::from_str(name));
        }
        set_prop(&obj, "chunkText", JsValue::from_str(&item.chunk_text));
        set_prop(&obj, "score", JsValue::from_f64(item.score));
        set_prop(&obj, "source", JsValue::from_str(&item.source));
        set_prop(&obj, "chunkIndex", JsValue::from_f64(item.chunk_index as f64));
        if let Some(workspace_id) = &item.source_workspace_id {
            set_prop(
                &obj,
                "sourceWorkspaceId",
                JsValue::from_str(workspace_id),
            );
        }
        array.push(&obj);
    }
    array.into()
}

/// TS `rrfFuse(vectorResults, ftsResults, k)`.
#[wasm_bindgen(js_name = rrfFuse)]
pub fn rrf_fuse(vector: JsValue, fts: JsValue, k: f64) -> JsValue {
    let vector_items: Vec<rrf::RankedItem> = js_array_items(&vector)
        .iter()
        .map(ranked_from_vector)
        .collect();
    let fts_items: Vec<rrf::RankedItem> =
        js_array_items(&fts).iter().map(ranked_from_fts).collect();
    fused_to_js(&rrf::fuse(&vector_items, &fts_items, k as u32))
}

/// TS `rrfFuseWorkspaces(perWorkspaceResults, workspaceIds, corpusSizes, k)`.
/// `corpusSizes` is the same JS `Map<string, number>` the TS reference takes.
#[wasm_bindgen(js_name = rrfFuseWorkspaces)]
pub fn rrf_fuse_workspaces(
    per_workspace: JsValue,
    workspace_ids: JsValue,
    corpus_sizes: JsValue,
    k: f64,
) -> JsValue {
    let per_workspace_items: Vec<Vec<rrf::WorkspaceRankedItem>> = js_array_items(&per_workspace)
        .iter()
        .map(|results| {
            js_array_items(results)
                .iter()
                .map(workspace_ranked)
                .collect()
        })
        .collect();
    let workspace_ids: Vec<String> = js_array_items(&workspace_ids)
        .iter()
        .map(|value| value.as_string().unwrap_or_default())
        .collect();
    let corpus_sizes: Vec<f64> = workspace_ids
        .iter()
        .map(|workspace_id| corpus_size_at(&corpus_sizes, workspace_id))
        .collect();
    fused_to_js(&rrf::fuse_workspaces(
        &per_workspace_items,
        &workspace_ids,
        &corpus_sizes,
        k as u32,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ping_returns_pong() {
        assert_eq!(ping(), "pong");
    }
}
