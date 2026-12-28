// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @ts-nocheck
// Dep-pin enforcement (D-05).
// graphology + graphology-communities-louvain must be pinned to EXACT versions
// (0.26.0 + 2.0.2). A dep bump that adds a caret/tilde or changes the version
// FAILS this test — surfacing the non-determinism risk at CI time.
import fs from "fs";
import path from "path";
import { describe, it, expect } from "@jest/globals";

describe("wiki-graph dep pin (D-05)", () => {
  const pkgPath = path.resolve(__dirname, "../../package.json");
  const workspacePath = path.resolve(__dirname, "../../../../pnpm-workspace.yaml");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
  const deps = pkg.dependencies || {};

  // The manifests declare `catalog:` for shared deps (CAT-01); resolve the
  // default catalog entry from pnpm-workspace.yaml so the exact-pin guarantee
  // follows the version wherever it is declared.
  function catalogVersion(name: string): string | undefined {
    const lines = fs.readFileSync(workspacePath, "utf-8").split(/\r?\n/);
    const start = lines.findIndex((l) => /^catalog:\s*$/.test(l));
    if (start === -1) return undefined;
    for (let i = start + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (!/^\s/.test(line)) break;
      const m = line.match(
        /^\s+(?:"([^"]+)"|'([^']+)'|([^:\s]+)):\s*(?:"([^"]+)"|'([^']+)'|([^#\s]+))/,
      );
      if (!m) continue;
      const key = m[1] ?? m[2] ?? m[3];
      const value = m[4] ?? m[5] ?? m[6];
      if (key === name) return value;
    }
    return undefined;
  }

  function pinned(name: string): string | undefined {
    const declared = deps[name];
    return declared === "catalog:" ? catalogVersion(name) : declared;
  }

  it("graphology is pinned to exactly 0.26.0 (no caret/tilde)", () => {
    expect(pinned("graphology")).toBe("0.26.0");
  });

  it("graphology-communities-louvain is pinned to exactly 2.0.2 (no caret/tilde)", () => {
    expect(pinned("graphology-communities-louvain")).toBe("2.0.2");
  });

  it("neither dep uses a semver range operator (^/~/>=)", () => {
    expect(pinned("graphology")).toBeDefined();
    expect(pinned("graphology-communities-louvain")).toBeDefined();
    expect(pinned("graphology")).not.toMatch(/^[\^~>=]/);
    expect(pinned("graphology-communities-louvain")).not.toMatch(/^[\^~>=]/);
  });
});