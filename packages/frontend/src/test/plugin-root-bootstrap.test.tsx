// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-01, D-09) — the token gate on the manifest bootstrap.
 *
 * `RootComponent` pulls the whole router shell, so the effect is pinned through
 * the narrow hook it delegates to. The registry is driven through its public
 * seam (`apiGet` + the real store), never through a mock of the module under
 * test.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as api from "@/lib/api";
import { clearToken, setToken } from "@/lib/auth-token";
import { getManifestSnapshot, resetManifest } from "@/lib/plugin-manifest";
import { usePluginManifestBootstrap } from "@/routes/__root";

const ASSETS_BASE = "/api/plugin-assets/enterprise";

const ROUTE_ENTRY = {
  id: "sso-settings-panel",
  pluginId: "enterprise",
  slot: "app.route",
  moduleUrl: `${ASSETS_BASE}/sso-settings-panel.js`,
  routePath: "/sso",
  order: 10,
};

const FRONTEND_BLOCK = {
  seamVersion: 1,
  assetsBase: ASSETS_BASE,
  modules: [ROUTE_ENTRY],
};

beforeEach(() => {
  localStorage.clear();
  resetManifest();
});

afterEach(() => {
  clearToken();
  resetManifest();
  vi.restoreAllMocks();
});

describe("usePluginManifestBootstrap (D-09)", () => {
  it("does not fetch while the token is null", async () => {
    const fetchSpy = vi.spyOn(api, "apiGet");

    renderHook(() => usePluginManifestBootstrap());
    await act(async () => {});

    expect(fetchSpy).not.toHaveBeenCalled();
    // Absence is the only waiting state: the registry stays unknown, no render
    // change reaches the shell.
    expect(getManifestSnapshot().status).toBe("unknown");
  });

  it("fetches once when a token appears and logs out back to unknown", async () => {
    // Anti-vacuity: the fixture really declares one module.
    expect(FRONTEND_BLOCK.modules).toHaveLength(1);

    const fetchSpy = vi.spyOn(api, "apiGet").mockResolvedValue({ frontend: FRONTEND_BLOCK });

    renderHook(() => usePluginManifestBootstrap());
    await act(async () => {});
    expect(fetchSpy).not.toHaveBeenCalled();

    await act(async () => {
      setToken("test-token");
    });
    await act(async () => {});

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith("/enterprise/modules");
    expect(getManifestSnapshot().status).toBe("ready");

    await act(async () => {
      clearToken();
    });

    // Logout returns the registry to unknown: the catch-all stops mounting the
    // chunk on the next render.
    expect(getManifestSnapshot().status).toBe("unknown");
  });
});
