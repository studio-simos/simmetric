// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 195 (MCPO-01 D-12/D-13) — OAuth refresh job tests.
 *
 * Pattern: mcpReaper.test.ts — mock the jobQueue SEAM (getBoss/createQueue/
 * schedule), transparent withConnectionLock, mocked prisma. fetch is stubbed
 * globally (Pitfall 10 — CI runs NETWORK_EGRESS_BLOCKED=1; the fake token
 * endpoint is a stub, never a real network call).
 *
 * Covers:
 *  - initMCPOAuthRefreshScheduler: getBoss null → returns without
 *    createQueue/schedule/work calls, warn logged (D-12 no-fallback-timer).
 *  - scheduler happy path: createQueue → schedule → boss.work registered.
 *  - runOAuthRefreshCycle: expiring row refreshed (blob re-encrypted,
 *    tokenExpiresAt advanced, oauthStatus stays authorized, connectMCPServer
 *    kicked); refresh-provider-error row flips oauthStatus=error + oauthError
 *    set and the cycle CONTINUES to the next row (per-connection isolation);
 *    missing-refreshToken row flips error without a fetch call.
 *  - withConnectionLock WRAPS every refresh (the lock mock records the wrap —
 *    serialization guarantee, D-12).
 *  - Column-predicate-only selection (org-from-the-ROW, Pitfall 8): the
 *    findMany where clause carries authType + tokenExpiresAt only.
 */
import "./helpers/setupEnv";

jest.mock("../utils/prisma", () => {
  const { createMockPrisma } = jest.requireActual("./helpers/mockPrisma");
  return { __esModule: true, default: createMockPrisma().prisma };
});

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

jest.mock("../services/jobQueue", () => ({
  __esModule: true,
  getBoss: jest.fn(),
  createQueue: jest.fn().mockResolvedValue(undefined),
  schedule: jest.fn().mockResolvedValue(undefined),
}));

// Transparent withConnectionLock (mcpReaper.test.ts:60-63 pattern) + mocked
// connectMCPServer — the lock mock RECORDS each wrap so tests assert the
// serialization contract against it.
jest.mock("../agent/mcpClient", () => ({
  disconnectMCPServer: jest.fn(),
  connectMCPServer: jest.fn().mockResolvedValue({ tools: [] }),
  withConnectionLock: jest.fn(async (id: string, fn: () => Promise<unknown>) => {
    (globalThis as unknown as { __lockWraps?: string[] }).__lockWraps?.push(id);
    return fn();
  }),
}));

jest.mock("../config/env", () => ({
  getEnv: jest.fn(() => ({
    JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
    NODE_ENV: "test",
    SERVER_PORT: 3000,
    SESSION_EXPIRY: 86400000,
    ALLOW_REGISTRATION: true,
    GOOGLE_CLIENT_ID: "test-google-id",
    GOOGLE_CLIENT_SECRET: "test-google-secret",
  })),
}));

// The Plan 01 OAuth service seams are mocked at the module boundary — the
// job tests assert the job-side logic (selection, lock wrap, row flips,
// kick), not the crypto (covered by oauthExchange.test.ts).
jest.mock("../services/oauthTokenLifecycle", () => ({
  decryptTokenBlob: jest.fn(),
  encryptTokenBlob: jest.fn(),
  refreshAccessToken: jest.fn(),
}));
jest.mock("../services/oauthProviderRegistry", () => {
  // Phase 293 (MCP-01, D-03): keep the real row→env resolver helpers
  // (resolveMcpClientCredentials / hasClientConfigured) so the job tests
  // exercise row-override-beats-env and the partial-pair fail-closed arm;
  // mock only the provider-def and scope seams the tests drive.
  const actual = jest.requireActual("../services/oauthProviderRegistry");
  return {
    ...actual,
    resolveProvider: jest.fn(),
    resolveScopes: jest.fn((_def: unknown, requested?: string) => (requested ? requested.split(/\s+/) : ["default-scope"])),
  };
});

const lockWraps: string[] = [];
beforeAll(() => {
  (globalThis as unknown as { __lockWraps?: string[] }).__lockWraps = lockWraps;
});
afterAll(() => {
  delete (globalThis as unknown as { __lockWraps?: string[] }).__lockWraps;
});

