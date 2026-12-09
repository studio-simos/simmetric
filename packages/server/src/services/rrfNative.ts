// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Native napi loader for the Rust RRF core (WASM RRF plan Task 3).
 *
 * The module is the server-side twin of the frontend `@wasm-core` loader: it
 * resolves `packages/wasm-core-node/native/rrf.node` (produced by
 * `pnpm --filter @simmetric-chat/wasm-core-node build`) and exposes typed
 * wrappers around the napi exports.
 *
 * Q6=b discipline: there is intentionally NO TypeScript fallback. If the
 * addon is missing or incomplete this module throws at import time with the
 * exact build command to run, so a deployment can never silently serve
 * different ranking semantics than the parity gate pin.
 *
 * Boundary strictness: the napi typed structs reject type-mismatched JS
 * inputs (e.g. a non-string `text`), whereas the wasm boundary coerces them
 * (`Option<String>` / `as_string()` -> `None`). Every call site of these
 * wrappers is typed, and the parity corpus is the contract, so no coercion is
 * performed here; do not pass structurally invalid values across this edge.
 */

import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";

import type { FTSResult } from "./ftsService";
import type {
  FusedEntry,
  FusedWorkspaceEntry,
  HybridSearchResult,
  VectorSearchResult,
} from "./hybridSearchService";

/** Plain-object inputs consumed by the napi structs (camelCase at the boundary). */
interface NativeMetadata {
  documentId?: string;
  documentName?: string;
  chunkText?: string;
}

interface NativeVectorResult {
  id?: string;
  text?: string;
  metadata?: NativeMetadata;
}

interface NativeFtsResult {
  chunkId?: string;
  documentId?: string;
  documentName?: string;
  chunkText?: string;
}

interface NativeHybridResult {
  chunkId?: string;
  documentId?: string;
  documentName?: string;
  chunkText?: string;
  source?: string;
}

/**
 * `fuseWorkspaces` receives the corpus sizes as one number per workspace id
 * (in `workspaceIds` order), matching the wasm wrapper's `Map` projection.
 * A missing/non-numeric entry is `NaN`, which the Rust core's `|| 1` guard
 * maps to divisor 1.
 */
interface NativeRrfAddon {
  fuse(
    vector: NativeVectorResult[],
    fts: NativeFtsResult[],
    k: number,
  ): FusedEntry[];
  fuseWorkspaces(
    perWorkspace: NativeHybridResult[][],
    workspaceIds: string[],
    corpusSizes: number[],
    k: number,
  ): FusedWorkspaceEntry[];
}

/**
 * Repo root resolved from this module's location. Works from both source
 * (`packages/server/src/services`) and compiled (`packages/server/dist/services`)
 * layouts: four levels up is the monorepo root in each case.
 */
const REPO_ROOT = resolve(__dirname, "../../../..");

/**
 * Dev/repo fallbacks, in the historical order. These stay for developers
 * running from a checkout; the installed desktop tree has no repo.
 */
const DEV_CANDIDATES = [
  join(REPO_ROOT, "packages", "wasm-core-node", "native", "rrf.node"),
  // `pnpm --filter server ...` runs with cwd=packages/server; a repo-root
  // cwd is the other common invocation. Both are accepted as fallbacks.
  resolve(process.cwd(), "packages", "wasm-core-node", "native", "rrf.node"),
  resolve(process.cwd(), "../wasm-core-node/native/rrf.node"),
];

/**
 * Candidate order for the installed desktop tree (TAURI-02, Pitfall 5):
 * `RRF_NATIVE_PATH` (the shell points it at `runtime/server/native/rrf.node`)
 * first, then the repo-relative dev fallbacks. The optional argument exists so
 * the dev order is assertable without mutating process.env after module load.
 *
 * @public — consumed by `rrfNativePath.test.ts` through a runtime `require`,
 * which knip cannot trace.
 */
export function nativeCandidates(
  override: string | undefined = process.env["RRF_NATIVE_PATH"],
): string[] {
  const trimmed = override?.trim();
  return trimmed ? [resolve(trimmed), ...DEV_CANDIDATES] : [...DEV_CANDIDATES];
}

