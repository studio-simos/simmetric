// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

// Value import from a SOURCE SUBPATH (D-08): the ordered alias array in
// vite.config.ts / vitest.config.ts must map this through the subpath regex
// entry. A wrong order rewrites the specifier to
// `.../index.ts/constants/permissions` and this suite goes red before any
// build runs — it is the in-suite detector for the alias prefix trap.
import { PERMISSION_NAMES } from "@simmetric-chat/shared/constants/permissions";
// Type-only import of the BARE barrel (D-08): erased at compile time, so the
// Vitest resolver never sees this specifier — what it exercises is the frontend
// `tsc` program, which must accept the whole shared source graph. Every import
// of the bare barrel in client code MUST stay type-only (enforced by the source
// guard in 240-02).
import type { PermissionName } from "@simmetric-chat/shared";

describe("shared source contract", () => {
  it("resolves a shared runtime value through the source-subpath alias", () => {
    // Anti-vacuity: a silently empty module must fail here rather than pass
    // the length assertion.
    expect(PERMISSION_NAMES.length).toBeGreaterThan(0);
    expect(PERMISSION_NAMES).toHaveLength(48);
    expect(PERMISSION_NAMES).toContain("workspace:read");
  });

  it("accepts a type-only import from the bare barrel", () => {
    const permission: PermissionName = "workspace:read";
    expect(PERMISSION_NAMES).toContain(permission);
  });
});
