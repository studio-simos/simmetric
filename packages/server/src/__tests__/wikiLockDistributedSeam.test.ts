// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Scaling step 2 — the wiki page lock must hand every write to the distributed
 * lock, INSIDE the in-process chain (a replica never waits on its own lease).
 *
 * The distributed implementation itself is covered by distributedLock.test.ts
 * and by the live two-process probe; here the seam is replaced by a passthrough
 * so the naming and the call site are what gets pinned.
 */

jest.mock("../services/distributedLock", () => ({
  withExclusiveLock: jest.fn(async (_resource: string, _ttl: number, routine: () => Promise<unknown>) =>
    routine(),
  ),
}));

import { withPageLock } from "../services/wikiLockService";

const { withExclusiveLock } = jest.requireMock("../services/distributedLock") as {
  withExclusiveLock: jest.Mock;
};

describe("wikiLockService — distributed seam", () => {
  beforeEach(() => {
    withExclusiveLock.mockClear();
  });

  it("runs the page write under the archive-scoped distributed lock", async () => {
    await expect(withPageLock("archive-9", "intro", async () => "written")).resolves.toBe("written");

    expect(withExclusiveLock).toHaveBeenCalledTimes(1);
    expect(withExclusiveLock).toHaveBeenCalledWith(
      "wiki:repo:archive-9",
      10_000,
      expect.any(Function),
      10_000,
      // Fail closed on contention: two replicas committing into the same
      // repository must not run unsynchronized.
      { posture: "fail-closed", onUnavailable: "fail" },
    );
  });

  it("acquires once per write, sequenced by the in-process chain", async () => {
    const order: string[] = [];

    await Promise.all([
      withPageLock("archive-9", "page", async () => {
        order.push("one");
      }),
      withPageLock("archive-9", "page", async () => {
        order.push("two");
      }),
    ]);

    // Two leases, never two at once: the second waits for the first to settle
    // before it even asks for the lock.
    expect(withExclusiveLock).toHaveBeenCalledTimes(2);
    expect(order).toEqual(["one", "two"]);
  });

  it("a failed caller does not poison the callers queued behind it", async () => {
    // The chain carries ORDER, not outcomes: a contended lease or a throwing
    // git commit must fail only the caller it belongs to. Before the fix, every
    // waiter inherited the rejection and its body never ran.
    withExclusiveLock.mockRejectedValueOnce(new Error("busy"));

    const order: string[] = [];
    const first = withPageLock("archive-queue", "page", async () => {
      order.push("first");
      return "first";
    });
    const second = withPageLock("archive-queue", "page", async () => {
      order.push("second");
      return "second";
    });

    await expect(first).rejects.toThrow("busy");
    await expect(second).resolves.toBe("second");
    expect(order).toEqual(["second"]);
  });

  it("propagates a routine rejection (the finally still releases the chain)", async () => {
    await expect(
      withPageLock("archive-9", "bad", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    await expect(withPageLock("archive-9", "bad", async () => "ok")).resolves.toBe("ok");
  });
});
