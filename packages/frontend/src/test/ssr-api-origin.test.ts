// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * todo 2026-11-29 (256 WR-02): the SSR origin used to have only a development
 * default and no image ENV, so a deployment outside the two compose files
 * failed open on first paint in silence. The image now declares the all-in-one
 * loopback and a missing value warns once in production.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

async function loadModule() {
  vi.resetModules();
  return await import("@/lib/ssr-api-origin.server");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveSsrApiOrigin", () => {
  it("returns the configured origin untouched", async () => {
    const { resolveSsrApiOrigin } = await loadModule();
    expect(resolveSsrApiOrigin({ SSR_API_ORIGIN: "http://server:3000" })).toBe(
      "http://server:3000",
    );
  });

  it("falls back to the loopback origin and warns exactly once in production", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { resolveSsrApiOrigin, SSR_API_ORIGIN_FALLBACK } = await loadModule();

    expect(resolveSsrApiOrigin({ NODE_ENV: "production" })).toBe(SSR_API_ORIGIN_FALLBACK);
    expect(resolveSsrApiOrigin({ NODE_ENV: "production" })).toBe(SSR_API_ORIGIN_FALLBACK);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("SSR_API_ORIGIN");
  });

  it("stays silent outside production", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { resolveSsrApiOrigin } = await loadModule();

    resolveSsrApiOrigin({ NODE_ENV: "test" });

    expect(warn).not.toHaveBeenCalled();
  });
});
