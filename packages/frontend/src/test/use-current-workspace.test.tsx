// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";

import { useCurrentWorkspace } from "@/hooks/use-current-workspace";

beforeEach(() => localStorage.clear());

const workspaces = [
  { id: "w1", name: "A" },
  { id: "w2", name: "B" },
];

it("persists the chosen workspace under the legacy key", () => {
  const { result, rerender } = renderHook(({ list }) => useCurrentWorkspace(list), {
    initialProps: { list: workspaces },
  });

  expect(result.current.workspaceId).toBe("w1");

  act(() => result.current.setWorkspaceId("w2"));
  expect(localStorage.getItem("lastWorkspaceId")).toBe("w2");

  rerender({ list: workspaces });
  expect(result.current.workspaceId).toBe("w2");
});

it("shares the selection between mounted consumers", () => {
  const sidebar = renderHook(() => useCurrentWorkspace(workspaces));
  const chat = renderHook(() => useCurrentWorkspace(workspaces));

  expect(chat.result.current.workspaceId).toBe("w1");

  act(() => sidebar.result.current.setWorkspaceId("w2"));

  expect(sidebar.result.current.workspaceId).toBe("w2");
  expect(chat.result.current.workspaceId).toBe("w2");
});
