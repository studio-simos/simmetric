// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  TOKEN_STORAGE_KEY,
  clearToken,
  getToken,
  hasToken,
  setToken,
  subscribeToken,
} from "@/lib/auth-token";

describe("auth-token", () => {
  beforeEach(() => localStorage.clear());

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
