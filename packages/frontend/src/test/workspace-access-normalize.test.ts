// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import { normalizeAccessGrants, normalizeWorkspaceUsers } from "@/lib/workspace-access-normalize";

describe("normalizeAccessGrants", () => {
  it("reads a grant with its role and drops rows without userId", () => {
    const grants = normalizeAccessGrants([
      {
        userId: "u1",
        username: "anna",
        role: "editor",
        grantedAt: "2026-11-03T10:00:00.000Z",
        grantedBy: "u0",
      },
      { username: "senza id", role: "viewer" },
      null,
    ]);

    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      userId: "u1",
      username: "anna",
      role: "editor",
      grantedAt: "2026-11-03T10:00:00.000Z",
      grantedBy: "u0",
    });
  });

  it("leaves a null role for the unknown value and a null username when absent", () => {
    const [grant] = normalizeAccessGrants([{ userId: "u2", role: "superuser" }]);

    expect(grant?.role).toBeNull();
    expect(grant?.username).toBeNull();
    expect(grant?.grantedBy).toBeNull();
    expect(grant?.grantedAt).toBe("");
  });

  it("accepts every known role", () => {
    const roles = normalizeAccessGrants([
      { userId: "a", role: "owner" },
      { userId: "b", role: "editor" },
      { userId: "c", role: "viewer" },
    ]).map((grant) => grant.role);

    expect(roles).toEqual(["owner", "editor", "viewer"]);
  });

  it("invents nothing from a non-array payload", () => {
    expect(normalizeAccessGrants({ items: [] })).toEqual([]);
    expect(normalizeAccessGrants("x")).toEqual([]);
  });
});

describe("normalizeWorkspaceUsers", () => {
  it("builds the display name and falls back to the username", () => {
    const users = normalizeWorkspaceUsers([
      { id: "u1", username: "anna", firstName: "Anna", lastName: "Rossi" },
      { id: "u2", username: "bruno", firstName: null, lastName: null },
      { id: "u3", username: " " },
      { username: "senza id" },
      false,
    ]);

    expect(users.map((user) => user.displayName)).toEqual(["Anna Rossi", "bruno"]);
    expect(users.map((user) => user.id)).toEqual(["u1", "u2"]);
  });

  it("keeps the username as the stable identifier", () => {
    const [user] = normalizeWorkspaceUsers([{ id: "u1", username: "anna", firstName: "Anna" }]);
    expect(user).toEqual({ id: "u1", username: "anna", displayName: "Anna" });
  });

  it("invents nothing from a non-array payload", () => {
    expect(normalizeWorkspaceUsers(null)).toEqual([]);
  });
});
