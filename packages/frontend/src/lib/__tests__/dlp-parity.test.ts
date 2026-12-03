// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import initWasm, { DlpEngine } from "@wasm-core";

// The TS parity reference is the REAL server module
// (packages/server/src/services/dlpFilter.ts) — loaded via a COMPUTED dynamic
// import on purpose: a static import would pull the server's whole module
// graph (logger, scopedPrisma, …) into the frontend `tsc --noEmit` program,
// where those files fail the frontend's stricter tsconfig. A non-literal
// dynamic import is opaque to tsc (typed via the local structural interface
// below) but resolves and transforms fine under vitest. `scanContent` already
// skips the disabled `eu_phone` entry, mirroring the DB-seeded
// isEnabled=false state. The reference must never be copied — it is the
// source of truth the WASM engine is pinned against.
interface TsMatch {
  type: string;
  index: number;
  length: number;
  matchedText: string;
}
interface TsResult {
  hasMatch: boolean;
  matches: TsMatch[];
  redactedText: string;
}
let scanContent: (text: string) => TsResult;

interface CorpusEntry {
  id: string;
  label: string;
  text: string;
  /** Informational only — the test asserts TS==WASM equality, not absolute truth. */
  expectTypes: string[];
}

// vitest keeps import.meta.url on a non-file scheme in workers, so the fixture
// and the .wasm bytes resolve from the package cwd (vitest runs with the
// package dir as cwd under `pnpm --filter frontend test`).
const PKG_ROOT = process.cwd();

const corpus = JSON.parse(
  readFileSync(resolve(PKG_ROOT, "../wasm-core/fixtures/corpus.json"), "utf8"),
) as CorpusEntry[];

const wasmBytes = readFileSync(
  resolve(PKG_ROOT, "../wasm-core/pkg/simmetric_wasm_core_bg.wasm"),
);

describe("DLP parity gate: TS reference vs WASM engine (fixed corpus)", () => {
  let engine: DlpEngine;

  beforeAll(async () => {
    // Same instantiation path as the app loader, minus the same-origin fetch:
    // in the test the .wasm bytes are read from disk (node env) and handed to
    // the wasm-bindgen glue directly.
    await initWasm({ module_or_path: wasmBytes });
    engine = new DlpEngine();
    // Load the TS reference through a computed dynamic import (see header):
    // the specifier is assembled at runtime from a package-relative base so
    // tsc cannot statically resolve it into the frontend program, while
    // vitest resolves it at runtime. The base is the package cwd (vitest runs
    // with the package dir as cwd under `pnpm --filter frontend test`), same
    // base the corpus/.wasm reads above use.
    const refSpecifier = resolve(PKG_ROOT, "../server/src/services/dlpFilter");
    const ref = (await import(/* @vite-ignore */ refSpecifier)) as {
      scanContent: (text: string) => TsResult;
    };
    scanContent = ref.scanContent;
  });

  it("corpus is the fixed gate corpus (>= 50 entries)", () => {
    expect(corpus.length).toBeGreaterThanOrEqual(50);
    const ids = new Set(corpus.map((e) => e.id));
    expect(ids.size).toBe(corpus.length);
  });

  for (const entry of corpus) {
    it(`${entry.id} — identical matches and redactedText (${entry.label})`, () => {
      const ts = scanContent(entry.text);
      const wasmMatches = engine.scan(entry.text) as unknown as TsMatch[];
      const wasmRedacted = engine.redact(entry.text);

      // Field-for-field equality on the matches array (type/index/length/
      // matchedText) — index/length are UTF-16 code-unit offsets on both
      // sides, so Unicode-before-match entries pin that conversion too.
      expect(wasmMatches).toEqual(ts.matches);
      expect(wasmRedacted).toBe(ts.redactedText);
      expect(wasmMatches.length > 0).toBe(ts.hasMatch);
    });
  }
});
