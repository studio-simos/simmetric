// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Serializing lock for wiki write operations.
 *
 * The lock spans filesystem write, database update, and git commit, to prevent
 * interleaved writes that could corrupt page state or git history.
 *
 * GRANULARITY — the archive, not the page. Every page of an archive lives in
 * ONE git repository (`storage/archives/<slug>`), and the write path ends with
 * a `git add` + commit in it plus a `git log -n 1` read to record the resulting
 * hash on the WikiEditRun. Two writes to DIFFERENT pages of the same archive
 * therefore share the same index and refs: keying the lock per page let them
 * race on `index.lock` and could make a run record a peer's commit. The `slug`
 * parameter is kept for call-site readability and logging, but it does not
 * partition the lock.
 *
 * Multi-instance (scaling step 2): the promise chain orders callers inside THIS
 * process (that half also covers the no-Redis deployment); the write then runs
 * under an archive-scoped distributed lease so two replicas cannot interleave
 * their file write plus git commit. The call site declares `fail-closed` with
 * `onUnavailable: "fail"`: a replica that cannot take the lease fails the write
 * instead of running unsynchronized against a peer.
 *
 * Callers on EVERY write path enter this lock: `archivePageService`
 * (`createPage`, `updatePage`, `deletePage`, the generated-page deletes and
 * the wikilink merge) and `wikiWriteService.applyWikiEdit` (the approval path)
 * all wrap their git commit in `withPageLock`. The re-entrancy marker is
 * revoked when the lease settles, so a promise detached inside a locked
 * section and resumed after release takes the lock normally instead of
 * writing unlatched.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import { withExclusiveLock } from "./distributedLock";

const archiveLocks = new Map<string, Promise<unknown>>();

/**
 * A live re-entrancy marker: present in the chain's map while its lease is
 * held, and flipped — never deleted from the copies that inherited it — when
 * the lease settles. The record object is SHARED by every copy, which is what
 * makes revocation observable to a detached continuation (LOCK-05).
 */
interface HeldLockMarker {
  released: boolean;
}

/**
 * Lock keys held by the CURRENT async chain.
 *
 * The lock is RE-ENTRANT on purpose: the page service takes it around every
 * git commit, and its callers (the wiki approval path) already hold it around
 * a sequence of such calls — `updatePage` → `propagateRename` → `updatePage`
 * would otherwise wait on itself forever, because the in-process chain is a
 * queue, not a counter.
 *
 * The map is COPIED per acquisition level, while the marker objects it holds
 * are shared. Both halves are load-bearing:
 *
 * - Copying is what keeps re-entrancy scoped to one async BRANCH. One mutable
 *   map shared by the whole chain let a sibling branch's acquisition be seen
 *   by its sibling, which then re-entered without a lease — a fail-open.
 * - Sharing the marker RECORD is what lets a detached continuation observe
 *   revocation after the lease settles (LOCK-05 / D-10): the settle flips
 *   `released` on the object every copy references.
 */
const heldArchiveLocks = new AsyncLocalStorage<ReadonlyMap<string, HeldLockMarker>>();

/** Resource namespace: ONE lock per archive repository, cross-replica. */
const REPO_LOCK_PREFIX = "wiki:repo:";
const REPO_LOCK_TTL_MS = 10_000;
const REPO_LOCK_WAIT_MS = 10_000;

/**
 * Acquire the archive write lock and execute `fn` exclusively.
 *
 * The lock is released in a `.finally()` block once `fn` completes
 * or throws. If multiple callers request the same lock concurrently,
 * they are serialized in FIFO order.
 *
 * @param archiveId - The archive UUID (the lock's actual granularity)
 * @param slug - The page slug — carried for the caller's clarity; see above
 * @param fn - The async function to run under the lock
 * @returns The result of `fn`
 */
export async function withPageLock<T>(
  archiveId: string,
  _slug: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = archiveId;

  // Already held by this async BRANCH: run nested, no second lease (which
  // would also be a self-deadlock on redlock's non-reentrant key). A marker
  // whose lease already settled does NOT count — that is the LOCK-05 guard.
  const held = heldArchiveLocks.getStore();
  if (held?.get(key)?.released === false) return fn();

  // The marker this acquisition owns. The `.finally` below flips it on the
  // same object every descendant's map copy references (D-10 / LOCK-05).
  let acquiredMarker: HeldLockMarker | undefined;

  const previous = archiveLocks.get(key);
  const next = (previous ?? Promise.resolve())
    // Ordering ONLY: a failed predecessor (a contended lease, a throwing git
    // commit) must not be inherited by the waiters queued behind it — they
    // would all fail with someone else's error and their bodies would never
    // run. Same idiom as `withSessionLock`/`withConnectionLock`: the chain
    // carries sequence, not outcomes.
    .catch(() => undefined)
    // Inside the in-process chain, so this replica never waits on its own lease.
    .then(() =>
      // lock-posture: fail-closed/fail — pinned by lockPostureInventory.test.ts (D-11); do not edit without the pin
      withExclusiveLock(`${REPO_LOCK_PREFIX}${key}`, REPO_LOCK_TTL_MS, () => {
        // Per-level COPY of the parent map plus a fresh shared marker. Sibling
        // branches therefore cannot see each other's acquisitions, while every
        // descendant still references this marker and observes its release.
        const counters = new Map<string, HeldLockMarker>(heldArchiveLocks.getStore());
        const marker: HeldLockMarker = { released: false };
        counters.set(key, marker);
        acquiredMarker = marker;
        return heldArchiveLocks.run(counters, fn);
      }, REPO_LOCK_WAIT_MS, {
        // The nested case is handled above; a contended lease here means a PEER
        // replica is writing this archive, and a wiki write must not run
        // unsynchronized against it. Fail closed and let the caller retry.
        posture: "fail-closed",
        onUnavailable: "fail",
      }),
    )
    .finally(() => {
      // Revoke the marker when the lease settles. The flip is in place on the
      // object every descendant's map copy references, so a detached
      // continuation sees the key released and takes the lock normally.
      if (acquiredMarker) {
        acquiredMarker.released = true;
      }
      if (archiveLocks.get(key) === next) {
        archiveLocks.delete(key);
      }
    });
  archiveLocks.set(key, next);
  return next as Promise<T>;
}
