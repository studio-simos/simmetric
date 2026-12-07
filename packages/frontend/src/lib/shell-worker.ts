// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Browser-side registration of the generated shell service worker, plus the
 * update snapshot the UI reads through `useSyncExternalStore`.
 *
 * Framework-free on purpose: `useShellWorker`-style hooks subscribe to the
 * exported store, so this module stays testable without React.
 *
 * The worker script and its scope both derive from the app base with `withBase`
 * (PWA-01): `/sw.js` + `/` at the root, `/next/sw.js` + `/next/` under a base
 * path. Registration is refused in `vite dev` (RESEARCH Pitfall 6): a dev-scoped
 * worker outlives the dev server and serves stale assets into the next session.
 */

import { withBase } from "@/lib/base-path";

/** The emitted worker file, relative to the app root. */
const SHELL_WORKER_PATH = "/sw.js";

/** The app root; `withBase(base, "/")` is the correct scope expression. */
const SHELL_WORKER_SCOPE = "/";

/** The update state the banner renders. */
export type ShellWorkerSnapshot = { updateReady: boolean };

/**
 * The shared empty snapshot. `getServerShellWorkerSnapshot` returns this SAME
 * frozen object on every call, so hydration cannot loop (SSR is
 * installation-agnostic) — the `plugin-manifest` precedent.
 */
const INITIAL: ShellWorkerSnapshot = Object.freeze({ updateReady: false });

type Listener = () => void;

const listeners = new Set<Listener>();

/** Never a fresh object in an unchanged state — identity is the change signal. */
let snapshot: ShellWorkerSnapshot = INITIAL;

/** The resolved registration, kept for the update lifecycle. */
let registration: ServiceWorkerRegistration | null = null;

/** The worker script, joined onto the app's base path. */
export function shellWorkerUrl(base: string): string {
  return withBase(base, SHELL_WORKER_PATH);
}

/** The worker scope, joined onto the app's base path (`/` or `/next/`). */
export function shellWorkerScope(base: string): string {
  return withBase(base, SHELL_WORKER_SCOPE);
}

/** True only where the browser actually offers Service Workers. */
export function isShellWorkerSupported(): boolean {
  return typeof window !== "undefined" && "serviceWorker" in navigator;
}

/** The current snapshot. */
export function getShellWorkerSnapshot(): ShellWorkerSnapshot {
  return snapshot;
}

/** The server snapshot: the same frozen object every time. */
export function getServerShellWorkerSnapshot(): ShellWorkerSnapshot {
  return INITIAL;
}

export function subscribeShellWorker(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Registers the shell worker under the app base. No-ops in `vite dev` (a stale
 * dev worker is a real trap) and where the API is unavailable. A failed
 * registration is swallowed: the app works without offline support.
 */
export async function registerShellWorker(
  base: string,
  options?: { isDev?: boolean },
): Promise<void> {
  const isDev = options?.isDev ?? import.meta.env.DEV;
  if (isDev) return;
  if (!isShellWorkerSupported()) return;

  try {
    registration = await navigator.serviceWorker.register(shellWorkerUrl(base), {
      scope: shellWorkerScope(base),
      // T-262-01: never consult the HTTP cache for the worker script, so an
      // old worker cannot survive behind a cached response.
      updateViaCache: "none",
    });
  } catch {
    return;
  }

  // Kept for the update lifecycle (task 2); an unchanged state keeps object
  // identity for subscribers.
  void registration;
}
