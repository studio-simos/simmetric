// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Credential-epoch enforcement in authMiddleware — quick 261117-jwt-epoch.
 *
 * A password write stamps User.tokensValidAfter; the middleware rejects every
 * JWT whose `iat` is strictly before that instant. These tests drive the real
 * middleware with controlled payload/user shapes (the JWT decode itself is
 * covered by auth.test.ts's real-token cases), pinning:
 *
 *  a. iat before epoch   → 401
 *  b. iat after epoch    → accepted
 *  c. iat same second    → accepted (a login immediately after rotation works)
 *  d. tokensValidAfter NULL → unaffected
 *  e. missing iat        → 401 (fail closed)
 *  f. cached-row shape   → the epoch survives JSON as an ISO string and still
 *                          enforces identically
 */
import "./helpers/setupEnv";

jest.mock("../services/authService", () => {
  const actual = jest.requireActual("../services/authService");
  return {
    verifyToken: jest.fn(),
    getCachedUserWithRoles: jest.fn(),
    getUserWithRoles: jest.fn(),
    // quick 261117-jwt-epoch (residual-bypass closure): the middleware now
    // imports the epoch predicate from authService. A wholesale mock would
    // return undefined for it and turn every request into a 401, so expose the
    // REAL predicate — the I/O seams above stay mocked, the decision is real.
    isTokenBeforeCredentialEpoch: actual.isTokenBeforeCredentialEpoch,
  };
});
jest.mock("../services/tokenRevocation", () => ({
  isTokenRevoked: jest.fn(async () => false),
}));
jest.mock("../services/apiKeyService", () => ({
  validateApiKey: jest.fn(),
}));

import { authMiddleware } from "../middleware/auth";
import { verifyToken, getCachedUserWithRoles } from "../services/authService";

const EPOCH = new Date("2026-11-16T12:00:00.000Z");
const EPOCH_SECONDS = Math.floor(EPOCH.getTime() / 1000);

type EpochValue = Date | string | null;

async function runMiddleware(iat: number | undefined, tokensValidAfter: EpochValue) {
  (verifyToken as jest.Mock).mockReturnValue({ userId: "u-1", iat });
  (getCachedUserWithRoles as jest.Mock).mockResolvedValue({
    id: "u-1",
    username: "alice",
    roles: [],
    disabledAt: null,
    tokensValidAfter,
  });

  const req = { headers: { authorization: "Bearer token" } } as never;
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  } as never;
  const next = jest.fn();

  await authMiddleware(req as never, res as never, next);
  return {
    res: res as unknown as { status: jest.Mock; json: jest.Mock },
    next,
    req: req as unknown as { userId?: string },
  };
}

describe("authMiddleware — credential epoch (tokensValidAfter)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("rejects a token whose iat is before the epoch (a)", async () => {
    const { res, next } = await runMiddleware(EPOCH_SECONDS - 1, EPOCH);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: "Token issued before credential rotation" });
    expect(next).not.toHaveBeenCalled();
  });

  it("accepts a token minted after the epoch (b)", async () => {
    const { res, next, req } = await runMiddleware(EPOCH_SECONDS + 60, EPOCH);
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.userId).toBe("u-1");
  });

  it("accepts a token minted in the SAME second as the rotation (c)", async () => {
    const { res, next } = await runMiddleware(EPOCH_SECONDS, EPOCH);
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("leaves users with tokensValidAfter NULL unaffected (d)", async () => {
    const { res, next } = await runMiddleware(1_609_459_200, null);
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the token carries no iat (e)", async () => {
    const { res, next } = await runMiddleware(undefined, EPOCH);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("fails closed when the token iat is not a number", async () => {
    // verifyToken's type says number, but authMiddleware must not trust a
    // runtime payload shape; a string would make `<` coerce to NaN and pass.
    const { res, next } = await runMiddleware("not-a-number" as unknown as number, EPOCH);
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  // Redis caches the user row as JSON; a Date becomes an ISO string. The gate
  // must parse both shapes or cache hits would silently bypass revocation.
  it("enforces the epoch when the cached row carries an ISO string (f)", async () => {
    const before = await runMiddleware(EPOCH_SECONDS - 1, EPOCH.toISOString());
    expect(before.res.status).toHaveBeenCalledWith(401);
    expect(before.next).not.toHaveBeenCalled();

    const sameSecond = await runMiddleware(EPOCH_SECONDS, EPOCH.toISOString());
    expect(sameSecond.res.status).not.toHaveBeenCalled();
    expect(sameSecond.next).toHaveBeenCalledTimes(1);
  });

  it("fails closed on an unparseable cached epoch (corrupt cache)", async () => {
    const { res, next } = await runMiddleware(EPOCH_SECONDS, "not-a-date");
    expect(res.status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });
});
