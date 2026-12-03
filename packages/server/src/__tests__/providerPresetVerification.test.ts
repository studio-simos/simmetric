// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 257 (PROV-01, D-02) — preset verification staleness.
 *
 * Boundary pins for the 90-day threshold shared with the client: exactly 90
 * days is still fresh, 91 is stale, and an unparseable date is never a
 * verification.
 */
import "./helpers/setupEnv";

import type { ProviderPresetVerification } from "@simmetric-chat/shared";

import { isVerificationStale, stalePresetIds } from "../services/providerPresetVerification";

const NOW = new Date("2026-11-27T00:00:00Z");

function verification(date: string): ProviderPresetVerification {
  return { date, source: "https://example.test/docs", method: "doc" };
}

describe("isVerificationStale", () => {
  it("treats 89 days as fresh", () => {
    expect(isVerificationStale("2026-08-30", NOW)).toBe(false);
  });

  it("treats exactly 90 days as fresh (the threshold is strictly greater)", () => {
    expect(isVerificationStale("2026-08-29", NOW)).toBe(false);
  });

  it("treats 91 days as stale", () => {
    expect(isVerificationStale("2026-08-28", NOW)).toBe(true);
  });

  it("treats an unparseable date as stale — an unreadable date is not a verification", () => {
    expect(isVerificationStale("not-a-date", NOW)).toBe(true);
    expect(isVerificationStale("", NOW)).toBe(true);
  });
});

describe("stalePresetIds", () => {
  it("returns only the expired, verified preset ids", () => {
    const ids = stalePresetIds(
      [
        { id: "fresh", verification: verification("2026-08-29") },
        { id: "expired", verification: verification("2026-08-28") },
        { id: "unverified", verification: null },
      ],
      NOW,
    );
    expect(ids).toEqual(["expired"]);
  });

  it("returns an empty list when every verified preset is fresh", () => {
    const ids = stalePresetIds(
      [
        { id: "fresh-a", verification: verification("2026-11-01") },
        { id: "fresh-b", verification: verification("2026-08-29") },
        { id: "unverified", verification: null },
      ],
      NOW,
    );
    expect(ids).toEqual([]);
  });
});
