// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import initWasm, * as wasmCore from "@wasm-core";

// Parity harness for the normalizer port set (Task 1/2 of
// docs/superpowers/plans/2026-11-12-wasm-normalizers.md). Each corpus entry
// pins one real TS function against its WASM binding: TS output and WASM
// output must be deep-equal INCLUDING object key order, so the equality
// check goes through JSON.stringify on both sides, not expect.toEqual alone.
//
// Controller ruling: the three analytics-format functions (Intl/ICU
// locale-driven) are NOT ported — their corpus groups carry "tsOnly": true
// and the harness skips them. Only the structural normalizers are pinned
// against the WASM `Normalizers` struct.

interface CorpusEntry {
  /** JSON-able argument list for the function, e.g. [raw]. */
  input: unknown[];
  note: string;
}
interface CorpusGroup {
  function: string;
  /** True for groups the controller ruled out of the port set (Intl-based). */
  tsOnly?: boolean;
  entries: CorpusEntry[];
}

// Structural view of the WASM binding. wasm-bindgen converts the Rust
// snake_case method names to camelCase, so `normalize_chat_message` is
// callable as `normalizeChatMessage` from JS.
interface WasmNormalizers {
  normalizeMetadata(raw: unknown): unknown;
  normalizeChatMessage(raw: unknown): unknown;
  normalizeChatMessages(raw: unknown): unknown;
  normalizeChatList(raw: unknown): unknown;
  chatTimestamp(value: unknown): unknown;
  normalizeChatTokens(raw: unknown): unknown;
  normalizeTodayTokens(raw: unknown): unknown;
  normalizeDlpPattern(raw: unknown): unknown;
  normalizeDlpPatterns(raw: unknown): unknown;
  normalizeDlpPatternEnvelope(raw: unknown): unknown;
  normalizeDlpEvalResult(raw: unknown): unknown;
  normalizeDlpBackfill(raw: unknown): unknown;
}
interface WasmCoreWithNormalizers {
  Normalizers?: new () => WasmNormalizers;
}

// The TS references are the REAL lib modules, loaded through computed dynamic
// imports (same pattern as dlp-parity.test.ts): a non-literal specifier keeps
// tsc from needing the exact module typing here while vitest resolves it at
// runtime. Base is the package cwd (vitest runs with the package dir as cwd
// under `pnpm --filter frontend test`).
const PKG_ROOT = process.cwd();

const corpus = JSON.parse(
  readFileSync(resolve(PKG_ROOT, "../wasm-core/fixtures/normalizers-corpus.json"), "utf8"),
) as CorpusGroup[];

const wasmBytes = readFileSync(
  resolve(PKG_ROOT, "../wasm-core/pkg/simmetric_wasm_core_bg.wasm"),
);

type TsFunction = (...args: unknown[]) => unknown;
const tsFunctions: Record<string, TsFunction> = {};

async function loadTsReference(): Promise<void> {
  const modules: Record<string, string[]> = {
    "chat-normalize": [
      "normalizeMetadata",
      "normalizeChatMessage",
      "normalizeChatMessages",
      "normalizeChatList",
      "chatTimestamp",
    ],
    "chat-tokens-normalize": ["normalizeChatTokens", "normalizeTodayTokens"],
    "dlp-pattern-normalize": [
      "normalizeDlpPattern",
      "normalizeDlpPatterns",
      "normalizeDlpPatternEnvelope",
    ],
    "dlp-eval-normalize": ["normalizeDlpEvalResult", "normalizeDlpBackfill"],
    "analytics-format": ["formatTokens", "formatRate", "formatAnalyticsDate"],
  };
  for (const [moduleName, names] of Object.entries(modules)) {
    const specifier = resolve(PKG_ROOT, `src/lib/${moduleName}`);
    const mod = (await import(/* @vite-ignore */ specifier)) as Record<string, TsFunction>;
    for (const name of names) tsFunctions[name] = mod[name] as TsFunction;
  }
}

