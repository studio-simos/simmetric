// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 265 plan 02 (TAURI-02, Pitfall 5) — the installed-tree native RRF
 * resolver. The repo-relative candidates do not exist in the desktop bundle,
 * so the shell sets RRF_NATIVE_PATH to runtime/server/native/rrf.node. The
 * override must be candidate #0; the three dev candidates stay, in order, as
 * fallbacks; the fail-loud contract (no TypeScript fallback by design) stays.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ORIGINAL_RRF_NATIVE_PATH = process.env.RRF_NATIVE_PATH;
const REPO_ROOT = path.resolve(__dirname, "../../../..");

type RrfModule = typeof import("../services/rrfNative");

describe("RRF native resolver — installed layout (TAURI-02, Pitfall 5)", () => {
  let tmpDir: string;
  let fakeAddon: string;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rrf-native-path-"));
    // A .js stand-in carrying the required exports; .node would dlopen.
    fakeAddon = path.join(tmpDir, "rrf.fake.js");
    fs.writeFileSync(
      fakeAddon,
      "module.exports = { fuse() { return []; }, fuseWorkspaces() { return []; } };\n",
    );
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  afterEach(() => {
    if (ORIGINAL_RRF_NATIVE_PATH === undefined) {
      delete process.env.RRF_NATIVE_PATH;
    } else {
      process.env.RRF_NATIVE_PATH = ORIGINAL_RRF_NATIVE_PATH;
    }
    jest.resetModules();
  });

  /**
   * Fresh require with the fake addon on RRF_NATIVE_PATH: the module-level
   * `loadAddon()` must succeed or the import itself throws.
   */
  function freshModule(): RrfModule {
    jest.resetModules();
    process.env.RRF_NATIVE_PATH = fakeAddon;
    return require("../services/rrfNative") as RrfModule;
  }

  it("puts RRF_NATIVE_PATH first in the default candidate list", () => {
    const mod = freshModule();
    const candidates = mod.nativeCandidates();

    expect(candidates[0]).toBe(path.resolve(fakeAddon));
    expect(candidates[1]).toBe(
      path.join(REPO_ROOT, "packages", "wasm-core-node", "native", "rrf.node"),
    );
  });

  it("loads the addon from RRF_NATIVE_PATH", () => {
    const mod = freshModule();
    const addon = mod.loadAddon();

    expect(typeof addon.fuse).toBe("function");
    expect(typeof addon.fuseWorkspaces).toBe("function");
  });

  it("keeps the three dev candidates in order when the override is unset/empty", () => {
    const mod = freshModule();

    expect(mod.nativeCandidates("")).toEqual([
      path.join(REPO_ROOT, "packages", "wasm-core-node", "native", "rrf.node"),
      path.resolve(
        process.cwd(),
        "packages",
        "wasm-core-node",
        "native",
        "rrf.node",
      ),
      path.resolve(process.cwd(), "../wasm-core-node/native/rrf.node"),
    ]);
  });

  it("still fails loud when no candidate exists", () => {
    const mod = freshModule();
    const missing = path.join(tmpDir, "missing.node");

    expect(() => mod.loadAddon([missing])).toThrow(
      /no TypeScript fallback by design/,
    );
    expect(() => mod.loadAddon([missing])).toThrow(
      /pnpm --filter @simmetric-chat\/wasm-core-node build/,
    );
  });
});