import prisma from "../utils/prisma";
import { logger } from "../utils/logger";
import { getEnv } from "../config/env";
import { encrypt } from "../services/encryptionService";
import { getBoss, createQueue, schedule } from "../services/jobQueue";
import { connectMCPServer, withConnectionLock } from "../agent/mcpClient";
import { refreshAccessToken, decryptTokenBlob, encryptTokenBlob } from "../services/oauthTokenLifecycle";
import { resolveProvider } from "../services/oauthProviderRegistry";
import { runOAuthRefreshCycle, initMCPOAuthRefreshScheduler } from "../services/mcpOAuthRefreshJob";

const mockedFindMany = (prisma as unknown as { mCPConnection: { findMany: jest.Mock } }).mCPConnection.findMany;
const mockedUpdateMany = (prisma as unknown as { mCPConnection: { updateMany: jest.Mock } }).mCPConnection.updateMany;
const mockGetBoss = getBoss as jest.Mock;
const mockCreateQueue = createQueue as jest.Mock;
const mockSchedule = schedule as jest.Mock;
const mockedConnect = connectMCPServer as jest.Mock;
const mockedWithLock = withConnectionLock as jest.Mock;
const mockedRefresh = refreshAccessToken as jest.Mock;
const mockedDecrypt = decryptTokenBlob as jest.Mock;
const mockedEncrypt = encryptTokenBlob as jest.Mock;
const mockedResolveProvider = resolveProvider as jest.Mock;
const envMock = getEnv as jest.Mock;
const mockedLogger = logger as unknown as { info: jest.Mock; warn: jest.Mock; error: jest.Mock };

const originalFetch = globalThis.fetch;

function expiringRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "conn-expiring",
    authType: "oauth",
    oauthProvider: "google",
    oauthScopes: null,
    credentialsEncrypted: "iv:tag:ct",
    tokenExpiresAt: new Date(Date.now() + 60_000), // 1 min away — inside the window
    oauthStatus: "authorized",
    oauthError: null,
    ...overrides,
  };
}

