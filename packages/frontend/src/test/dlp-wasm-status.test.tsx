// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// The component must read the shared normalizer cache, never the loader
// directly: one attempt for the whole page session, even when the query hooks
// also asked for the normalizers.
vi.mock("@/lib/wasm-loader", () => ({ loadWasmCore: vi.fn() }));

/**
 * The normalizer cache is module-level state, so each test starts from a fresh
 * module graph (and re-initializes i18n in that graph for the component).
 */
async function fresh() {
  vi.resetModules();
  await import("@/i18n");
  const { loadWasmCore } = await import("@/lib/wasm-loader");
  const { getWasmNormalizers } = await import("@/lib/wasm-normalizers");
  const { DlpWasmStatus } = await import("@/components/settings/dlp-wasm-status");
  return { loadWasmCore: vi.mocked(loadWasmCore), getWasmNormalizers, DlpWasmStatus };
}

describe("DlpWasmStatus", () => {
  it("mostra lo stato di errore dalla cache condivisa senza un secondo fetch", async () => {
    const { loadWasmCore, getWasmNormalizers, DlpWasmStatus } = await fresh();
    loadWasmCore.mockResolvedValue({ ok: false, error: "wasm-load-failed" } as never);

    render(<DlpWasmStatus />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/WebAssembly non caricato/i);

    // A later consumer (a query hook) reuses the same settled failure instead
    // of issuing another wasm fetch.
    await expect(getWasmNormalizers()).resolves.toEqual({
      ok: false,
      error: "wasm-load-failed",
    });
    expect(loadWasmCore).toHaveBeenCalledTimes(1);
  });

  it("non mostra nulla quando il caricamento riesce", async () => {
    const { loadWasmCore, DlpWasmStatus } = await fresh();
    loadWasmCore.mockResolvedValue({
      ok: true,
      module: { normalizers: { free() {} } },
    } as never);

    render(<DlpWasmStatus />);

    await waitFor(() => expect(loadWasmCore).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
