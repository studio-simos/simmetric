// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { withPageLock } from "../services/wikiLockService";

describe("wikiLockService.withPageLock", () => {
  test("propagates the fn resolved value", async () => {
    const result = await withPageLock("archive-1", "page-a", async () => 42);
    expect(result).toBe(42);
  });

  test("propagates the fn rejection and releases the lock", async () => {
    await expect(
      withPageLock("archive-1", "page-err", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    // After the rejection, a fresh call for the same key must resolve — the lock
    // was released in the finally block.
    const result = await withPageLock("archive-1", "page-err", async () => "ok");
    expect(result).toBe("ok");
  });

  test("serializes concurrent calls for the same key (FIFO ordering)", async () => {
    const order: string[] = [];

    // fn1 sets started, waits a tick, then sets done.
    const fn1 = async () => {
      order.push("fn1-start");
      await new Promise<void>((resolve) => setImmediate(resolve));
      order.push("fn1-end");
      return "fn1";
    };

    // fn2 asserts fn1 has completed before it proceeds.
    const fn2 = async () => {
      // fn2 must only run after fn1-end is recorded
      expect(order).toContain("fn1-end");
      order.push("fn2-start");
      order.push("fn2-end");
      return "fn2";
    };

    const [r1, r2] = await Promise.all([
      withPageLock("archive-serial", "page", fn1),
      withPageLock("archive-serial", "page", fn2),
    ]);

    expect(r1).toBe("fn1");
    expect(r2).toBe("fn2");
    expect(order).toEqual(["fn1-start", "fn1-end", "fn2-start", "fn2-end"]);
  });

  test("two pages of ONE archive are serialized: they share a git repository", async () => {
    // The granularity is the archive, not the page: every page of an archive is
    // committed into the same repo, so a per-page lock let the two writes race
    // on index.lock and could make a run record a peer's commit hash.
    const order: string[] = [];
    let releaseA!: () => void;
    const blockerA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });

    const pA = withPageLock("archive-one", "page-a", async () => {
      order.push("a-start");
      await blockerA;
      order.push("a-end");
      return "a";
    });
    const pB = withPageLock("archive-one", "page-b", async () => {
      order.push("b-start");
      order.push("b-end");
      return "b";
    });

    const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    await tick();
    await tick();
    expect(order).toEqual(["a-start"]); // page-b has not started

    releaseA();
    await expect(Promise.all([pA, pB])).resolves.toEqual(["a", "b"]);
    expect(order).toEqual(["a-start", "a-end", "b-start", "b-end"]);
  });

  test("a nested call in the SAME async chain re-enters instead of deadlocking", async () => {
    // The page service takes the lock around every commit, and its callers hold
    // it around a sequence of such calls: `updatePage` -> `propagateRename` ->
    // `updatePage` would otherwise wait on itself forever, because the
    // in-process chain is a queue, not a counter.
    const result = await withPageLock("archive-nested", "page", async () => {
      const inner = await withPageLock("archive-nested", "other", async () => "inner");
      return `outer:${inner}`;
    });

    expect(result).toBe("outer:inner");
  });

  test("different archives run concurrently (independent locks)", async () => {
    const order: string[] = [];
    let releaseA!: () => void;
    const blockerA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });

    const pA = withPageLock("archive-one", "page", async () => {
      order.push("a-start");
      await blockerA;
      order.push("a-end");
      return "a";
    });
    // A different archive means a different repository: no reason to wait.
    const pB = withPageLock("archive-two", "page", async () => {
      order.push("b-start");
      order.push("b-end");
      return "b";
    });

    await pB;
    expect(order).toContain("b-end");
    expect(order).not.toContain("a-end"); // A is still blocked

    releaseA();
    await pA;
    expect(order).toContain("a-end");
  });
});