// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// Unit tests for the distributed lock service (TEC-03d, D-04) — redlock-based
// reimplementation of the Phase 104-03 hand-rolled SET NX EX + Lua lock.
// Phase 180 dead-code sweep: the backup-mutex half (acquireRedisLock /
// releaseRedisLock / acquireBackupMutex / releaseBackupMutex + heartbeat)
// was removed with its production consumers (moved to the enterprise
// plugin in Phase 146). What remains under test: getRedlock (via
// withDistributedLock) and withDistributedLock itself (local-run fallback,
// redlock.using wrap, ResourceLockedError/ExecutionError skip contract).
//
// Mock strategy:
// - redisService is mocked directly to control getRedis() return value.
// - redlock is mocked (constructor + ResourceLockedError + ExecutionError).

// ─── Mocks ───────────────────────────────────────────────────────────────────

const dlMockRedis = {
  on: jest.fn(),
  get: jest.fn(),
  set: jest.fn().mockResolvedValue("OK"),
  setex: jest.fn().mockResolvedValue("OK"),
  del: jest.fn().mockResolvedValue(1),
  eval: jest.fn().mockResolvedValue(1),
  ping: jest.fn().mockResolvedValue("PONG"),
  disconnect: jest.fn(),
};

const dlMockGetRedis = jest.fn();

jest.mock("../services/redisService", () => ({
  getRedis: dlMockGetRedis,
}));

// D-02: `getRedis() === null` conflates "REDIS_URL absent" with "the client
// could not be constructed". The source reads `getEnv().REDIS_URL` for the
// distinction, so the env is mocked here and each test chooses the state.
let dlMockRedisUrl: string | undefined;
const dlMockInstanceId = "test-instance";
// Mutable: the lock-order suite flips it to "production" to prove the
// development-only assertion is silent there (D-12).
let dlMockNodeEnv = "test";

jest.mock("../config/env", () => ({
  getEnv: () => ({
    REDIS_URL: dlMockRedisUrl,
    INSTANCE_ID: dlMockInstanceId,
    NODE_ENV: dlMockNodeEnv,
  }),
}));

// ─── Redlock mock ─────────────────────────────────────────────────────────────
// Constructor mock + ResourceLockedError class + fake Lock with extend/release.
// The mock instance's acquire/using are jest.fn()s the tests configure.

class MockResourceLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResourceLockedError";
  }
}

class MockExecutionError extends Error {
  attempts: unknown[];
  constructor(message: string, attempts: unknown[] = []) {
    super(message);
    this.name = "ExecutionError";
    this.attempts = attempts;
  }
}

const mockRedlockUsing = jest.fn();
const mockRedlockOn = jest.fn();
const mockRedlockInstance = {
  using: mockRedlockUsing,
  on: mockRedlockOn,
};
const mockRedlockConstructor = jest.fn(() => mockRedlockInstance);

jest.mock("redlock", () => ({
  __esModule: true,
  default: mockRedlockConstructor,
  ResourceLockedError: MockResourceLockedError,
  ExecutionError: MockExecutionError,
}));

jest.mock("../utils/logger", () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

// ─── Helper: fresh module require ─────────────────────────────────────────────

function freshDistributedLock() {
  jest.resetModules();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require("../services/distributedLock");
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("distributedLock — getRedlock (via withDistributedLock)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
    dlMockGetRedis.mockReturnValue(dlMockRedis);
  });

  it("returns null when getRedis() is null → withDistributedLock runs locally", async () => {
    dlMockGetRedis.mockReturnValue(null);
    const { withDistributedLock } = freshDistributedLock();
    const result = await withDistributedLock("reaper:test", 30_000, jest.fn().mockResolvedValue("v"));
    expect(result).toBe("v");
    expect(mockRedlockConstructor).not.toHaveBeenCalled();
  });

  it("constructs a singleton Redlock with retryCount 0 and an error listener when Redis is available", () => {
    const { withDistributedLock } = freshDistributedLock();
    mockRedlockUsing.mockImplementation(
      async (_r: string[], _d: number, _s: unknown, routine: (s: unknown) => Promise<unknown>) =>
        routine({ aborted: false }),
    );
    void withDistributedLock("reaper:probe", 30_000, jest.fn());
    expect(mockRedlockConstructor).toHaveBeenCalledWith([dlMockRedis], {
      driftFactor: 0.01,
      retryCount: 0,
      retryDelay: 200,
      retryJitter: 200,
      automaticExtensionThreshold: 500,
    });
    expect(mockRedlockOn).toHaveBeenCalledWith("error", expect.any(Function));
  });
});

