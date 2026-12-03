// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { resolveWorkspaceId } from "@/lib/workspace-selection";

const workspaces = [
  { id: "w1", name: "A" },
  { id: "w2", name: "B" },
];

describe("resolveWorkspaceId", () => {
  it("keeps a stored workspace that still exists", () =>
    expect(resolveWorkspaceId(workspaces, "w2")).toBe("w2"));

  it("falls back to the first workspace when the stored one is stale", () =>
    expect(resolveWorkspaceId(workspaces, "gone")).toBe("w1"));

  it("returns null when there are no workspaces", () =>
    expect(resolveWorkspaceId([], "w1")).toBeNull());
});
