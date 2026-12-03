// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { withBase } from "@/lib/base-path";

// wasm-bindgen glue emitted by `pnpm wasm:build` (packages/wasm-core/pkg).
// The `@wasm-core` alias points at the glue; the .wasm bytes are NEVER passed
// through init() — they are fetched same-origin here and compiled manually,
// so air-gap deployments (NETWORK_EGRESS_BLOCKED=1) never leave the origin.
import initWasm, { DlpEngine, Normalizers } from "@wasm-core";

/** The wasm-bindgen module surface the frontend consumes. */
interface WasmCoreModule {
  DlpEngine: typeof DlpEngine;
  /**
   * Structural normalizers ported to WASM (Task 2 of the wasm-normalizers
   * plan): one method per ported TS function, snake_case in Rust exposed as
   * camelCase. Consumers call e.g. `module.normalizers.normalizeChatMessage(raw)`.
   */
  normalizers: Normalizers;
  ping: () => string;
}

export type WasmCoreLoadResult =
  | { ok: true; module: WasmCoreModule }
  | { ok: false; error: "wasm-load-failed" };

/** Same-origin, base-aware URL of the wasm binary copied into public/wasm. */
export function wasmCoreUrl(base: string): string {
  return withBase(base, "/wasm/simmetric_wasm_core_bg.wasm");
}

/**
 * Fetches the .wasm from the same origin ( honouring Vite's BASE_URL) and
 * instantiates it via the wasm-bindgen glue. Tries `instantiateStreaming`
 * first and falls back to manual bytes when the server does not answer with
 * `application/wasm`.
 *
 * Never throws across the app boundary: every failure — network, non-OK
 * status, wrong MIME, compile error — collapses to `{ ok: false }`. There is
 * no JS fallback by design (Q6=b): the server-side DLP gate stays
 * authoritative, and the consumer renders a localized error state.
 */
export async function loadWasmCore(): Promise<WasmCoreLoadResult> {
  const url = wasmCoreUrl(import.meta.env.BASE_URL);
  try {
    const response = await fetch(url);
    if (!response.ok) {
      console.warn(`[wasm-loader] ${url} answered HTTP ${response.status}, not the wasm binary.`);
      return { ok: false, error: "wasm-load-failed" };
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) {
      // A proxy or the SPA fallback answered with a page: the asset is missing
      // and compiling HTML would only collapse into the generic error.
      console.warn(
        `[wasm-loader] ${url} was served as HTML (${contentType}) — the wasm asset is missing.`,
      );
      return { ok: false, error: "wasm-load-failed" };
    }

    let compiled: WebAssembly.Module;
    if (contentType.includes("application/wasm")) {
      // compileStreaming consumes the body, so the fallback clone must be
      // taken BEFORE the attempt or the catch cannot read the bytes.
      const fallback = response.clone();
      try {
        compiled = await WebAssembly.compileStreaming(response);
      } catch {
        // Not actually streamable-compiled (wrong MIME sniffing etc.) —
        // fall through to the manual-bytes path below.
        compiled = await WebAssembly.compile(await fallback.arrayBuffer());
      }
    } else {
      const raw = await response.arrayBuffer();
      const bytes = new Uint8Array(raw);
      // wasm magic bytes (\0asm): anything else is a proxy error page or a
      // 200 with the wrong asset, never a module to compile.
      const isWasm =
        bytes.byteLength >= 8 &&
        bytes[0] === 0x00 &&
        bytes[1] === 0x61 &&
        bytes[2] === 0x73 &&
        bytes[3] === 0x6d;
      if (!isWasm) {
        console.warn(
          `[wasm-loader] ${url} did not return a wasm binary (content-type "${contentType}", ${bytes.byteLength} bytes).`,
        );
        return { ok: false, error: "wasm-load-failed" };
      }
      compiled = await WebAssembly.compile(raw);
    }

    await initWasm(compiled);
    return { ok: true, module: { DlpEngine, normalizers: new Normalizers(), ping: () => "pong" } };
  } catch (err) {
    // A transport failure (`fetch` rejects before any response, e.g.
    // net::ERR_QUIC_PROTOCOL_ERROR) has no status to report: name the URL and
    // the browser's own message so the app log is actionable.
    console.warn(
      `[wasm-loader] ${url}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { ok: false, error: "wasm-load-failed" };
  }
}
