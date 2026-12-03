// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { clearToken, setToken } from "@/lib/auth-token";
import { useToken } from "@/hooks/use-token";

beforeEach(() => clearToken());

it("updates reactively when the token changes", () => {
  const { result } = renderHook(() => useToken());
  expect(result.current).toBeNull();

  act(() => setToken("abc"));
  expect(result.current).toBe("abc");

  act(() => clearToken());
  expect(result.current).toBeNull();
});
