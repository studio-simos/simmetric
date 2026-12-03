// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Forced first-login password rotation in authMiddleware.
 *
 * `mustChangePassword` used to be advisory (the client could ignore it). The
 * middleware now answers 403 `password_rotation_required` for every path
 * except the identity bootstrap, logout and the two rotation endpoints, so the
 * flag is an actual server-side control. These tests drive the REAL middleware
 * with mocked I/O seams.
 */
import "./helpers/setupEnv";

jest.mock("../services/authService", () => {
  const actual = jest.requireActual("../services/authService");
  return {
    verifyToken: jest.fn(),
    getCachedUserWithRoles: jest.fn(),
    getUserWithRoles: jest.fn(),
    isTokenBeforeCredentialEpoch: actual.isTokenBeforeCredentialEpoch,
  };
});
jest.mock("../services/tokenRevocation", () => ({
  isTokenRevoked: jest.fn(async () => false),
}));
jest.mock("../services/apiKeyService", () => ({ validateApiKey: jest.fn() }));

import { authMiddleware } from "../middleware/auth";
import { verifyToken, getCachedUserWithRoles } from "../services/authService";

async function run(method: string, url: string, mustChangePassword: boolean) {
  (verifyToken as jest.Mock).mockReturnValue({ userId: "u-1", iat: 1_800_000_000 });
  (getCachedUserWithRoles as jest.Mock).mockResolvedValue({
    id: "u-1",
    username: "alice",
    roles: [],
    disabledAt: null,
    tokensValidAfter: null,
    mustChangePassword,
  });

  const req = {
    method,
    originalUrl: url,
    url,
    headers: { authorization: "Bearer token" },
  } as never;
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
  } as never;
  const next = jest.fn();

  await authMiddleware(req as never, res as never, next);
  return {
    res: res as unknown as { status: jest.Mock; json: jest.Mock },
    next,
  };
}

describe("authMiddleware — forced password rotation gate", () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ["GET", "/api/auth/me"],
    ["POST", "/api/auth/logout"],
    ["POST", "/api/auth/change-password"],
    ["POST", "/api/auth/set-initial-password"],
  ])("allows %s %s while the rotation is pending", async (method, url) => {
    const { res, next } = await run(method, url, true);
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("ignores the query string when matching the allowlist", async () => {
    const { next } = await run("GET", "/api/auth/me?x=1", true);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("rejects every other path with 403 password_rotation_required", async () => {
    const { res, next } = await run("GET", "/api/workspaces", true);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "password_rotation_required",
        }),
      }),
    );
    expect(next).not.toHaveBeenCalled();
  });

  it("does not gate a user whose password is already rotated", async () => {
    const { res, next } = await run("GET", "/api/workspaces", false);
    expect(res.status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(1);
  });
});
