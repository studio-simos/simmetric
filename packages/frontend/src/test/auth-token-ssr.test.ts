// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { describe, expect, it } from "vitest";

import { clearToken, getToken, hasToken, setToken } from "@/lib/auth-token";

describe("auth-token without window", () => {
  it("returns null, reports no token and never throws", () => {
    expect(typeof window).toBe("undefined");
    expect(getToken()).toBeNull();
    expect(hasToken()).toBe(false);
    expect(() => setToken("abc")).not.toThrow();
    expect(() => clearToken()).not.toThrow();
    expect(getToken()).toBeNull();
  });
});
