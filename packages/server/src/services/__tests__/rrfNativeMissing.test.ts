// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Missing-addon contract for the native RRF loader (WASM RRF plan Task 4).
 *
 * Q6=b discipline: the server must fail LOUDLY at import time when the Rust
 * artifact is absent — never fall back to the TS reference (different ranking
 * semantics would then serve silently). These cases pin the failure message
 * (build command + every checked path) and the missing-exports arm, using the
 * exported `loadAddon(candidates)` seam so no real artifact is touched.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { loadAddon } from "../rrfNative";

function captureError(candidates: string[]): Error {
  try {
    loadAddon(candidates);
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(Error);
    return error as Error;
  }
  throw new Error("loadAddon did not throw — a silent fallback was introduced");
}

describe("rrfNative loader — missing artifact fails loud (no TS fallback)", () => {
  it("throws a descriptive error with the build command when rrf.node is absent", () => {
    const missing = join(tmpdir(), "simmetric-rrf-native-absent", "rrf.node");
    const error = captureError([missing]);

    expect(error.message).toMatch(/Native RRF addon not found/);
    expect(error.message).toMatch(/no TypeScript fallback/i);
    expect(error.message).toContain(
      "pnpm --filter @simmetric-chat/wasm-core-node build",
    );
    // The message must name the path(s) actually checked, or diagnosis is blind.
    expect(error.message).toContain(missing);
  });

  it("lists every checked candidate path", () => {
    const first = join(tmpdir(), "simmetric-rrf-native-absent", "a", "rrf.node");
    const second = join(tmpdir(), "simmetric-rrf-native-absent", "b", "rrf.node");
    const error = captureError([first, second]);

    expect(error.message).toContain(first);
    expect(error.message).toContain(second);
  });

  it("rejects an existing module that lacks the fuse/fuseWorkspaces exports", () => {
    const dir = mkdtempSync(join(tmpdir(), "simmetric-rrf-native-invalid-"));
    // A .js candidate is require()-able but is not an napi addon: the loader
    // must detect the missing exports instead of handing back a broken module.
    const fake = join(dir, "rrf.js");
    writeFileSync(fake, "module.exports = { fuse() {} };\n", "utf8");

    const error = captureError([fake]);

    expect(error.message).toContain("missing the fuse/fuseWorkspaces exports");
    expect(error.message).toContain(fake);
    expect(error.message).toContain(
      "pnpm --filter @simmetric-chat/wasm-core-node build",
    );
  });
});
