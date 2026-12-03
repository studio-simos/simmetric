// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { currentNonce, registerNonceSource } from "../lib/csp-nonce";

const PACKAGE_ROOT = process.cwd();

describe("CSP nonce seam (Phase 252 / D-06)", () => {
  it("returns undefined before a source is registered", () => {
    expect(currentNonce()).toBeUndefined();
  });

  it("returns the value of the registered source", () => {
    registerNonceSource(() => "nonce-abc");
    expect(currentNonce()).toBe("nonce-abc");
  });

  it("the pure seam imports nothing from the Node runtime", () => {
    const source = readFileSync(join(PACKAGE_ROOT, "src/lib/csp-nonce.ts"), "utf8");
    expect(source).not.toMatch(/\bnode:/);
  });
});
