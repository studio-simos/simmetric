// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearSessionToken,
  isDesktopShell,
  isOauthLoopbackReady,
  loadSessionToken,
  openSystemBrowser,
  saveSessionToken,
} from "@/lib/desktop-bridge";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const invoke = vi.fn<Invoke>();

function installTauri(): void {
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
    invoke,
  };
}

function removeTauri(): void {
  delete (window as unknown as { __TAURI_INTERNALS__?: unknown })
    .__TAURI_INTERNALS__;
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
}

beforeEach(() => {
  invoke.mockReset();
  removeTauri();
});

afterEach(() => removeTauri());

describe("desktop-bridge", () => {
  it("reports no shell without the Tauri internals", () => {
    expect(isDesktopShell()).toBe(false);
  });

  it("does not use the removed global Tauri façade", async () => {
    (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
      core: { invoke },
    };

    expect(isDesktopShell()).toBe(false);
    await expect(loadSessionToken()).resolves.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("loads the session token through load_session_token", async () => {
    installTauri();
    invoke.mockResolvedValue("jwt-value");

    expect(isDesktopShell()).toBe(true);
    await expect(loadSessionToken()).resolves.toBe("jwt-value");
    expect(invoke).toHaveBeenCalledWith("load_session_token");
  });

  it("resolves a rejected invoke to null", async () => {
    installTauri();
    invoke.mockRejectedValue(new Error("transport down"));

    await expect(loadSessionToken()).resolves.toBeNull();
  });

  it("resolves a non-string answer to null", async () => {
    installTauri();
    invoke.mockResolvedValue(42);

    await expect(loadSessionToken()).resolves.toBeNull();
  });

  it("saves the token through save_session_token", async () => {
    installTauri();
    invoke.mockResolvedValue(undefined);

    await saveSessionToken("jwt-value");

    expect(invoke).toHaveBeenCalledWith("save_session_token", {
      token: "jwt-value",
    });
  });

  it("clears the token through clear_session_token", async () => {
    installTauri();
    invoke.mockResolvedValue(undefined);

    await clearSessionToken();

    expect(invoke).toHaveBeenCalledWith("clear_session_token");
  });

  it("swallows a rejected invoke on save and clear", async () => {
    installTauri();
    invoke.mockRejectedValue(new Error("keyring unavailable"));

    await expect(saveSessionToken("jwt-value")).resolves.toBeUndefined();
    await expect(clearSessionToken()).resolves.toBeUndefined();
  });

  it("is a no-op with no global", async () => {
    await expect(loadSessionToken()).resolves.toBeNull();
    await expect(saveSessionToken("jwt-value")).resolves.toBeUndefined();
    await expect(clearSessionToken()).resolves.toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("reports loopback readiness from oauth_loopback_ready on desktop", async () => {
    installTauri();
    invoke.mockResolvedValue(true);

    await expect(isOauthLoopbackReady()).resolves.toBe(true);
    expect(invoke).toHaveBeenCalledWith("oauth_loopback_ready");

    invoke.mockResolvedValue(false);
    await expect(isOauthLoopbackReady()).resolves.toBe(false);
  });

  it("resolves loopback readiness to false on rejected or non-boolean answers", async () => {
    installTauri();
    invoke.mockRejectedValue(new Error("loopback unavailable"));
    await expect(isOauthLoopbackReady()).resolves.toBe(false);

    invoke.mockResolvedValue("true");
    await expect(isOauthLoopbackReady()).resolves.toBe(false);
  });

  it("opens the system browser with the validated URL on desktop", async () => {
    installTauri();
    invoke.mockResolvedValue(undefined);

    await expect(openSystemBrowser("https://accounts.google.com/o/oauth2/v2/auth")).resolves.toBe(
      true,
    );
    expect(invoke).toHaveBeenCalledWith("open_system_browser", {
      url: "https://accounts.google.com/o/oauth2/v2/auth",
    });
  });

  it("rejects non-http(s) and empty URLs without invoking the shell", async () => {
    installTauri();

    for (const url of ["", "javascript:alert(1)", "file:///etc/passwd", "not a url"]) {
      await expect(openSystemBrowser(url)).resolves.toBe(false);
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it("resolves system-browser failure to false", async () => {
    installTauri();
    invoke.mockRejectedValue(new Error("xdg-open failed"));

    await expect(openSystemBrowser("https://accounts.google.com/auth")).resolves.toBe(false);
  });

  it("resolves both OAuth seams to false without the Tauri global", async () => {
    await expect(isOauthLoopbackReady()).resolves.toBe(false);
    await expect(openSystemBrowser("https://accounts.google.com/auth")).resolves.toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });
});