describe("mcpOAuthRefreshJob (D-12/D-13)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    lockWraps.length = 0;
    // clearAllMocks keeps return values: the inside-the-lease re-read must
    // start unresolved (no peer blob) unless a test installs one.
    (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } }).mCPConnection.findUnique.mockReset();
    mockedUpdateMany.mockResolvedValue({ count: 1 });
    mockedDecrypt.mockReturnValue({
      ok: true,
      blob: { accessToken: "at", refreshToken: "rt", scope: "s", obtainedAt: new Date().toISOString() },
    });
    mockedEncrypt.mockReturnValue("iv:tag:reencrypted");
    mockedResolveProvider.mockReturnValue({ id: "google", tokenUrl: "https://fake/token" });
    mockedRefresh.mockResolvedValue({
      ok: true,
      blob: { accessToken: "at2", refreshToken: "rt", scope: "s", obtainedAt: new Date().toISOString() },
    });
    globalThis.fetch = jest.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ access_token: "at2", refresh_token: "rt", expires_in: 3600 }),
      } as unknown as Response)
    );
  });

  afterAll(() => {
    globalThis.fetch = originalFetch;
  });

  it("initMCPOAuthRefreshScheduler — getBoss null → warn + return, NO createQueue/schedule/work (D-12)", async () => {
    mockGetBoss.mockReturnValue(null);

    await initMCPOAuthRefreshScheduler();

    expect(mockedLogger.warn).toHaveBeenCalledWith(expect.stringContaining("pg-boss unavailable"));
    expect(mockCreateQueue).not.toHaveBeenCalled();
    expect(mockSchedule).not.toHaveBeenCalled();
    // No fallback timer — nothing else was scheduled.
    expect(mockGetBoss).toHaveBeenCalledTimes(1);
  });

  it("initMCPOAuthRefreshScheduler — happy path registers createQueue → schedule → work", async () => {
    const workFn = jest.fn().mockResolvedValue(undefined);
    mockGetBoss.mockReturnValue({ work: workFn });

    await initMCPOAuthRefreshScheduler();

    expect(mockCreateQueue).toHaveBeenCalledWith("mcp-oauth-refresh");
    expect(mockSchedule).toHaveBeenCalledWith("mcp-oauth-refresh", "*/5 * * * *");
    expect(workFn).toHaveBeenCalledWith("mcp-oauth-refresh", expect.any(Function));
  });

  it("initMCPOAuthRefreshScheduler — work handler catches cycle errors and never re-throws (retry-storm guard)", async () => {
    const workFn = jest.fn((_queue: string, handler: (jobs: unknown[]) => Promise<void>) => {
      // Invoke the handler synchronously with one fake job — a throwing
      // cycle must be swallowed (resolve = success), never re-thrown.
      handler([{}]).catch(() => {
        throw new Error("handler re-threw — retry storm!");
      });
      return Promise.resolve();
    });
    mockGetBoss.mockReturnValue({ work: workFn });
    mockedFindMany.mockRejectedValue(new Error("db down"));

    await initMCPOAuthRefreshScheduler();

    expect(mockedLogger.error).toHaveBeenCalledWith(
      expect.stringContaining("cycle failed"),
      expect.objectContaining({ code: "unknown", category: "unknown" })
    );
  });

  it("runOAuthRefreshCycle — expiring row refreshed: blob re-encrypted, tokenExpiresAt advanced, reconnect kicked", async () => {
    mockedFindMany.mockResolvedValue([expiringRow()]);

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 1, failed: 0 });
    // Blob re-encrypted + status kept authorized + error cleared.
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "conn-expiring" }),
        data: expect.objectContaining({
          credentialsEncrypted: "iv:tag:reencrypted",
          oauthStatus: "authorized",
          oauthError: null,
        }),
      })
    );
    const data = mockedUpdateMany.mock.calls[0][0].data;
    expect(data.tokenExpiresAt).toBeInstanceOf(Date);
    expect((data.tokenExpiresAt as Date).getTime()).toBeGreaterThan(Date.now());
    // Reconnect kick fired.
    expect(mockedConnect).toHaveBeenCalledWith("conn-expiring");
    // Credentials resolve through the single row→env resolver (Phase 293 D-03):
    // no row override → provider env credentials.
    expect(mockedRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ id: "google" }),
      expect.objectContaining({ clientId: "test-google-id", clientSecret: "test-google-secret" })
    );
  });

  it("runOAuthRefreshCycle — honors provider expires_in with 1h fallback (WR-05)", async () => {
    const obtainedAt = "2026-12-15T12:00:00.000Z";
    mockedFindMany.mockResolvedValue([expiringRow({ id: "conn-short" })]);
    mockedRefresh.mockResolvedValue({
      ok: true,
      blob: { accessToken: "at2", refreshToken: "rt", scope: "s", obtainedAt, expires_in: 120 },
    });

    await runOAuthRefreshCycle();

    const shortData = mockedUpdateMany.mock.calls[0][0].data;
    expect((shortData.tokenExpiresAt as Date).toISOString()).toBe(
      new Date(Date.parse(obtainedAt) + 120_000).toISOString()
    );

    mockedUpdateMany.mockClear();
    mockedFindMany.mockResolvedValue([expiringRow({ id: "conn-long" })]);
    mockedRefresh.mockResolvedValue({
      ok: true,
      blob: { accessToken: "at3", refreshToken: "rt", scope: "s", obtainedAt },
    });

    await runOAuthRefreshCycle();

    const fallbackData = mockedUpdateMany.mock.calls[0][0].data;
    expect((fallbackData.tokenExpiresAt as Date).toISOString()).toBe(
      new Date(Date.parse(obtainedAt) + 3_600_000).toISOString()
    );
  });

  it("runOAuthRefreshCycle — non-refreshable provider row skipped without refresh or error update", async () => {
    mockedResolveProvider.mockReturnValue({ id: "slack", tokenUrl: "https://slack.example/token", refreshable: false });
    mockedFindMany.mockResolvedValue([expiringRow({ id: "conn-slack", oauthProvider: "slack" })]);

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 0 });
    expect(mockedRefresh).not.toHaveBeenCalled();
    // Skipped silently — never marked oauthStatus=error.
    expect(mockedUpdateMany).not.toHaveBeenCalled();
  });

  it("runOAuthRefreshCycle — complete row override wins over provider env (D-02/D-03)", async () => {
    const rowSecret = "sentinel-row-client-secret";
    const encryptedRowSecret = encrypt(JSON.stringify({ clientSecret: rowSecret }));
    const storedRow = {
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: new Date(Date.now() + 60_000),
      oauthProvider: "google",
      oauthScopes: null,
      oauthStatus: "authorized",
      oauthClientId: "row-client-id",
      oauthClientSecretEncrypted: encryptedRowSecret,
    };
    mockedFindMany.mockResolvedValue([
      expiringRow({
        oauthClientId: "row-client-id",
        oauthClientSecretEncrypted: encryptedRowSecret,
      }),
    ]);
    const findUnique = (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } })
      .mCPConnection.findUnique;
    findUnique.mockResolvedValue(storedRow);

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 1, failed: 0 });
    expect(mockedRefresh).toHaveBeenCalledWith(
      expect.objectContaining({ id: "google" }),
      // The row pair beats the GOOGLE_CLIENT_* env values in getEnv().
      expect.objectContaining({ clientId: "row-client-id", clientSecret: rowSecret })
    );
    const serializedLogs = JSON.stringify([
      ...mockedLogger.info.mock.calls,
      ...mockedLogger.warn.mock.calls,
      ...mockedLogger.error.mock.calls,
    ]);
    expect(serializedLogs).not.toContain(rowSecret);
    expect(serializedLogs).not.toContain(encryptedRowSecret);
  });

  it("runOAuthRefreshCycle — refresh uses the re-read stored oauthScopes (WR-04)", async () => {
    mockedFindMany.mockResolvedValue([expiringRow({ oauthScopes: "stale.scope" })]);
    const findUnique = (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } })
      .mCPConnection.findUnique;
    findUnique.mockResolvedValue({
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: new Date(Date.now() + 60_000),
      oauthProvider: "google",
      oauthScopes: "fresh.scope",
      oauthStatus: "authorized",
      oauthClientId: null,
      oauthClientSecretEncrypted: null,
    });
    const { resolveScopes } = jest.requireMock("../services/oauthProviderRegistry") as {
      resolveScopes: jest.Mock;
    };

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 1, failed: 0 });
    expect(resolveScopes).toHaveBeenCalledWith(
      expect.objectContaining({ id: "google" }),
      "fresh.scope",
    );
  });

  it("runOAuthRefreshCycle — partial row override marks error instead of mixing with env (D-02)", async () => {
    const storedRow = {
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: new Date(Date.now() + 60_000),
      oauthProvider: "google",
      oauthScopes: null,
      oauthStatus: "authorized",
      oauthClientId: "row-client-id",
      oauthClientSecretEncrypted: null,
    };
    mockedFindMany.mockResolvedValue([
      expiringRow({ oauthClientId: "row-client-id", oauthClientSecretEncrypted: null }),
    ]);
    const findUnique = (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } })
      .mCPConnection.findUnique;
    findUnique.mockResolvedValue(storedRow);

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 1 });
    expect(mockedRefresh).not.toHaveBeenCalled();
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          oauthStatus: "error",
          oauthError: "provider client not configured",
        }),
      })
    );
  });

  it.each([
    ["client id", { oauthClientId: "rotated-client-id" }],
    [
      "client secret",
      { oauthClientSecretEncrypted: encrypt(JSON.stringify({ clientSecret: "rotated-secret" })) },
    ],
  ])(
    "runOAuthRefreshCycle — credential change since the cycle read aborts (%s)",
    async (_label, changed) => {
      const captured = {
        oauthClientId: "row-client-id",
        oauthClientSecretEncrypted: encrypt(JSON.stringify({ clientSecret: "captured-secret" })),
      };
      mockedFindMany.mockResolvedValue([expiringRow(captured)]);
      const findUnique = (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } })
        .mCPConnection.findUnique;
      findUnique.mockResolvedValue({
        credentialsEncrypted: "iv:tag:ct",
        tokenExpiresAt: new Date(Date.now() + 60_000),
        oauthProvider: "google",
        oauthScopes: null,
        oauthStatus: "authorized",
        ...captured,
        ...changed,
      });

      const summary = await runOAuthRefreshCycle();

      expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 0 });
      expect(mockedRefresh).not.toHaveBeenCalled();
      expect(mockedUpdateMany).not.toHaveBeenCalled();
      expect(mockedLogger.warn).toHaveBeenCalledWith(
        expect.stringContaining("client credentials changed"),
        expect.objectContaining({ connectionId: "conn-expiring" })
      );
      const serializedLogs = JSON.stringify([
        ...mockedLogger.warn.mock.calls,
        ...mockedLogger.info.mock.calls,
      ]);
      expect(serializedLogs).not.toContain("captured-secret");
      expect(serializedLogs).not.toContain("rotated-secret");
    }
  );

  it("runOAuthRefreshCycle — a peer replica's fresh blob is reused, not overwritten (scaling step 5)", async () => {
    // The cycle read the row before taking the lease; by the time it holds it,
    // another replica has already rotated the token. Refreshing from the stale
    // blob would fail AND burn the peer's fresh refresh token.
    mockedFindMany.mockResolvedValue([expiringRow({ credentialsEncrypted: "stale-blob" })]);
    const findUnique = (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } })
      .mCPConnection.findUnique;
    findUnique.mockResolvedValue({
      credentialsEncrypted: "peer-blob",
      // The row's persisted expiry is the freshness basis — a peer token we
      // cannot prove valid is refreshed, not reused.
      tokenExpiresAt: new Date(Date.now() + 3_600_000),
      oauthProvider: "google",
      oauthScopes: null,
    });
    mockedDecrypt.mockReturnValue({
      ok: true,
      blob: {
        accessToken: "peer-at",
        refreshToken: "peer-rt",
        scope: "s",
        obtainedAt: new Date().toISOString(),
      },
    });

    const summary = await runOAuthRefreshCycle();

    // Neither refreshed by us nor failed: the token is simply fresh already.
    expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 0 });
    expect(mockedRefresh).not.toHaveBeenCalled();
    expect(mockedUpdateMany).not.toHaveBeenCalled();
    expect(mockedLogger.info).toHaveBeenCalledWith(
      expect.stringContaining("already refreshed by another replica"),
      expect.objectContaining({ connectionId: "conn-expiring" })
    );
  });

  it("runOAuthRefreshCycle — every refresh wrapped in withConnectionLock (D-12 serialization)", async () => {
    mockedFindMany.mockResolvedValue([expiringRow({ id: "conn-a" }), expiringRow({ id: "conn-b" })]);

    await runOAuthRefreshCycle();

    expect(mockedWithLock).toHaveBeenCalledTimes(2);
    expect(lockWraps).toEqual(expect.arrayContaining(["conn-a", "conn-b"]));
    // The lock mock is transparent — the row's refresh ran THROUGH the wrapper.
    expect(mockedUpdateMany).toHaveBeenCalledTimes(2);
  });

  it("runOAuthRefreshCycle — selects rows by column predicates ONLY (Pitfall 8, org-from-the-ROW)", async () => {
    mockedFindMany.mockResolvedValue([]);

    await runOAuthRefreshCycle();

    expect(mockedFindMany).toHaveBeenCalledWith({
      where: {
        authType: "oauth",
        enabled: true,
        oauthStatus: { not: "pending" },
        tokenExpiresAt: { lt: expect.any(Date) },
      },
    });
  });

  it("runOAuthRefreshCycle — skips a pending re-authorization row under the lease without writing", async () => {
    mockedFindMany.mockResolvedValue([expiringRow({ oauthStatus: "pending" })]);
    const findUnique = (prisma as unknown as { mCPConnection: { findUnique: jest.Mock } })
      .mCPConnection.findUnique;
    findUnique.mockResolvedValue({
      credentialsEncrypted: "iv:tag:ct",
      tokenExpiresAt: new Date(Date.now() + 60_000),
      oauthProvider: "google",
      oauthScopes: null,
      oauthStatus: "pending",
    });

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 0 });
    expect(mockedRefresh).not.toHaveBeenCalled();
    expect(mockedUpdateMany).not.toHaveBeenCalled();
    expect(mockedLogger.info).toHaveBeenCalledWith(
      expect.stringContaining("re-authorization pending"),
      expect.objectContaining({ connectionId: "conn-expiring" })
    );
  });

  it("runOAuthRefreshCycle — failing refresh flips oauthStatus=error + cycle CONTINUES (per-connection isolation)", async () => {
    mockedRefresh
      .mockResolvedValueOnce({ ok: false, errorDescription: "provider rejected the grant" })
      .mockResolvedValueOnce({
        ok: true,
        blob: { accessToken: "ok", refreshToken: "rt", scope: "s", obtainedAt: new Date().toISOString() },
      });
    mockedFindMany.mockResolvedValue([
      expiringRow({ id: "conn-bad" }),
      expiringRow({ id: "conn-good", tokenExpiresAt: new Date(Date.now() + 60_000) }),
    ]);

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 2, refreshed: 1, failed: 1 });
    // The bad row flipped to error with the provider message.
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "conn-bad" }),
        data: expect.objectContaining({ oauthStatus: "error", oauthError: "provider rejected the grant" }),
      })
    );
    // Phase 290 (D-08): the CAS failure write also carries the classified
    // lastError fields alongside oauthStatus=error.
    const badWrite = mockedUpdateMany.mock.calls.find(
      (call: unknown[]) => (call[0] as { where: { id: string } }).where.id === "conn-bad",
    );
    const badData = (badWrite![0] as { data: Record<string, unknown> }).data;
    expect(badData).toMatchObject({
      oauthStatus: "error",
      oauthError: "provider rejected the grant",
      lastErrorCode: "oauth_refresh_failed",
      lastError: "OAuth token refresh failed",
      lastErrorAt: expect.any(Date),
    });
    // The where CAS is unchanged (blob + not-pending guard).
    expect((badWrite![0] as { where: unknown }).where).toEqual({
      id: "conn-bad",
      credentialsEncrypted: "iv:tag:ct",
      oauthStatus: { not: "pending" },
    });
    // The good row still refreshed (cycle did not abort).
    expect(mockedConnect).toHaveBeenCalledWith("conn-good");
  });

  it("runOAuthRefreshCycle — missing refreshToken flips error WITHOUT a fetch call", async () => {
    mockedDecrypt.mockReturnValue({
      ok: true,
      blob: { accessToken: "at", refreshToken: undefined, scope: "s", obtainedAt: new Date().toISOString() },
    });
    mockedFindMany.mockResolvedValue([expiringRow()]);

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 1 });
    expect(mockedUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "conn-expiring" }),
        data: expect.objectContaining({
          oauthStatus: "error",
          lastErrorCode: "oauth_refresh_failed",
          lastError: "OAuth token refresh failed",
          lastErrorAt: expect.any(Date),
        }),
      })
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(mockedRefresh).not.toHaveBeenCalled();
  });

  it("runOAuthRefreshCycle — unconfigured provider client flips error without a refresh call (D-06)", async () => {
    const defaultEnv = envMock();
    envMock.mockReturnValue({
      JWT_SECRET: "test-jwt-secret-for-unit-tests-32ch",
      NODE_ENV: "test",
    });
    try {
      mockedFindMany.mockResolvedValue([expiringRow()]);

      const summary = await runOAuthRefreshCycle();

      expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 1 });
      expect(mockedUpdateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            oauthStatus: "error",
            oauthError: "provider client not configured",
            lastErrorCode: "oauth_refresh_failed",
            lastError: "OAuth token refresh failed",
            lastErrorAt: expect.any(Date),
          }),
        })
      );
      expect(mockedRefresh).not.toHaveBeenCalled();
    } finally {
      envMock.mockReturnValue(defaultEnv);
    }
  });

  it("refresh failure logs metadata only (no provider message, query or token) with host+path", async () => {
    mockedRefresh.mockResolvedValueOnce({
      ok: false,
      errorDescription: "provider rejected the grant SECRET_PROVIDER_MSG",
    });
    mockedFindMany.mockResolvedValue([
      expiringRow({
        id: "conn-meta",
        url: "https://user:pw@mcp.example.com/token?client_secret=SECRET_QUERY_290",
      }),
    ]);

    const summary = await runOAuthRefreshCycle();

    expect(summary).toEqual({ candidates: 1, refreshed: 0, failed: 1 });
    const serializedLogs = JSON.stringify([
      ...mockedLogger.info.mock.calls,
      ...mockedLogger.warn.mock.calls,
      ...mockedLogger.error.mock.calls,
    ]);
    expect(serializedLogs).not.toContain("SECRET_PROVIDER_MSG");
    expect(serializedLogs).not.toContain("SECRET_QUERY_290");
    expect(serializedLogs).not.toContain("user:pw");
    expect(serializedLogs).toContain("https://mcp.example.com/token");
    expect(serializedLogs).toContain("oauth_refresh_failed");
  });
});