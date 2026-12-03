// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The wasm-bindgen glue is mocked: the loader must hand it a compiled
// WebAssembly.Module, never a URL — the bytes come from the same-origin
// fetch the test asserts on.
vi.mock("@wasm-core", () => {
  class FakeDlpEngine {
    scan(_text: string) {
      return [];
    }
    redact(text: string) {
      return text;
    }
    free() {}
  }
  class FakeNormalizers {
    free() {}
  }
  return {
    default: vi.fn(async () => ({})),
    DlpEngine: FakeDlpEngine,
    Normalizers: FakeNormalizers,
    ping: () => "pong",
  };
});

import { loadWasmCore, wasmCoreUrl } from "@/lib/wasm-loader";

// Valid empty wasm module (magic + version), so both the streaming and the
// manual-bytes paths can really compile it without loading the 880 KiB binary.
const WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

function wasmResponse(contentType = "application/wasm") {
  return new Response(WASM_BYTES, { status: 200, headers: { "content-type": contentType } });
}

describe("wasm-loader", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds a same-origin root-relative URL from the Vite base", () => {
    const url = wasmCoreUrl("/");
    expect(url).toBe("/wasm/simmetric_wasm_core_bg.wasm");
    // Never an absolute/external URL: air-gap deployments must stay same-origin.
    expect(url).not.toMatch(/^[a-z][a-z0-9+.-]*:\/\//i);
    expect(wasmCoreUrl("/next/")).toBe("/next/wasm/simmetric_wasm_core_bg.wasm");
  });

  it("fetches the .wasm same-origin and returns the module with a DlpEngine factory", async () => {
    fetchMock.mockResolvedValue(wasmResponse());

    const result = await loadWasmCore();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const calledUrl = fetchMock.mock.calls[0]?.[0];
    expect(typeof calledUrl).toBe("string");
    expect((calledUrl as string).startsWith("/")).toBe(true);
    expect((calledUrl as string).endsWith("/wasm/simmetric_wasm_core_bg.wasm")).toBe(true);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(typeof result.module.DlpEngine).toBe("function");
      const engine = new result.module.DlpEngine();
      expect(engine.redact("secret")).toBe("secret");
      expect(engine.scan("secret")).toEqual([]);
      expect(typeof result.module.normalizers).toBe("object");
      expect(result.module.normalizers).not.toBeNull();
    }
  });

  it("falls back to manual bytes when the content type is not application/wasm", async () => {
    fetchMock.mockResolvedValue(wasmResponse("application/octet-stream"));

    const result = await loadWasmCore();

    expect(result.ok).toBe(true);
  });

  it("returns a typed error — never throws — when the fetch fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // A transport failure (QUIC/HTTP3, blocked egress) rejects before any
      // response: the loader must name the URL and the browser's message.
      fetchMock.mockRejectedValue(new TypeError("network egress blocked"));

      await expect(loadWasmCore()).resolves.toEqual({ ok: false, error: "wasm-load-failed" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("network egress blocked");
    } finally {
      warn.mockRestore();
    }
  });

  it("returns a typed error — never throws — on a non-OK response", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fetchMock.mockResolvedValue(new Response("not found", { status: 404 }));

      await expect(loadWasmCore()).resolves.toEqual({ ok: false, error: "wasm-load-failed" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("404");
    } finally {
      warn.mockRestore();
    }
  });

  it("diagnostica un 200 servito come HTML invece del wasm", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fetchMock.mockResolvedValue(
        new Response("<!doctype html><html><body>app shell</body></html>", {
          status: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );

      await expect(loadWasmCore()).resolves.toEqual({ ok: false, error: "wasm-load-failed" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("text/html");
    } finally {
      warn.mockRestore();
    }
  });

  it("rifiuta un body non wasm sul percorso manuale senza lanciare", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      fetchMock.mockResolvedValue(
        new Response("<html>not a wasm binary</html>", {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        }),
      );

      await expect(loadWasmCore()).resolves.toEqual({ ok: false, error: "wasm-load-failed" });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain("application/octet-stream");
    } finally {
      warn.mockRestore();
    }
  });

  it("recupera da un compileStreaming fallito che ha consumato il body", async () => {
    // Regression: `compileStreaming(response)` consumes the body, so a clone
    // taken in the catch is unusable. The loader must clone BEFORE compiling.
    const compileStreaming = vi
      .spyOn(WebAssembly, "compileStreaming")
      .mockImplementation(async (source: Response | PromiseLike<Response>) => {
        const response = await source;
        await response.arrayBuffer();
        throw new TypeError("streamed compile failed");
      });
    try {
      fetchMock.mockResolvedValue(wasmResponse());

      const result = await loadWasmCore();

      expect(compileStreaming).toHaveBeenCalledTimes(1);
      expect(result.ok).toBe(true);
    } finally {
      compileStreaming.mockRestore();
    }
  });
});
