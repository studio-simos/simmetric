// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Scaling step 5 — the cross-replica half of the OAuth refresh.
 *
 * The two refreshers (reactive 401 arm, pg-boss cron) keep their in-process
 * mutex; this module adds the lease and the inside-the-lease re-read that makes
 * a rotating refresh token survive a second replica. The lease primitive itself
 * is covered by distributedLock.test.ts, so here `withExclusiveLock` is a
 * passthrough and the naming/freshness contract is what gets pinned.
 */

jest.mock("../utils/prisma", () => ({
  __esModule: true,
  default: { mCPConnection: { findUnique: jest.fn() } },
}));

jest.mock("../services/distributedLock", () => ({
  withExclusiveLock: jest.fn(
    async (_resource: string, _ttl: number, fn: () => Promise<unknown>) => fn(),
  ),
}));

import prisma from "../utils/prisma";
import {
  isAccessTokenFresh,
  readStoredCredentials,
  withMcpRefreshLock,
} from "../services/mcpRefreshCoordination";

const { withExclusiveLock } = jest.requireMock("../services/distributedLock") as {
  withExclusiveLock: jest.Mock;
};
const findUnique = (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } })
  .mCPConnection.findUnique;

describe("mcpRefreshCoordination", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("serializes the refresh under a per-connection lease", async () => {
    await expect(withMcpRefreshLock("conn-1", async () => "ok")).resolves.toBe("ok");

    expect(withExclusiveLock).toHaveBeenCalledWith(
      "mcp:refresh:conn-1",
      20_000,
      expect.any(Function),
      10_000,
      // Fail CLOSED on contention: a second refresh destroys a rotating
      // credential instead of merely duplicating work; unavailability fails
      // too (D-03), so a Redis outage never lets two replicas refresh.
      { posture: "fail-closed", onUnavailable: "fail" },
    );
  });

  it("reads the whole row state (credentials, provider identity AND client override) right now", async () => {
    const expiry = new Date(Date.now() + 3_000_000);
    findUnique.mockResolvedValue({
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: expiry,
      oauthProvider: "google",
      oauthScopes: "a b",
      oauthStatus: "authorized",
      oauthClientId: "row-client-id",
      oauthClientSecretEncrypted: "row-secret-blob",
    });
    await expect(readStoredCredentials("conn-1")).resolves.toEqual({
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: expiry,
      oauthProvider: "google",
      oauthScopes: "a b",
      oauthStatus: "authorized",
      oauthClientId: "row-client-id",
      oauthClientSecretEncrypted: "row-secret-blob",
    });
    // Phase 293 (MCP-01, D-03/Pitfall 7): the select carries the two client
    // credential columns alongside the grant fields inside the lease.
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: "conn-1" },
      select: {
        credentialsEncrypted: true,
        tokenExpiresAt: true,
        oauthProvider: true,
        oauthScopes: true,
        oauthStatus: true,
        oauthClientId: true,
        oauthClientSecretEncrypted: true,
      },
    });

    findUnique.mockResolvedValue(null);
    await expect(readStoredCredentials("conn-1")).resolves.toBeNull();
  });

  it("null-normalizes missing client credential columns", async () => {
    findUnique.mockResolvedValue({
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: null,
      oauthProvider: "google",
      oauthScopes: null,
      oauthStatus: "authorized",
    });
    await expect(readStoredCredentials("conn-1")).resolves.toEqual({
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: null,
      oauthProvider: "google",
      oauthScopes: null,
      oauthStatus: "authorized",
      oauthClientId: null,
      oauthClientSecretEncrypted: null,
    });
  });

  it("bases freshness on the row's persisted expiry, treating unknown as stale", () => {
    const now = Date.now();
    expect(isAccessTokenFresh(new Date(now + 3_600_000))).toBe(true);
    // Inside the 2-minute margin: not worth reusing.
    expect(isAccessTokenFresh(new Date(now + 60_000))).toBe(false);
    expect(isAccessTokenFresh(new Date(now - 60_000))).toBe(false);
    // ISO strings (the Redis/JSON round trip) work the same way.
    expect(isAccessTokenFresh(new Date(now + 3_600_000).toISOString())).toBe(true);
    // No stored expiry → NOT fresh: refresh rather than reuse a token we
    // cannot prove valid.
    expect(isAccessTokenFresh(null)).toBe(false);
    expect(isAccessTokenFresh("not-a-date")).toBe(false);
  });
});
