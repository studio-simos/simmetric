// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * LOCK-05 / D-10 — the re-entrancy marker must die with its lease.
 *
 * The marker lives in an `AsyncLocalStorage` that every descendant of a locked
 * section inherits. Before the fix it was never revoked, so a promise DETACHED
 * inside the section (fire-and-forget, not awaited) kept seeing "this archive
 * is held" after the lock settled and wrote without any lease at all.
 *
 * The distributed seam is replaced by a passthrough so acquisitions are
 * observable without redlock (same idiom as `wikiLockDistributedSeam.test.ts`).
 */

jest.mock("../services/distributedLock", () => ({
  withExclusiveLock: jest.fn(
    async (_resource: string, _ttl: number, routine: () => Promise<unknown>) => routine(),
  ),
}));

import { withPageLock } from "../services/wikiLockService";

const { withExclusiveLock } = jest.requireMock("../services/distributedLock") as {
  withExclusiveLock: jest.Mock;
};

describe("wikiLockService — re-entrancy marker lifecycle (LOCK-05 / D-10)", () => {
  beforeEach(() => {
    withExclusiveLock.mockClear();
  });

  it("a continuation detached inside the lock acquires a lease after release", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let detached!: Promise<string>;

    await expect(
      withPageLock("archive-detach", "page", async () => {
        // Fire-and-forget: created inside the locked section, resumed later.
        detached = (async () => {
          await gate;
          return withPageLock("archive-detach", "page", async () => "resumed");
        })();
        return "outer";
      }),
    ).resolves.toBe("outer");

    // The lease has settled and the continuation has not resumed yet: the
    // marker must already be revoked, not merely unreachable.
    expect(withExclusiveLock).toHaveBeenCalledTimes(1);

    release();
    await expect(detached).resolves.toBe("resumed");
    // A second lease proves the marker did not survive the release.
    expect(withExclusiveLock).toHaveBeenCalledTimes(2);
  });

  it("a nested call DURING the lock still re-enters without a second lease", async () => {
    let callsDuringLock = -1;

    const result = await withPageLock("archive-nested", "page", async () => {
      callsDuringLock = withExclusiveLock.mock.calls.length;
      const inner = await withPageLock("archive-nested", "page", async () => "inner");
      // Re-entrancy is not a lease: the nested call must not acquire again.
      expect(withExclusiveLock).toHaveBeenCalledTimes(callsDuringLock);
      return `outer:${inner}`;
    });

    expect(result).toBe("outer:inner");
    expect(callsDuringLock).toBe(1);
    expect(withExclusiveLock).toHaveBeenCalledTimes(1);
  });

  it("releases a marker inherited by a nested DIFFERENT-archive section", async () => {
    // The map is copied per level, but the marker RECORD is shared: a
    // continuation born in a nested archive-B section references archive A's
    // marker, so releasing the outer archive-A lease revokes it there too
    // (RESEARCH Open Question 4).
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let detached!: Promise<string>;

    await expect(
      withPageLock("archive-cross-a", "page", async () => {
        await withPageLock("archive-cross-b", "page", async () => {
          detached = (async () => {
            await gate;
            return withPageLock("archive-cross-a", "page", async () => "resumed");
          })();
          return "inner";
        });
        return "outer";
      }),
    ).resolves.toBe("outer");

    // Two leases: the outer archive and the nested one.
    expect(withExclusiveLock).toHaveBeenCalledTimes(2);

    release();
    await expect(detached).resolves.toBe("resumed");
    // A THIRD lease: the shared marker for archive A is released.
    expect(withExclusiveLock).toHaveBeenCalledTimes(3);
  });

  it("a sibling branch cannot re-enter a key another sibling holds", async () => {
    // The marker map must be copied per acquisition level. With one mutable
    // map shared by the whole chain, one sibling's acquisition of C was
    // visible to its sibling, which then ran its body WITHOUT a lease while
    // the first sibling still held it — a fail-open.
    let releaseOwner!: () => void;
    const ownerGate = new Promise<void>((resolve) => {
      releaseOwner = resolve;
    });
    let ownerHeld!: () => void;
    const ownerReady = new Promise<void>((resolve) => {
      ownerHeld = resolve;
    });
    let siblingRan = false;

    await expect(
      withPageLock("archive-sibling-a", "page", async () => {
        const owner = withPageLock("archive-sibling-c", "page", async () => {
          ownerHeld();
          await ownerGate;
          return "owner";
        });
        await ownerReady;

        // A sibling branch born from the same parent asks for the SAME key
        // while the owner's lease is live.
        const other = withPageLock("archive-sibling-c", "page", async () => {
          siblingRan = true;
          return "other";
        });
        await Promise.resolve();

        // It must wait for its own lease, not run alongside the owner.
        expect(siblingRan).toBe(false);

        releaseOwner();
        await expect(owner).resolves.toBe("owner");
        await expect(other).resolves.toBe("other");
        return "outer";
      }),
    ).resolves.toBe("outer");

    // A, the owner's C, and the sibling's own C lease.
    expect(withExclusiveLock).toHaveBeenCalledTimes(3);
  });
});