// The WASM surface: snake_case in Rust, camelCase here via wasm-bindgen.
const WASM_METHOD: Record<string, keyof WasmNormalizers> = {
  normalizeMetadata: "normalizeMetadata",
  normalizeChatMessage: "normalizeChatMessage",
  normalizeChatMessages: "normalizeChatMessages",
  normalizeChatList: "normalizeChatList",
  chatTimestamp: "chatTimestamp",
  normalizeChatTokens: "normalizeChatTokens",
  normalizeTodayTokens: "normalizeTodayTokens",
  normalizeDlpPattern: "normalizeDlpPattern",
  normalizeDlpPatterns: "normalizeDlpPatterns",
  normalizeDlpPatternEnvelope: "normalizeDlpPatternEnvelope",
  normalizeDlpEvalResult: "normalizeDlpEvalResult",
  normalizeDlpBackfill: "normalizeDlpBackfill",
};

describe("normalizers parity gate: TS reference vs WASM Normalizers (corpus)", () => {
  let normalizers: WasmNormalizers | null = null;

  beforeAll(async () => {
    // Same instantiation path as dlp-parity.test.ts: .wasm bytes from disk
    // handed to the wasm-bindgen glue directly (node env, no same-origin fetch).
    await initWasm({ module_or_path: wasmBytes });
    await loadTsReference();
    const NormalizersCtor = (wasmCore as unknown as WasmCoreWithNormalizers).Normalizers;
    normalizers = NormalizersCtor ? new NormalizersCtor() : null;
  });

  it("corpus covers exactly the decided port set", () => {
    const expected = [
      "normalizeMetadata",
      "normalizeChatMessage",
      "normalizeChatMessages",
      "normalizeChatList",
      "chatTimestamp",
      "normalizeChatTokens",
      "normalizeTodayTokens",
      "normalizeDlpPattern",
      "normalizeDlpPatterns",
      "normalizeDlpPatternEnvelope",
      "normalizeDlpEvalResult",
      "normalizeDlpBackfill",
      "formatTokens",
      "formatRate",
      "formatAnalyticsDate",
    ];
    expect(corpus.map((g) => g.function).sort()).toEqual(expected.sort());
    for (const group of corpus) {
      if (group.tsOnly) {
        // Controller ruling: Intl-locale functions stay TS-only; the group
        // exists so the port set stays auditable, but is never asserted.
        expect(group.entries).toEqual([]);
        continue;
      }
      expect(Array.isArray(group.entries)).toBe(true);
      expect(group.entries.length).toBeGreaterThanOrEqual(10);
      for (const entry of group.entries) {
        expect(Array.isArray(entry.input)).toBe(true);
        expect(typeof entry.note).toBe("string");
      }
    }
  });

  for (const group of corpus) {
    const fn = group.function;
    if (group.tsOnly) {
      it.skip(`${fn} — tsOnly (Intl-locale function, not ported per controller ruling)`, () => {});
      continue;
    }
    if (group.entries.length === 0) {
      // No fixtures: nothing to assert.
      it.skip(`${fn} — no corpus entries yet`, () => {});
      continue;
    }
    // NOTE: the binding presence check must happen INSIDE the test body —
    // `normalizers` is only set in beforeAll, which runs after this describe
    // body collects the tests.
    for (const [index, entry] of group.entries.entries()) {
      it(`${fn}[${index}] — TS output === WASM output (${entry.note})`, () => {
        const tsFn = tsFunctions[fn];
        if (!tsFn) throw new Error(`TS reference not loaded for ${fn}`);
        const engine = normalizers;
        if (!engine) throw new Error("WASM Normalizers binding not present");
        const method = WASM_METHOD[fn]!;
        if (!method) throw new Error(`No WASM method mapping for ${fn}`);
        const tsResult = tsFn(...entry.input);
        const wasmResult = engine[method](...(entry.input as [unknown]));
        // JSON.stringify comparison pins deep equality AND object key order.
        // undefined serializes to undefined on both sides (key absent in an
        // enclosing object, bare at top level) — normalize via a send/return
        // comparison that treats top-level undefined as JSON null is WRONG for
        // parity, so both sides go through the same serializer: JSON.stringify
        // maps top-level undefined to undefined and we compare those directly.
        expect(JSON.stringify(wasmResult)).toBe(JSON.stringify(tsResult));
      });
    }
  }
});
