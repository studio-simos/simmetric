// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { beforeAll, describe, expect, it, vi } from "vitest";

import initWasm, * as wasmCore from "@wasm-core";

// Parity harness for the RRF core (Task 2 of
// docs/superpowers/plans/2026-11-12-wasm-rrf-server.md). Each corpus entry
// pins the REAL TS reference functions from
// `packages/server/src/services/hybridSearchService.ts` against their WASM
// bindings: the outputs must be deep-equal INCLUDING object key order, so the
// comparison goes through JSON.stringify on both sides.
//
// The TS module imports Prisma/axios/collector singletons at module scope.
// The mocks below (registered with vi.doMock before the dynamic import, since
// the import is computed and cannot be statically hoisted) mirror the jest
// skeleton in the server's rrfFuse.test.ts and keep this suite Postgres-free
// and network-free. The reference is NEVER copied — it is the source of truth.

interface CorpusEntry {
  /** JSON-able argument list, e.g. [vectorResults, ftsResults, k]. */
  input: unknown[];
  note: string;
}
interface CorpusGroup {
  function: string;
  entries: CorpusEntry[];
}

type TsFunction = (...args: unknown[]) => unknown;
interface TsRrfReference {
  rrfFuse: TsFunction;
  rrfFuseWorkspaces: TsFunction;
}

interface WasmRrf {
  rrfFuse: TsFunction;
  rrfFuseWorkspaces: TsFunction;
}

// vitest runs with the package dir as cwd under `pnpm --filter frontend test`
// (same base the other parity harnesses use).
const PKG_ROOT = process.cwd();
const SERVER_SRC = resolve(PKG_ROOT, "../server/src");

const corpus = JSON.parse(
  readFileSync(resolve(PKG_ROOT, "../wasm-core/fixtures/rrf-corpus.json"), "utf8"),
) as CorpusGroup[];

const wasmBytes = readFileSync(
  resolve(PKG_ROOT, "../wasm-core/pkg/simmetric_wasm_core_bg.wasm"),
);

async function loadTsReference(): Promise<TsRrfReference> {
  // Keep the server module graph inert (Postgres-free, network-free).
  // `rrfNative` calls `loadAddon()` at import time and throws when
  // packages/wasm-core-node/native/rrf.node is absent. This suite only needs
  // the exported TS reference (`rrfFuse` / `rrfFuseWorkspaces`, which never
  // touch `rrfNative`), so stub the module and keep the suite independent of
  // the native artifact — the frontend `test` turbo task has no
  // `@simmetric-chat/wasm-core-node#build` edge.
  vi.doMock(resolve(SERVER_SRC, "services/rrfNative"), () => ({
    fuse: vi.fn(),
    fuseWorkspaces: vi.fn(),
  }));
  vi.doMock(resolve(SERVER_SRC, "services/ftsService"), () => ({
    ftsSearch: vi.fn(),
    initPostgreSQLFTS: vi.fn(),
  }));
  vi.doMock(resolve(SERVER_SRC, "config/env"), () => ({
    getEnv: vi.fn(() => ({
      JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
      NODE_ENV: "test",
      SERVER_PORT: 3000,
      COLLECTOR_URL: "http://localhost:3210",
      COLLECTOR_SECRET: "test-secret",
    })),
  }));
  vi.doMock(resolve(SERVER_SRC, "services/systemConfigService"), () => ({
    getSetting: vi.fn(async () => ({ value: undefined })),
  }));
  vi.doMock(resolve(SERVER_SRC, "utils/logger"), () => ({
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    },
  }));
  vi.doMock(resolve(SERVER_SRC, "utils/prisma"), () => ({
    __esModule: true,
    default: {
      workspace: { findUnique: vi.fn() },
      document: { findMany: vi.fn(async () => []) },
      $queryRaw: vi.fn(async () => []),
    },
  }));
  vi.doMock(resolve(SERVER_SRC, "services/rerankService"), () => ({
    rerankCandidates: vi.fn(),
  }));
  vi.doMock("axios", () => ({
    default: { post: vi.fn(), get: vi.fn(), create: vi.fn() },
  }));
  vi.doMock("@prisma/client", () => ({
    Prisma: { join: vi.fn(), raw: vi.fn() },
  }));

  // A computed specifier keeps the server module out of the frontend `tsc`
  // program (same pattern as dlp-parity.test.ts) while vitest resolves and
  // transforms it at runtime.
  const specifier = resolve(SERVER_SRC, "services/hybridSearchService");
  return (await import(/* @vite-ignore */ specifier)) as TsRrfReference;
}

/**
 * The corpus stores the `Map<string, number>` argument as `[id, size]` pairs
 * so the fixture stays JSON; `null` encodes `Number.NaN` (JSON cannot carry
 * NaN). Both the TS reference and the WASM binding receive the same real Map.
 */
function toCallArgs(fn: string, input: unknown[]): unknown[] {
  if (fn !== "rrfFuseWorkspaces") return input;
  const [perWorkspace, workspaceIds, pairs, k] = input;
  const corpusSizes = new Map(
    (pairs as Array<[string, number | null]>).map(([id, size]) => [
      id,
      size === null ? Number.NaN : size,
    ]),
  );
  return [perWorkspace, workspaceIds, corpusSizes, k];
}

describe("RRF parity gate: TS reference vs WASM (corpus)", () => {
  let tsReference: TsRrfReference;
  let wasm: WasmRrf;

  beforeAll(async () => {
    await initWasm({ module_or_path: wasmBytes });
    tsReference = await loadTsReference();
    wasm = wasmCore as unknown as WasmRrf;
  });

  it("corpus covers exactly the two fusion variants", () => {
    expect(corpus.map((group) => group.function).sort()).toEqual([
      "rrfFuse",
      "rrfFuseWorkspaces",
    ]);
    for (const group of corpus) {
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
    for (const [index, entry] of group.entries.entries()) {
      it(`${fn}[${index}] — TS output === WASM output (${entry.note})`, () => {
        const tsFn = fn === "rrfFuse" ? tsReference.rrfFuse : tsReference.rrfFuseWorkspaces;
        const wasmFn = fn === "rrfFuse" ? wasm.rrfFuse : wasm.rrfFuseWorkspaces;
        if (typeof tsFn !== "function") throw new Error(`TS reference not loaded for ${fn}`);
        if (typeof wasmFn !== "function") throw new Error(`WASM binding not present for ${fn}`);

        const args = toCallArgs(fn, entry.input);
        const tsResult = tsFn(...args);
        const wasmResult = wasmFn(...args);
        // JSON.stringify pins deep equality AND object key order.
        expect(JSON.stringify(wasmResult)).toBe(JSON.stringify(tsResult));
      });
    }
  }
});
