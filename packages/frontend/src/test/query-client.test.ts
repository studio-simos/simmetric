// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { createQueryClient, shouldRetry } from "@/lib/query-client";

describe("query client", () => {
  it("uses the shared stale time", () => {
    expect(createQueryClient().getDefaultOptions().queries?.staleTime).toBe(30_000);
  });

  it("skips retries for auth and rate-limit errors", () => {
    expect(shouldRetry(0, { status: 401 })).toBe(false);
    expect(shouldRetry(0, { status: 403 })).toBe(false);
    expect(shouldRetry(0, { status: 429 })).toBe(false);
  });

  it("retries once for other failures", () => {
    expect(shouldRetry(0, { status: 500 })).toBe(true);
    expect(shouldRetry(1, { status: 500 })).toBe(false);
  });

  it("never retries the WASM load failure", () => {
    // The loader makes exactly one attempt and the shared normalizer cache
    // keeps the failure; a retry would only replay the rejection and multiply
    // the failed wasm request per mounted query.
    expect(shouldRetry(0, new Error("wasm-load-failed"))).toBe(false);
    expect(shouldRetry(0, new Error("HTTP 500"))).toBe(true);
  });
});
