// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Native parity gate (Task 3 of the WASM RRF plan): run the SAME corpus that
 * pins the wasm binding against the native napi addon and the real TS
 * reference functions in `hybridSearchService.ts`.
 *
 * Comparisons go through JSON.stringify on both sides, so they pin deep
 * equality INCLUDING object key order and the omission of absent optional
 * keys. The suite is Postgres-free and network-free: the mocks below mirror
 * `rrfFuse.test.ts` and keep the server module graph inert.
 *
 * Requires `packages/wasm-core-node/native/rrf.node`. Turbo wires it as a
 * dependency of the server `test` task; a direct `pnpm --filter server test`
 * needs `pnpm --filter @simmetric-chat/wasm-core-node build` first.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

jest.mock("../ftsService", () => ({
  ftsSearch: jest.fn(),
  initPostgreSQLFTS: jest.fn(),
}));

jest.mock("../../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    COLLECTOR_URL: "http://localhost:3210",
  })),
}));

jest.mock("../systemConfigService", () => ({
  getSetting: jest.fn().mockResolvedValue({ value: undefined }),
}));

jest.mock("../../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("axios", () => ({
  post: jest.fn(),
  get: jest.fn(),
  create: jest.fn(() => ({ post: jest.fn(), get: jest.fn() })),
}));

jest.mock("../../utils/prisma", () => ({
  __esModule: true,
  default: {
    workspace: { findUnique: jest.fn() },
    document: { findMany: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  },
}));

jest.mock("../rerankService", () => ({
  rerankCandidates: jest.fn(),
}));

import { rrfFuse, rrfFuseWorkspaces } from "../hybridSearchService";
import { fuse as nativeFuse, fuseWorkspaces as nativeFuseWorkspaces } from "../rrfNative";

interface CorpusEntry {
  /** JSON-able argument list, e.g. [vectorResults, ftsResults, k]. */
  input: unknown[];
  note: string;
}
interface CorpusGroup {
  function: string;
  entries: CorpusEntry[];
}

// __dirname = packages/server/src/services/__tests__ -> four levels up is
// packages/, then the wasm-core fixture (same file the wasm parity gate uses).
const CORPUS_PATH = resolve(
  __dirname,
  "../../../../wasm-core/fixtures/rrf-corpus.json",
);
const corpus = JSON.parse(readFileSync(CORPUS_PATH, "utf8")) as CorpusGroup[];

/**
 * The corpus stores the `Map<string, number>` argument as `[id, size]` pairs
 * so the fixture stays JSON; `null` encodes `Number.NaN` (JSON cannot carry
 * NaN). Both references receive the same real Map.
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

describe("RRF parity gate: TS reference vs native napi addon (corpus)", () => {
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
      it(`${fn}[${index}] — TS output === native output (${entry.note})`, () => {
        const args = toCallArgs(fn, entry.input);

        let tsResult: unknown;
        let nativeResult: unknown;
        if (fn === "rrfFuse") {
          tsResult = rrfFuse(
            args[0] as Parameters<typeof rrfFuse>[0],
            args[1] as Parameters<typeof rrfFuse>[1],
            args[2] as number,
          );
          nativeResult = nativeFuse(
            args[0] as Parameters<typeof nativeFuse>[0],
            args[1] as Parameters<typeof nativeFuse>[1],
            args[2] as number,
          );
        } else {
          tsResult = rrfFuseWorkspaces(
            args[0] as Parameters<typeof rrfFuseWorkspaces>[0],
            args[1] as string[],
            args[2] as Parameters<typeof rrfFuseWorkspaces>[2],
            args[3] as number,
          );
          nativeResult = nativeFuseWorkspaces(
            args[0] as Parameters<typeof nativeFuseWorkspaces>[0],
            args[1] as string[],
            args[2] as Parameters<typeof nativeFuseWorkspaces>[2],
            args[3] as number,
          );
        }

        // JSON.stringify pins deep equality AND object key order; absent
        // optional keys must be omitted on both sides.
        expect(JSON.stringify(nativeResult)).toBe(JSON.stringify(tsResult));
      });
    }
  }
});
