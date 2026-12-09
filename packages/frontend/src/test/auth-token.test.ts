// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  isDesktopShell: vi.fn<() => boolean>(),
  loadSessionToken: vi.fn<() => Promise<string | null>>(),
  saveSessionToken: vi.fn<(token: string) => Promise<void>>(),
  clearSessionToken: vi.fn<() => Promise<void>>(),
}));

vi.mock("@/lib/desktop-bridge", () => ({
  isDesktopShell: () => bridge.isDesktopShell(),
  loadSessionToken: () => bridge.loadSessionToken(),
  saveSessionToken: (token: string) => bridge.saveSessionToken(token),
  clearSessionToken: () => bridge.clearSessionToken(),
}));

import {
  TOKEN_STORAGE_KEY,
  clearToken,
  getToken,
  getTokenHydrated,
  hasToken,
  hydrateToken,
  resetTokenHydrationForTests,
  setToken,
  subscribeToken,
  subscribeTokenHydrated,
} from "@/lib/auth-token";

beforeEach(() => {
  localStorage.clear();
  bridge.isDesktopShell.mockReset();
  bridge.loadSessionToken.mockReset();
  bridge.saveSessionToken.mockReset();
  bridge.clearSessionToken.mockReset();
  resetTokenHydrationForTests();
});

describe("auth-token", () => {
  it("returns null without a stored token", () => expect(getToken()).toBeNull());

  it("stores and reads under the shared key", () => {
    setToken("abc");
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("abc");
    expect(getToken()).toBe("abc");
    expect(hasToken()).toBe(true);
  });

  it("clears the token", () => {
    setToken("abc");
    clearToken();
    expect(getToken()).toBeNull();
  });

  it("notifies subscribers on set and clear", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeToken(listener);
    setToken("abc");
    clearToken();
    unsubscribe();
    setToken("def");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("auth-token desktop hydration (G-265-1)", () => {
  function enterDesktopShell(): void {
    bridge.isDesktopShell.mockReturnValue(true);
    resetTokenHydrationForTests();
  }

  it("copies a stored keyring value into localStorage and notifies", async () => {
    enterDesktopShell();
    bridge.loadSessionToken.mockResolvedValue("jwt-keyring");
    const tokenListener = vi.fn();
    const hydrationListener = vi.fn();
    subscribeToken(tokenListener);
    subscribeTokenHydrated(hydrationListener);

    await hydrateToken();

    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("jwt-keyring");
    expect(getTokenHydrated()).toBe(true);
    expect(tokenListener).toHaveBeenCalled();
    expect(hydrationListener).toHaveBeenCalled();
  });

  it("overwrites a stale per-origin token: the keyring is authoritative", async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, "stale-port-token");
    enterDesktopShell();
    bridge.loadSessionToken.mockResolvedValue("fresh-keyring-token");

    await hydrateToken();

    // The read is never gated behind the non-empty localStorage value.
    expect(bridge.loadSessionToken).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("fresh-keyring-token");
  });

  it("leaves localStorage untouched on a null read and still settles", async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, "keep-me");
    enterDesktopShell();
    bridge.loadSessionToken.mockResolvedValue(null);

    await hydrateToken();

    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("keep-me");
    expect(getTokenHydrated()).toBe(true);
  });

  it("leaves localStorage untouched on a rejected read and still settles", async () => {
    localStorage.setItem(TOKEN_STORAGE_KEY, "keep-me");
    enterDesktopShell();
    bridge.loadSessionToken.mockRejectedValue(new Error("keyring unavailable"));

    await expect(hydrateToken()).resolves.toBeUndefined();

    expect(localStorage.getItem(TOKEN_STORAGE_KEY)).toBe("keep-me");
    expect(getTokenHydrated()).toBe(true);
  });

  it("mirrors setToken and clearToken back to the keyring", () => {
    enterDesktopShell();
    bridge.saveSessionToken.mockResolvedValue(undefined);
    bridge.clearSessionToken.mockResolvedValue(undefined);

    setToken("abc");
    expect(bridge.saveSessionToken).toHaveBeenCalledWith("abc");

    clearToken();
    expect(bridge.clearSessionToken).toHaveBeenCalled();
  });
});
