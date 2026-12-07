// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * How many chat SSE streams this tab currently has open.
 *
 * The shell-worker update flow reads this: a `controllerchange` reload must
 * never interrupt an in-flight stream, so the reload waits until the counter
 * returns to zero (PWA-03, T-262-05).
 *
 * Framework-free and in-memory per tab — the `auth-token` listener-Set shape.
 * The returned end handle is idempotent: `send`'s `finally` and `stop` may both
 * release the same stream, and only one release may decrement.
 */

type Listener = () => void;

const listeners = new Set<Listener>();

let activeStreams = 0;

function notify(): void {
  // Iterate a copy: a subscriber added during the pass is not notified for it.
  for (const listener of Array.from(listeners)) listener();
}

/**
 * Marks a stream as started and returns its end handle. Calling the handle more
 * than once decrements only once, so a stop path racing the stream's `finally`
 * cannot underflow the counter.
 */
export function beginStreamActivity(): () => void {
  activeStreams += 1;
  notify();
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    activeStreams -= 1;
    notify();
  };
}

/** True while at least one stream is open in this tab. */
export function isStreamActive(): boolean {
  return activeStreams > 0;
}

/** Boolean snapshot for `useSyncExternalStore` (booleans compare by value). */
export function getStreamActivitySnapshot(): boolean {
  return activeStreams > 0;
}

export function subscribeStreamActivity(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
