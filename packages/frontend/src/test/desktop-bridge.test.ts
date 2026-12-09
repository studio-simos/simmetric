// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearSessionToken,
  isDesktopShell,
  loadSessionToken,
  saveSessionToken,
} from "@/lib/desktop-bridge";

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

const invoke = vi.fn<Invoke>();

function installTauri(): void {
  (window as unknown as { __TAURI__?: unknown }).__TAURI__ = { core: { invoke } };
}

function removeTauri(): void {
  delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
}

beforeEach(() => {
  invoke.mockReset();
  removeTauri();
});

afterEach(() => removeTauri());

describe("desktop-bridge", () => {
  it("reports no shell without the Tauri global", () => {
    expect(isDesktopShell()).toBe(false);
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
});
