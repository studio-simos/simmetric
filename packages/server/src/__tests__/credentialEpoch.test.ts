// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * isTokenBeforeCredentialEpoch — direct unit tests for the ONE credential-epoch
 * predicate (quick 261117-jwt-epoch, residual-bypass closure).
 *
 * authMiddleware, the closed-registration admin branch (routes/auth.ts) and the
 * OCR `?token=` route (routes/ocr.ts) all delegate the decision here, so these
 * cases pin the semantics once: pre-existing accounts are unaffected, a token
 * is rejected only strictly before the rotation second, and every anomalous
 * input (missing/non-numeric/non-finite iat, corrupt epoch) fails closed.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

import { isTokenBeforeCredentialEpoch } from "../services/authService";

const EPOCH = new Date("2026-11-16T12:00:00.000Z");
const EPOCH_SECONDS = Math.floor(EPOCH.getTime() / 1000);

const user = (tokensValidAfter: Date | string | null | undefined) => ({ tokensValidAfter });

describe("isTokenBeforeCredentialEpoch", () => {
  it("does not apply when tokensValidAfter is null (pre-existing account)", () => {
    expect(isTokenBeforeCredentialEpoch(user(null), 1_609_459_200)).toBe(false);
  });

  it("does not apply when tokensValidAfter is undefined (pre-deploy cached row)", () => {
    expect(isTokenBeforeCredentialEpoch(user(undefined), 1_609_459_200)).toBe(false);
  });

  it("rejects an iat strictly before the epoch", () => {
    expect(isTokenBeforeCredentialEpoch(user(EPOCH), EPOCH_SECONDS - 1)).toBe(true);
  });

  it("accepts the SAME second as the rotation", () => {
    expect(isTokenBeforeCredentialEpoch(user(EPOCH), EPOCH_SECONDS)).toBe(false);
  });

  it("accepts an iat after the epoch", () => {
    expect(isTokenBeforeCredentialEpoch(user(EPOCH), EPOCH_SECONDS + 60)).toBe(false);
  });

  it("fails closed when iat is missing", () => {
    expect(isTokenBeforeCredentialEpoch(user(EPOCH), undefined)).toBe(true);
  });

  it("fails closed when iat is not a number", () => {
    expect(isTokenBeforeCredentialEpoch(user(EPOCH), String(EPOCH_SECONDS + 60))).toBe(true);
  });

  it("fails closed when iat is non-finite", () => {
    expect(isTokenBeforeCredentialEpoch(user(EPOCH), Number.NaN)).toBe(true);
    expect(isTokenBeforeCredentialEpoch(user(EPOCH), Number.POSITIVE_INFINITY)).toBe(true);
  });

  it("parses an ISO-string epoch (Redis JSON cache round-trip) identically", () => {
    const iso = EPOCH.toISOString();
    expect(isTokenBeforeCredentialEpoch(user(iso), EPOCH_SECONDS - 1)).toBe(true);
    expect(isTokenBeforeCredentialEpoch(user(iso), EPOCH_SECONDS)).toBe(false);
    expect(isTokenBeforeCredentialEpoch(user(iso), EPOCH_SECONDS + 60)).toBe(false);
  });

  it("fails closed on an unparseable epoch (corrupt cache)", () => {
    expect(isTokenBeforeCredentialEpoch(user("not-a-date"), EPOCH_SECONDS)).toBe(true);
  });
});