describe("distributedLock — withDistributedLock", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
    dlMockGetRedis.mockReturnValue(dlMockRedis);
    mockRedlockUsing.mockImplementation(
      async (_resources: string[], _duration: number, _settings: unknown, routine: (signal: unknown) => Promise<unknown>) =>
        routine({ aborted: false }),
    );
  });

  it("runs the routine locally when Redis is absent (returns its value)", async () => {
    dlMockGetRedis.mockReturnValue(null);
    const { withDistributedLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("local-result");

    const result = await withDistributedLock("reaper:test", 30_000, routine);
    expect(result).toBe("local-result");
    expect(routine).toHaveBeenCalledTimes(1);
    expect(mockRedlockUsing).not.toHaveBeenCalled();
  });

  it("wraps the routine in redlock.using with retryCount 0 when Redis is available", async () => {
    const { withDistributedLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("locked-result");

    const result = await withDistributedLock("reaper:test", 30_000, routine);
    expect(result).toBe("locked-result");
    expect(mockRedlockUsing).toHaveBeenCalledWith(
      ["reaper:test"],
      30_000,
      { retryCount: 0 },
      expect.any(Function),
    );
  });

  it("returns null ONLY on ResourceLockedError (busy)", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withDistributedLock } = freshDistributedLock();

    const result = await withDistributedLock("reaper:test", 30_000, jest.fn());
    expect(result).toBeNull();
  });

  it("returns null when redlock 5.0.0-beta.2 wraps contention in ExecutionError (Phase 124-01 A3 regression)", async () => {
    // Redlock 5.0.0-beta.2 surfaces a contended acquire (retryCount 0) as an
    // ExecutionError whose attempts[].stats.votesAgainst carries the
    // ResourceLockedError. The smoke-multi-instance A3 uncovered this gap:
    // the old `instanceof ResourceLockedError` catch let it escape.
    const busyStats = {
      membershipSize: 1,
      quorumSize: 1,
      votesFor: new Set(),
      votesAgainst: new Map([[dlMockRedis, new MockResourceLockedError("The operation was applied to: 0 of the 1 requested resources.")]]),
    };
    mockRedlockUsing.mockRejectedValue(new MockExecutionError("The operation was unable to achieve a quorum during its retry window.", [busyStats]));
    const { withDistributedLock } = freshDistributedLock();

    const result = await withDistributedLock("reaper:test", 30_000, jest.fn());
    expect(result).toBeNull();
  });

  it("rethrows non-busy errors", async () => {
    mockRedlockUsing.mockRejectedValue(new Error("redis down"));
    const { withDistributedLock } = freshDistributedLock();

    await expect(
      withDistributedLock("reaper:test", 30_000, jest.fn()),
    ).rejects.toThrow("redis down");
  });
});

