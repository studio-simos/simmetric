// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Scaling step 6 — instance-license convergence.
 *
 * The read API (`getLicenseInfo`/`isFeatureEnabled`/`getFeatureLimit`) is
 * synchronous and stays cache-backed; this module only moves the INVALIDATION
 * across replicas. The re-derivation itself is covered by the license suites;
 * here the version probe and the no-Redis no-op are what get pinned.
 */

jest.mock("../utils/logger", () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../services/redisService", () => ({ getRedis: jest.fn(() => null) }));

jest.mock("../services/licenseService", () => ({ rebuildLicenseFromEnv: jest.fn() }));

jest.mock("../services/pluginLicenseService", () => ({
  resolveInstanceLicenseFromDB: jest.fn(async () => undefined),
}));

import { logger } from "../utils/logger";
import { rebuildLicenseFromEnv } from "../services/licenseService";
import { resolveInstanceLicenseFromDB } from "../services/pluginLicenseService";
import {
  __resetLicenseConvergenceForTest,
  markLicenseChanged,
  startLicenseConvergence,
  stopLicenseConvergence,
} from "../services/licenseConvergence";

const { getRedis: mockGetRedis } = jest.requireMock("../services/redisService") as {
  getRedis: jest.Mock;
};
const mockRebuild = rebuildLicenseFromEnv as jest.Mock;
const mockResolve = resolveInstanceLicenseFromDB as jest.Mock;
const mockLogger = logger as unknown as { info: jest.Mock; warn: jest.Mock };

/** A one-key Redis: `get`/`set` over a mutable value. */
function fakeRedis(initial: string | null) {
  const state = { value: initial };
  return {
    state,
    get: jest.fn(async () => state.value),
    set: jest.fn(async (_key: string, value: string) => {
      state.value = value;
      return "OK";
    }),
  };
}

const POLL_ADVANCE_MS = 30_000;

describe("licenseConvergence", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    __resetLicenseConvergenceForTest();
    mockGetRedis.mockReturnValue(null);
    jest.useFakeTimers();
  });

  afterEach(() => {
    stopLicenseConvergence();
    jest.useRealTimers();
  });

  it("does nothing at all without Redis (single instance, the route already applied it)", async () => {
    startLicenseConvergence();
    await jest.advanceTimersByTimeAsync(POLL_ADVANCE_MS * 3);

    expect(mockRebuild).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockLogger.info).toHaveBeenCalledWith(expect.stringContaining("convergence disabled"));

    // And there is nobody to notify either.
    await markLicenseChanged();
    expect(mockGetRedis).toHaveBeenCalled();
  });

  it("re-derives the cache only when the published version moved", async () => {
    const redis = fakeRedis("v1");
    mockGetRedis.mockReturnValue(redis);
    startLicenseConvergence();

    await jest.advanceTimersByTimeAsync(POLL_ADVANCE_MS);
    expect(mockRebuild).toHaveBeenCalledTimes(1);
    expect(mockResolve).toHaveBeenCalledTimes(1);
    expect(mockLogger.info).toHaveBeenCalledWith(
      expect.stringContaining("another replica changed it"),
      expect.objectContaining({ version: "v1" }),
    );

    // Same version → no work.
    await jest.advanceTimersByTimeAsync(POLL_ADVANCE_MS);
    expect(mockRebuild).toHaveBeenCalledTimes(1);

    // A peer published a new one.
    redis.state.value = "v2";
    await jest.advanceTimersByTimeAsync(POLL_ADVANCE_MS);
    expect(mockRebuild).toHaveBeenCalledTimes(2);
    expect(mockResolve).toHaveBeenCalledTimes(2);
  });

  it("leaves the boot-derived cache alone when no change was ever published", async () => {
    mockGetRedis.mockReturnValue(fakeRedis(null));
    startLicenseConvergence();

    await jest.advanceTimersByTimeAsync(POLL_ADVANCE_MS);

    expect(mockRebuild).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it("markLicenseChanged publishes a version and does not re-apply it locally", async () => {
    const redis = fakeRedis(null);
    mockGetRedis.mockReturnValue(redis);
    startLicenseConvergence();

    await markLicenseChanged();
    expect(redis.set).toHaveBeenCalledWith("license:instance:version", expect.any(String));
    expect(redis.state.value).toEqual(expect.any(String));

    // The route already applied it here: the probe must stay quiet.
    await jest.advanceTimersByTimeAsync(POLL_ADVANCE_MS);
    expect(mockRebuild).not.toHaveBeenCalled();
  });

  it("never throws when Redis misbehaves — the local license stays authoritative", async () => {
    mockGetRedis.mockReturnValue({
      get: jest.fn(async () => {
        throw new Error("redis down");
      }),
      set: jest.fn(async () => {
        throw new Error("redis down");
      }),
    });
    startLicenseConvergence();

    await expect(jest.advanceTimersByTimeAsync(POLL_ADVANCE_MS)).resolves.toBeUndefined();
    await expect(markLicenseChanged()).resolves.toBeUndefined();

    expect(mockRebuild).not.toHaveBeenCalled();
    expect(mockResolve).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.stringContaining("could not publish"),
      expect.anything(),
    );
  });
});
