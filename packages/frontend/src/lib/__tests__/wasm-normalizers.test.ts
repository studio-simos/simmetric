// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadWasmCore } from "@/lib/wasm-loader";

vi.mock("@/lib/wasm-loader", () => ({
  loadWasmCore: vi.fn(),
}));

const loadMock = vi.mocked(loadWasmCore);

function fakeNormalizers() {
  return {
    normalizeChatList(raw: unknown) {
      return Array.isArray(raw) ? raw : [];
    },
    chatTimestamp(value: unknown) {
      return typeof value === "number" ? value : 0;
    },
    free() {},
  };
}

// getWasmNormalizers memoizes the load in a module-level promise, so each
// test re-imports a fresh module after resetModules.
async function freshModule() {
  vi.resetModules();
  return import("@/lib/wasm-normalizers");
}

describe("wasm-normalizers", () => {
  beforeEach(() => {
    loadMock.mockReset();
  });

  it("returns working normalizers on the success path", async () => {
    const normalizers = fakeNormalizers();
    loadMock.mockResolvedValue({ ok: true, module: { normalizers } as never });

    const { getWasmNormalizers } = await freshModule();
    const result = await getWasmNormalizers();

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.normalizers).toBe(normalizers);
      // A real call returns the expected shape — the object is usable, not opaque.
      expect(result.normalizers.normalizeChatList([{ id: "c1" }])).toEqual([{ id: "c1" }]);
      expect(result.normalizers.chatTimestamp(1234)).toBe(1234);
    }
  });

  it("returns a typed error — never throws — on the failure path", async () => {
    loadMock.mockResolvedValue({ ok: false, error: "wasm-load-failed" });

    const { getWasmNormalizers, WASM_LOAD_FAILED } = await freshModule();
    await expect(getWasmNormalizers()).resolves.toEqual({
      ok: false,
      error: "wasm-load-failed",
    });
    expect(WASM_LOAD_FAILED).toBe("wasm-load-failed");
  });

  it("does not invoke any TS fallback when the loader fails", async () => {
    loadMock.mockResolvedValue({ ok: false, error: "wasm-load-failed" });

    const { getWasmNormalizers } = await freshModule();
    const result = await getWasmNormalizers();

    expect(result.ok).toBe(false);
    // Only the loader is consulted: one call, and no normalizer object exists
    // on the failure arm to silently substitute the TS reference with.
    expect(loadMock).toHaveBeenCalledTimes(1);
  });

  it("memoizes the loader across calls within one module instance", async () => {
    const normalizers = fakeNormalizers();
    loadMock.mockResolvedValue({ ok: true, module: { normalizers } as never });

    const { getWasmNormalizers } = await freshModule();
    const first = await getWasmNormalizers();
    const second = await getWasmNormalizers();

    expect(loadMock).toHaveBeenCalledTimes(1);
    if (first.ok && second.ok) expect(second.normalizers).toBe(first.normalizers);
  });

  it("performs exactly one load attempt across repeated calls after a failure", async () => {
    loadMock.mockResolvedValue({ ok: false, error: "wasm-load-failed" });

    const { getWasmNormalizers } = await freshModule();
    const first = await getWasmNormalizers();
    const second = await getWasmNormalizers();

    // The failure is sticky for the page session: a retry/consumer must not
    // issue another fetch (the old code dropped the cache and re-attempted).
    expect(first).toEqual({ ok: false, error: "wasm-load-failed" });
    expect(second).toEqual({ ok: false, error: "wasm-load-failed" });
    expect(loadMock).toHaveBeenCalledTimes(1);
  });

  it("recognizes the wasm load error on an Error instance", async () => {
    const { isWasmLoadError, WASM_LOAD_FAILED } = await freshModule();

    expect(isWasmLoadError(new Error(WASM_LOAD_FAILED))).toBe(true);
    expect(isWasmLoadError(new Error("HTTP 500"))).toBe(false);
    expect(isWasmLoadError("wasm-load-failed")).toBe(false);
  });
});