describe("distributedLock — withExclusiveLock (write-path locks)", () => {
  // Read AFTER freshDistributedLock(): resetModules re-evaluates the logger
  // mock factory, so a reference captured here would be a different object.
  type LockLogEntry = { level: "info" | "warn"; message: string; meta: Record<string, unknown> };
  function mockLogger(): { info: jest.Mock; warn: jest.Mock } {
    return (jest.requireMock("../utils/logger") as { logger: { info: jest.Mock; warn: jest.Mock } })
      .logger;
  }
  // LOCK-04 / D-08: every withExclusiveLock call emits exactly one structured
  // line. Collect info+warn and keep only the lock lines.
  function lockLogs(): LockLogEntry[] {
    const l = mockLogger();
    const calls: LockLogEntry[] = [
      ...l.info.mock.calls.map(([message, meta]: [string, Record<string, unknown>]) => ({
        level: "info" as const,
        message,
        meta,
      })),
      ...l.warn.mock.calls.map(([message, meta]: [string, Record<string, unknown>]) => ({
        level: "warn" as const,
        message,
        meta,
      })),
    ];
    return calls.filter((c) => typeof c.message === "string" && c.message.includes("[distributed-lock]"));
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
    dlMockRedisUrl = undefined;
    dlMockGetRedis.mockReturnValue(dlMockRedis);
    mockRedlockUsing.mockImplementation(
      async (
        _resources: string[],
        _duration: number,
        _settings: unknown,
        routine: (signal: unknown) => Promise<unknown>,
      ) => routine({ aborted: false }),
    );
  });

  it("runs the routine locally when Redis is absent (single-instance path)", async () => {
    dlMockGetRedis.mockReturnValue(null);
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("local");

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    ).resolves.toBe("local");
    expect(mockRedlockUsing).not.toHaveBeenCalled();
    expect(mockLogger().warn).not.toHaveBeenCalled();
    expect(lockLogs()).toEqual([
      {
        level: "info",
        message: "[distributed-lock] local-single-instance",
        meta: {
          lock: "wiki:repo",
          posture: "fail-closed",
          outcome: "local-single-instance",
          waitMs: 5_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("waits for a contended lock (redlock retries) instead of skipping it", async () => {
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("exclusive");

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    ).resolves.toBe("exclusive");
    // retryCount = ceil(5000 / (150 + 50/2)) = 29 — the wait, expressed as
    // redlock's own retry loop rather than a hand-rolled sleep.
    expect(mockRedlockUsing).toHaveBeenCalledWith(
      ["wiki:repo:a"],
      10_000,
      { retryCount: 29, retryDelay: 150, retryJitter: 50 },
      expect.any(Function),
    );
    expect(lockLogs()).toEqual([
      {
        level: "info",
        message: "[distributed-lock] acquired",
        meta: {
          lock: "wiki:repo",
          posture: "fail-closed",
          outcome: "acquired",
          waitMs: 5_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("runs locally and warns when a peer still holds the lock after the wait", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("fallback");

    await expect(
      withExclusiveLock("connector:session:c:u", 30_000, routine, 2_000, {
        posture: "run-local",
        onUnavailable: "run",
      }),
    ).resolves.toBe("fallback");
    expect(routine).toHaveBeenCalledTimes(1);
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] contended-local",
        meta: {
          lock: "connector:session",
          posture: "run-local",
          outcome: "contended-local",
          waitMs: 2_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("runs locally on a Redis error too — availability never regresses", async () => {
    mockRedlockUsing.mockRejectedValue(new Error("redis down"));
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("local");

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
        posture: "run-local",
        onUnavailable: "run",
      }),
    ).resolves.toBe("local");
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] unavailable-local",
        meta: {
          lock: "wiki:repo",
          posture: "run-local",
          outcome: "unavailable-local",
          waitMs: 5_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("fails closed on contention when the caller asks for it (destructive operations)", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock, DistributedLockBusyError } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("should-not-run");

    await expect(
      withExclusiveLock("mcp:refresh:conn-1", 20_000, routine, 10_000, {
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    ).rejects.toThrow(DistributedLockBusyError);

    expect(routine).not.toHaveBeenCalled();
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] contended-fail",
        meta: {
          lock: "mcp:refresh",
          posture: "fail-closed",
          outcome: "contended-fail",
          waitMs: 10_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("still runs locally on a Redis FAILURE even with onUnavailable: run (no peer is proven)", async () => {
    mockRedlockUsing.mockRejectedValue(new Error("redis unreachable"));
    const { withExclusiveLock } = freshDistributedLock();

    await expect(
      withExclusiveLock("mcp:refresh:conn-1", 20_000, async () => "ran", 10_000, {
        posture: "fail-closed",
        onUnavailable: "run",
      }),
    ).resolves.toBe("ran");
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] unavailable-local",
        meta: {
          lock: "mcp:refresh",
          posture: "fail-closed",
          outcome: "unavailable-local",
          waitMs: 10_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("never re-runs the routine when the routine itself throws", async () => {
    // `redlock.using` rejects for "could not acquire" AND for "the routine
    // threw". The fallback belongs to the first case only: re-running a failed
    // write outside the lock is exactly the double-commit it exists to prevent.
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockRejectedValue(new Error("git commit failed"));

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    ).rejects.toThrow("git commit failed");
    expect(routine).toHaveBeenCalledTimes(1);
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] routine-failed",
        meta: {
          lock: "wiki:repo",
          posture: "fail-closed",
          outcome: "routine-failed",
          waitMs: 5_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("does not re-run the routine when the lease release fails after it ran", async () => {
    // LOCK-02 / D-13: redlock releases the lease in a `finally` AFTER the
    // routine returned. A release failure therefore rejects a promise whose
    // side effect already happened — it must never fall into the local
    // fallback, which would execute the protected write a second time.
    const { withExclusiveLock, LockLeaseLostError } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("written");
    mockRedlockUsing.mockImplementation(
      async (
        _resources: string[],
        _duration: number,
        _settings: unknown,
        inner: () => Promise<unknown>,
      ) => {
        await inner();
        throw new Error("release failed: no quorum");
      },
    );

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    ).rejects.toThrow(LockLeaseLostError);
    expect(routine).toHaveBeenCalledTimes(1);
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] lease-lost",
        meta: {
          lock: "wiki:repo",
          posture: "fail-closed",
          outcome: "lease-lost",
          waitMs: 5_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("propagates the routine's original error when the routine and the release both fail", async () => {
    // redlock's `finally` replaces the routine's error with the release error,
    // so the external marker alone cannot tell us what went wrong. The
    // captured outcome is load-bearing: the caller must see the routine's own
    // failure, never the release error, and the routine must run only once.
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockRejectedValue(new Error("git commit failed"));
    mockRedlockUsing.mockImplementation(
      async (
        _resources: string[],
        _duration: number,
        _settings: unknown,
        inner: () => Promise<unknown>,
      ) => {
        try {
          await inner();
        } catch {
          // The routine threw; redlock still runs the release in `finally`,
          // and that release error becomes the observed rejection.
        }
        throw new Error("release failed: no quorum");
      },
    );

    const caught = await withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
      posture: "fail-closed",
      onUnavailable: "fail",
    }).catch((err: unknown) => err);
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe("git commit failed");
    expect(routine).toHaveBeenCalledTimes(1);
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] routine-failed",
        meta: {
          lock: "wiki:repo",
          posture: "fail-closed",
          outcome: "routine-failed",
          waitMs: 5_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });

  it("runs the routine locally exactly once when the lease is never acquired", async () => {
    // routineStarted must stay false when redlock never invoked the callback:
    // a true acquire failure keeps the documented local-run degradation and
    // must not be swallowed by the lease-lost branch.
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("local-fallback");

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 2_000, {
        posture: "run-local",
        onUnavailable: "run",
      }),
    ).resolves.toBe("local-fallback");
    expect(routine).toHaveBeenCalledTimes(1);
    expect(lockLogs()).toEqual([
      {
        level: "warn",
        message: "[distributed-lock] contended-local",
        meta: {
          lock: "wiki:repo",
          posture: "run-local",
          outcome: "contended-local",
          waitMs: 2_000,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  });
});

// ─── LOCK-01 / LOCK-03: posture × availability matrix ─────────────────────────

describe("distributedLock — posture × availability matrix (LOCK-01 / LOCK-03 / D-02)", () => {
  type LockLogEntry = { level: "info" | "warn"; message: string; meta: Record<string, unknown> };
  function mockLogger(): { info: jest.Mock; warn: jest.Mock } {
    return (jest.requireMock("../utils/logger") as { logger: { info: jest.Mock; warn: jest.Mock } })
      .logger;
  }
  function lockLogs(): LockLogEntry[] {
    const l = mockLogger();
    const calls: LockLogEntry[] = [
      ...l.info.mock.calls.map(([message, meta]: [string, Record<string, unknown>]) => ({
        level: "info" as const,
        message,
        meta,
      })),
      ...l.warn.mock.calls.map(([message, meta]: [string, Record<string, unknown>]) => ({
        level: "warn" as const,
        message,
        meta,
      })),
    ];
    return calls.filter((c) => typeof c.message === "string" && c.message.includes("[distributed-lock]"));
  }

  /** Exactly one lock line, with the fixed-field meta (LOCK-04 / D-08). */
  function expectLockOutcome(
    outcome: string,
    expected: { level: "info" | "warn"; lock: string; posture: string; waitMs: number },
  ): void {
    expect(lockLogs()).toEqual([
      {
        level: expected.level,
        message: `[distributed-lock] ${outcome}`,
        meta: {
          lock: expected.lock,
          posture: expected.posture,
          outcome,
          waitMs: expected.waitMs,
          instanceId: dlMockInstanceId,
        },
      },
    ]);
  }

  function redlockAcquireRoutine(): void {
    mockRedlockUsing.mockImplementation(
      async (
        _resources: string[],
        _duration: number,
        _settings: unknown,
        routine: (signal: unknown) => Promise<unknown>,
      ) => routine({ aborted: false }),
    );
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
    dlMockRedisUrl = undefined;
    dlMockGetRedis.mockReturnValue(dlMockRedis);
    redlockAcquireRoutine();
  });

  it("fail-closed + run + contention → DistributedLockBusyError, routine not called", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock, DistributedLockBusyError } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("must-not-run");

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
        posture: "fail-closed",
        onUnavailable: "run",
      }),
    ).rejects.toBeInstanceOf(DistributedLockBusyError);
    expect(routine).not.toHaveBeenCalled();
    expectLockOutcome("contended-fail", {
      level: "warn",
      lock: "wiki:repo",
      posture: "fail-closed",
      waitMs: 5_000,
    });
  });

  it("fail-closed + fail + contention → DistributedLockBusyError (onUnavailable is not consulted)", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock, DistributedLockBusyError, LockUnavailableError } =
      freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("must-not-run");

    const caught = await withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
      posture: "fail-closed",
      onUnavailable: "fail",
    }).catch((err: unknown) => err);

    expect(caught).toBeInstanceOf(DistributedLockBusyError);
    // Proven contention is never reclassified as unavailability.
    expect(caught).not.toBeInstanceOf(LockUnavailableError);
    expect(routine).not.toHaveBeenCalled();
    expectLockOutcome("contended-fail", {
      level: "warn",
      lock: "wiki:repo",
      posture: "fail-closed",
      waitMs: 5_000,
    });
  });

  it("run-local + run + contention → resolves via local run, routine once, warn logged", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("local");

    await expect(
      withExclusiveLock("connector:session:c:u", 30_000, routine, 2_000, {
        posture: "run-local",
        onUnavailable: "run",
      }),
    ).resolves.toBe("local");
    expect(routine).toHaveBeenCalledTimes(1);
    expectLockOutcome("contended-local", {
      level: "warn",
      lock: "connector:session",
      posture: "run-local",
      waitMs: 2_000,
    });
  });

  it("run-local + fail + contention → resolves via local run (posture governs)", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("local");

    await expect(
      withExclusiveLock("connector:session:c:u", 30_000, routine, 2_000, {
        posture: "run-local",
        onUnavailable: "fail",
      }),
    ).resolves.toBe("local");
    expect(routine).toHaveBeenCalledTimes(1);
    expectLockOutcome("contended-local", {
      level: "warn",
      lock: "connector:session",
      posture: "run-local",
      waitMs: 2_000,
    });
  });

  it("fail-closed + fail + unreachable → LockUnavailableError, routine not called", async () => {
    mockRedlockUsing.mockRejectedValue(new Error("redis unreachable"));
    const { withExclusiveLock, LockUnavailableError } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("must-not-run");

    await expect(
      withExclusiveLock("mcp:refresh:conn-1", 20_000, routine, 10_000, {
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    ).rejects.toBeInstanceOf(LockUnavailableError);
    expect(routine).not.toHaveBeenCalled();
    expectLockOutcome("unavailable-fail", {
      level: "warn",
      lock: "mcp:refresh",
      posture: "fail-closed",
      waitMs: 10_000,
    });
  });

  it("fail-closed + run + unreachable → resolves via local run (no peer is proven)", async () => {
    mockRedlockUsing.mockRejectedValue(new Error("redis unreachable"));
    const { withExclusiveLock } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("local");

    await expect(
      withExclusiveLock("mcp:refresh:conn-1", 20_000, routine, 10_000, {
        posture: "fail-closed",
        onUnavailable: "run",
      }),
    ).resolves.toBe("local");
    expect(routine).toHaveBeenCalledTimes(1);
    expectLockOutcome("unavailable-local", {
      level: "warn",
      lock: "mcp:refresh",
      posture: "fail-closed",
      waitMs: 10_000,
    });
  });

  it("REDIS_URL undefined + getRedis() null → local run for every onUnavailable value", async () => {
    // D-02: `getRedis() === null` alone is NOT the signal — an unset REDIS_URL
    // is a supported single-instance deployment, so `onUnavailable` must not
    // turn it into an error.
    for (const onUnavailable of ["run", "fail"] as const) {
      dlMockGetRedis.mockReturnValue(null);
      const { withExclusiveLock } = freshDistributedLock();
      const routine = jest.fn().mockResolvedValue("local");

      await expect(
        withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
          posture: "fail-closed",
          onUnavailable,
        }),
      ).resolves.toBe("local");
      expect(routine).toHaveBeenCalledTimes(1);
      expectLockOutcome("local-single-instance", {
        level: "info",
        lock: "wiki:repo",
        posture: "fail-closed",
        waitMs: 5_000,
      });
    }
  });

  it("REDIS_URL set + getRedis() null + onUnavailable: fail → LockUnavailableError", async () => {
    // Configured-but-absent lease: the replicas exist, so a fail-declared call
    // site must not degrade silently.
    dlMockRedisUrl = "redis://localhost:6379";
    dlMockGetRedis.mockReturnValue(null);
    const { withExclusiveLock, LockUnavailableError } = freshDistributedLock();
    const routine = jest.fn().mockResolvedValue("must-not-run");

    await expect(
      withExclusiveLock("wiki:repo:a", 10_000, routine, 5_000, {
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    ).rejects.toBeInstanceOf(LockUnavailableError);
    expect(routine).not.toHaveBeenCalled();
    expectLockOutcome("unavailable-fail", {
      level: "warn",
      lock: "wiki:repo",
      posture: "fail-closed",
      waitMs: 5_000,
    });
  });
});

// ─── LOCK-04 / D-08: the fixed-field structured outcome log ──────────────────

describe("distributedLock — LOCK-04 structured outcome log (D-08)", () => {
  function lockLogLine(): { level: "info" | "warn"; message: string; meta: Record<string, unknown> } {
    const l = (jest.requireMock("../utils/logger") as {
      logger: { info: jest.Mock; warn: jest.Mock };
    }).logger;
    const lines = [
      ...l.info.mock.calls.map(([message, meta]: [string, Record<string, unknown>]) => ({
        level: "info" as const,
        message,
        meta,
      })),
      ...l.warn.mock.calls.map(([message, meta]: [string, Record<string, unknown>]) => ({
        level: "warn" as const,
        message,
        meta,
      })),
    ].filter((c) => typeof c.message === "string" && c.message.includes("[distributed-lock]"));
    expect(lines).toHaveLength(1);
    const line = lines[0];
    if (!line) throw new Error("no [distributed-lock] log line emitted");
    return line;
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
    dlMockRedisUrl = undefined;
    dlMockGetRedis.mockReturnValue(dlMockRedis);
    mockRedlockUsing.mockImplementation(
      async (
        _resources: string[],
        _duration: number,
        _settings: unknown,
        routine: (signal: unknown) => Promise<unknown>,
      ) => routine({ aborted: false }),
    );
  });

  it("serializes exactly lock/posture/outcome/waitMs/instanceId and never the resource suffix", async () => {
    const { withExclusiveLock } = freshDistributedLock();

    await withExclusiveLock("wiki:repo:archive-9", 10_000, async () => "ok", 5_000, {
      posture: "fail-closed",
      onUnavailable: "fail",
    });

    const { level, message, meta } = lockLogLine();
    expect(level).toBe("info");
    expect(message).toBe("[distributed-lock] acquired");

    // Round-trip through JSON exactly as logger's printf serializes `meta`.
    const parsed = JSON.parse(JSON.stringify(meta)) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      lock: "wiki:repo",
      posture: "fail-closed",
      outcome: "acquired",
      waitMs: 5_000,
      instanceId: dlMockInstanceId,
    });
    // Exactly those five fields — no error string, no full resource.
    expect(Object.keys(parsed).sort()).toEqual(
      ["instanceId", "lock", "outcome", "posture", "waitMs"].sort(),
    );
    const serialized = JSON.stringify(meta);
    expect(serialized).not.toContain("archive-9");
    expect(serialized).not.toContain("c1:u1");
  });

  it("carries run-local posture on the session lock and drops the per-user suffix", async () => {
    mockRedlockUsing.mockRejectedValue(new MockResourceLockedError("busy"));
    const { withExclusiveLock } = freshDistributedLock();

    await withExclusiveLock("connector:session:c1:u1", 30_000, async () => "ok", 2_000, {
      posture: "run-local",
      onUnavailable: "run",
    });

    const { level, message, meta } = lockLogLine();
    expect(level).toBe("warn");
    expect(message).toBe("[distributed-lock] contended-local");
    expect(meta).toMatchObject({
      lock: "connector:session",
      posture: "run-local",
      outcome: "contended-local",
      waitMs: 2_000,
      instanceId: dlMockInstanceId,
    });
    const serialized = JSON.stringify(meta);
    expect(serialized).not.toContain("c1:u1");
    expect(serialized).not.toContain("archive-9");
  });
});

// ─── LOCK-03 / D-04 / D-05: coordination errors ──────────────────────────────

describe("distributedLock — coordination errors (LOCK-03 / D-04 / D-05)", () => {
  it("bounds retryAfterSeconds to 1..30 on both errors", () => {
    const { DistributedLockBusyError, LockUnavailableError } = freshDistributedLock();

    expect(new DistributedLockBusyError("wiki:repo", 2_000).retryAfterSeconds).toBe(2);
    expect(new DistributedLockBusyError("wiki:repo", 200).retryAfterSeconds).toBe(1);
    expect(new DistributedLockBusyError("wiki:repo", 60_000).retryAfterSeconds).toBe(30);

    expect(new LockUnavailableError("wiki:repo", 2_000).retryAfterSeconds).toBe(2);
    expect(new LockUnavailableError("wiki:repo", 200).retryAfterSeconds).toBe(1);
    expect(new LockUnavailableError("wiki:repo", 60_000).retryAfterSeconds).toBe(30);
  });

  it("isLockCoordinationError covers both lock-coordination errors only", () => {
    const { DistributedLockBusyError, LockUnavailableError, isLockCoordinationError } =
      freshDistributedLock();

    expect(isLockCoordinationError(new DistributedLockBusyError("wiki:repo", 1_000))).toBe(true);
    expect(isLockCoordinationError(new LockUnavailableError("wiki:repo", 1_000))).toBe(true);
    expect(isLockCoordinationError(new Error("x"))).toBe(false);
    expect(isLockCoordinationError("not-an-error")).toBe(false);
  });
});

// ─── LOCK-06 / D-12: the development-only acquisition-order assertion ───────

describe("distributedLock — development-only lock-order assertion (LOCK-06 / D-12)", () => {
  function mockLogger(): { error: jest.Mock } {
    return (jest.requireMock("../utils/logger") as { logger: { error: jest.Mock } }).logger;
  }

  /** The `held → next` pairs logged as order violations, in emission order. */
  function orderViolations(): string[] {
    return mockLogger()
      .error.mock.calls.filter(([message]) => message === "[distributed-lock] lock order violated")
      .map(([, meta]) => (meta as { order: string }).order);
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
    dlMockRedisUrl = undefined;
    dlMockNodeEnv = "test";
    dlMockGetRedis.mockReturnValue(dlMockRedis);
    mockRedlockUsing.mockImplementation(
      async (
        _resources: string[],
        _duration: number,
        _settings: unknown,
        routine: (signal: unknown) => Promise<unknown>,
      ) => routine({ aborted: false }),
    );
  });

  it("isLockOrderEnabled is true outside production and false in production", () => {
    const { isLockOrderEnabled } = freshDistributedLock();
    expect(isLockOrderEnabled("test")).toBe(true);
    expect(isLockOrderEnabled("development")).toBe(true);
    expect(isLockOrderEnabled("production")).toBe(false);
  });

  it("findLockOrderViolation allows the real nesting session → mcp:refresh", () => {
    const { findLockOrderViolation } = freshDistributedLock();
    expect(findLockOrderViolation(new Set(["connector:session"]), "mcp:refresh")).toBeNull();
    expect(findLockOrderViolation(new Set(), "connector:session")).toBeNull();
  });

  it("findLockOrderViolation rejects the inversion mcp:refresh → session", () => {
    const { findLockOrderViolation } = freshDistributedLock();
    expect(findLockOrderViolation(new Set(["mcp:refresh"]), "connector:session")).toBe(
      "mcp:refresh → connector:session",
    );
  });

  it("findLockOrderViolation treats a same-namespace nesting as a violation (redlock is non-reentrant)", () => {
    const { findLockOrderViolation } = freshDistributedLock();
    expect(findLockOrderViolation(new Set(["connector:session"]), "connector:session")).toBe(
      "connector:session → connector:session",
    );
    expect(findLockOrderViolation(new Set(["mcp:refresh"]), "mcp:refresh")).toBe(
      "mcp:refresh → mcp:refresh",
    );
  });

  it("findLockOrderViolation never ranks the independent wiki:repo", () => {
    const { findLockOrderViolation } = freshDistributedLock();
    // Unranked on the held side: an outer wiki lock cannot constrain a session.
    expect(findLockOrderViolation(new Set(["wiki:repo"]), "connector:session")).toBeNull();
    // Unranked as the next acquisition: never a participant.
    expect(findLockOrderViolation(new Set(["connector:session"]), "wiki:repo")).toBeNull();
    expect(findLockOrderViolation(new Set(["wiki:repo"]), "wiki:repo")).toBeNull();
  });

  it("a correctly nested session → mcp:refresh acquisition logs no order violation", async () => {
    const { withExclusiveLock } = freshDistributedLock();

    await withExclusiveLock(
      "connector:session:c1:u1",
      30_000,
      async () =>
        withExclusiveLock("mcp:refresh:conn-1", 20_000, async () => "ok", 1_000, {
          posture: "fail-closed",
          onUnavailable: "fail",
        }),
      1_000,
      { posture: "run-local", onUnavailable: "run" },
    );

    expect(orderViolations()).toEqual([]);
  });

  it("an inverted mcp:refresh → session nesting logs the held → next pair in development", async () => {
    const { withExclusiveLock } = freshDistributedLock();

    await withExclusiveLock(
      "mcp:refresh:conn-1",
      20_000,
      async () =>
        withExclusiveLock("connector:session:c1:u1", 30_000, async () => "ok", 1_000, {
          posture: "run-local",
          onUnavailable: "run",
        }),
      1_000,
      { posture: "fail-closed", onUnavailable: "fail" },
    );

    expect(orderViolations()).toEqual(["mcp:refresh → connector:session"]);
  });

  it("an equal-rank nesting (same namespace) logs the pair — redlock is non-reentrant", async () => {
    const { withExclusiveLock } = freshDistributedLock();

    await withExclusiveLock(
      "connector:session:c1:u1",
      30_000,
      async () =>
        withExclusiveLock("connector:session:c2:u2", 30_000, async () => "ok", 1_000, {
          posture: "run-local",
          onUnavailable: "run",
        }),
      1_000,
      { posture: "run-local", onUnavailable: "run" },
    );

    expect(orderViolations()).toEqual(["connector:session → connector:session"]);
  });

  it("production never asserts: the same inverted nesting emits no order log", async () => {
    dlMockNodeEnv = "production";
    const { withExclusiveLock } = freshDistributedLock();

    await withExclusiveLock(
      "mcp:refresh:conn-1",
      20_000,
      async () =>
        withExclusiveLock("connector:session:c1:u1", 30_000, async () => "ok", 1_000, {
          posture: "run-local",
          onUnavailable: "run",
        }),
      1_000,
      { posture: "fail-closed", onUnavailable: "fail" },
    );

    expect(mockLogger().error).not.toHaveBeenCalled();
  });
});

// ─── LOCK-01 / D-01: the type contract (verified by tsc, not Jest) ───────────

describe("distributedLock — mandatory posture contract (LOCK-01 / D-01)", () => {
  it("pins a 4-argument call as a compile error (@ts-expect-error, checked by tsc)", () => {
    // Jest strips types via @swc/jest, so the runtime assertion below is only
    // about the arrow existing; the REAL verification is
    // `pnpm --filter server typecheck`, where the directive must suppress an
    // actual "Expected 5 arguments" error (an unused directive fails tsc).
    const { withExclusiveLock: withExclusiveLockTyped } =
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require("../services/distributedLock") as typeof import("../services/distributedLock");

    const neverInvoked = () => {
      // @ts-expect-error LOCK-01 D-01 — posture, onUnavailable and waitMs are mandatory
      return withExclusiveLockTyped("wiki:repo:pin", 10_000, async () => "unused", 5_000);
    };

    expect(typeof neverInvoked).toBe("function");
  });
});