// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 252 plan 04 (S-251-08, D-03, T-252-11) — the boot advisor is a pure
 * function: a disabled role-grading flag yields a warning that names the key
 * and its state, every other value yields null, and the message never carries
 * a configuration value. It must never block boot.
 */

import fs from "node:fs";
import path from "node:path";
import {
  WORKSPACE_ROLE_ENFORCEMENT_KEY,
  workspaceRoleEnforcementWarning,
} from "../services/bootGuards";

describe("workspaceRoleEnforcementWarning", () => {
  it('returns a warning naming the key when the flag resolves to "false"', () => {
    const warning = workspaceRoleEnforcementWarning("false");

    expect(warning).not.toBeNull();
    expect(warning).toContain(WORKSPACE_ROLE_ENFORCEMENT_KEY);
    expect(warning).toContain("SHADOW");
    expect(warning).toContain("advisory");
  });

  it('returns null for "true"', () => {
    expect(workspaceRoleEnforcementWarning("true")).toBeNull();
  });

  it("returns null for the empty string (resolves to the default)", () => {
    expect(workspaceRoleEnforcementWarning("")).toBeNull();
  });

  it("returns null for undefined (row absent)", () => {
    expect(workspaceRoleEnforcementWarning(undefined)).toBeNull();
  });

  it("carries no value of another configuration key", () => {
    const warning = workspaceRoleEnforcementWarning("false") as string;

    // The message is fixed text: it must not name any other key, and it can
    // never echo a secret because it takes only the flag's state.
    expect(warning).not.toContain("SMTP_PASS");
    expect(warning).not.toContain("JWT_SECRET");
    expect(warning).not.toContain("ENCRYPTION_KEY");
    expect(warning).not.toContain("change-me-in-production");
  });

  it("is advisory — the boot call sits after seedConfigDefaults and never exits", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../index.ts"), "utf8");
    const seededAt = source.indexOf("await seedConfigDefaults()");
    const calledAt = source.indexOf(
      "const enforcementWarning = workspaceRoleEnforcementWarning(",
    );

    expect(seededAt).toBeGreaterThan(-1);
    expect(calledAt).toBeGreaterThan(seededAt);
    // The call must not be paired with a process.exit on the same branch.
    const callBlock = source.slice(calledAt, calledAt + 600);
    expect(callBlock).not.toContain("process.exit");
  });
});
