// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * 267 (WR-05 / D-01) — the explicit `default-org` bucket contract.
 *
 * Historical ledger rows that stayed on DEFAULT_ORG_ID cannot be attributed;
 * they are exposed under one explicit bucket, never guessed or silently
 * merged, and never backfilled. `defaultOrgUsageBucket` is the pure pin.
 */
import {
  DEFAULT_ORG_ID,
  DEFAULT_ORG_BUCKET,
  defaultOrgUsageBucket,
} from "@simmetric-chat/shared";

describe("defaultOrgUsageBucket (267 WR-05 / D-01)", () => {
  it("DEFAULT_ORG_BUCKET is the explicit default-org label", () => {
    expect(DEFAULT_ORG_BUCKET).toBe("default-org");
  });

  it("maps null, undefined, and DEFAULT_ORG_ID to the explicit bucket", () => {
    expect(defaultOrgUsageBucket(null)).toBe("default-org");
    expect(defaultOrgUsageBucket(undefined)).toBe("default-org");
    expect(defaultOrgUsageBucket(DEFAULT_ORG_ID)).toBe("default-org");
    expect(defaultOrgUsageBucket(DEFAULT_ORG_ID)).toBe(DEFAULT_ORG_BUCKET);
  });

  it("maps a real org to itself (never merged, never guessed)", () => {
    expect(defaultOrgUsageBucket("org-123")).toBe("org-123");
  });
});