const CANDIDATES = nativeCandidates();

/**
 * Resolve and load the addon from the first existing candidate.
 *
 * Exported for the missing-artifact unit test: passing an explicit candidate
 * list lets the suite prove the fail-loud contract without touching (or
 * deleting) the real artifact. No silent fallback exists on any path (Q6=b).
 */
export function loadAddon(candidates: readonly string[] = CANDIDATES): NativeRrfAddon {
  // Dev candidates keep the repo-root anchor that predates the desktop; an
  // installed-tree candidate (RRF_NATIVE_PATH) is anchored at its own
  // directory so resolution never depends on a monorepo absent from the
  // bundle. `sep` keeps the containment check on a path boundary.
  const requireFromRepo = createRequire(join(REPO_ROOT, "package.json"));
  const requireFor = (candidate: string) =>
    candidate === REPO_ROOT || candidate.startsWith(REPO_ROOT + sep)
      ? requireFromRepo
      : createRequire(join(dirname(candidate), "package.json"));
  const checked: string[] = [];
  for (const candidate of candidates) {
    if (checked.includes(candidate)) continue;
    let addon: Partial<NativeRrfAddon>;
    try {
      // Probe by loading instead of existsSync: fs is a commonly mocked module
      // in this suite (archiveTemplates.test.ts mocks existsSync → false), and
      // the loader must not be perturbed by an unrelated test's fs stub.
      addon = requireFor(candidate)(candidate) as Partial<NativeRrfAddon>;
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "MODULE_NOT_FOUND" || code === "ERR_MODULE_NOT_FOUND") {
        checked.push(candidate);
        continue;
      }
      throw new Error(
        `Native RRF addon at ${candidate} failed to load: ` +
          `${error instanceof Error ? error.message : String(error)}. ` +
          "Rebuild it with: pnpm --filter @simmetric-chat/wasm-core-node build",
        { cause: error },
      );
    }
    if (typeof addon.fuse !== "function" || typeof addon.fuseWorkspaces !== "function") {
      throw new Error(
        `Native RRF addon at ${candidate} is missing the fuse/fuseWorkspaces exports. ` +
          "Rebuild it with: pnpm --filter @simmetric-chat/wasm-core-node build",
      );
    }
    return addon as NativeRrfAddon;
  }

  throw new Error(
    "Native RRF addon not found (packages/wasm-core-node/native/rrf.node). " +
      "There is no TypeScript fallback by design. Build it first:\n" +
      "  pnpm --filter @simmetric-chat/wasm-core-node build\n" +
      `Checked paths:\n${checked.map((p) => `  - ${p}`).join("\n")}`,
  );
}

const addon = loadAddon();

/**
 * TS/native parity wrapper for `rrfFuse`. Inputs keep the exact TS shapes
 * (`VectorSearchResult[]` / `FTSResult[]`); the napi structs ignore fields
 * outside the parity contract (`score`, `rank`) exactly like the wasm
 * binding's dynamic reads.
 */
export function fuse(
  vectorResults: VectorSearchResult[],
  ftsResults: FTSResult[],
  k: number,
): FusedEntry[] {
  return addon.fuse(vectorResults, ftsResults, k);
}

/**
 * TS/native parity wrapper for `rrfFuseWorkspaces`. The corpus-size `Map` is
 * flattened to one value per workspace id, reproducing the wasm wrapper's
 * `corpus_size_at` lookup (`Map.get(id)` -> number or `NaN`).
 */
export function fuseWorkspaces(
  perWorkspaceResults: HybridSearchResult[][],
  workspaceIds: string[],
  corpusSizes: Map<string, number>,
  k: number,
): FusedWorkspaceEntry[] {
  const sizes = workspaceIds.map((workspaceId) => {
    const size = corpusSizes.get(workspaceId);
    return typeof size === "number" ? size : Number.NaN;
  });
  return addon.fuseWorkspaces(perWorkspaceResults, workspaceIds, sizes, k);
}
