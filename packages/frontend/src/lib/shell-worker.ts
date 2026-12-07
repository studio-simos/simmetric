// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Browser-side registration of the generated shell service worker, the update
 * snapshot the banner reads through `useSyncExternalStore`, and the guarded
 * reload that must never interrupt an active chat stream (PWA-03).
 *
 * Framework-free on purpose: `useShellWorker`-style hooks subscribe to the
 * exported store, so this module stays testable without React.
 *
 * The worker script and its scope both derive from the app base with `withBase`
 * (PWA-01): `/sw.js` + `/` at the root, `/next/sw.js` + `/next/` under a base
 * path. Registration is refused in `vite dev` (RESEARCH Pitfall 6): a dev-scoped
 * worker outlives the dev server and serves stale assets into the next session.
 *
 * Update contract (T-262-05):
 * - a new worker always WAITS — `install` never activates it and this module
 *   never activates it itself;
 * - the banner appears only when a waiting worker actually exists, never while
 *   one is still installing;
 * - `applyShellUpdate()` posts `{ type: "SKIP_WAITING" }` on the user's action;
 * - `controllerchange` reloads only when no chat stream is active, otherwise it
 *   defers the reload to the stream-activity subscription.
 */

import { withBase } from "@/lib/base-path";
import { isStreamActive, subscribeStreamActivity } from "@/lib/stream-activity";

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

/** True while a `controllerchange`-driven reload is waiting for streams to end. */
let pendingReload = false;

/** True when the user hid the banner for the current waiting worker. */
let dismissed = false;

/** Guard so a duplicate `controllerchange` cannot reload twice. */
let reloading = false;

/**
 * Whether the page was controlled BEFORE the current `controllerchange`.
 * The first install claims the page (`clients.claim()`), which fires
 * `controllerchange` with no prior controller: that transition must not
 * reload (it would drop first-run input), but later updates must.
 */
let hadController = false;

/** Test seam (the Phase 196 `lib/redirect.ts` precedent): production is `null`. */
let reloadHandler: (() => void) | null = null;

/** Bound once per module lifetime, so repeated registrations cannot multiply. */
let listenersBound = false;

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
 * Replaces the reload action. Production leaves this `null` and `reloadNow()`
 * falls back to `window.location.reload()`; tests inject a spy because jsdom's
 * `window.location` is non-configurable.
 */
export function setShellWorkerReloadHandler(handler: (() => void) | null): void {
  reloadHandler = handler;
}

/** Iterate a copy: a subscriber added during the pass is not notified for it. */
function notify(): void {
  for (const listener of Array.from(listeners)) listener();
}

/**
 * Publishes a NEW snapshot object on a real transition. A `true` transition is
 * a new waiting worker, so any previous dismissal no longer applies.
 */
function publish(updateReady: boolean): void {
  if (updateReady) dismissed = false;
  if (snapshot.updateReady === updateReady) return;
  snapshot = Object.freeze({ updateReady });
  notify();
}

/** Reloads once. Guarded so a pending reload and a direct change cannot double. */
function reloadNow(): void {
  if (reloading) return;
  reloading = true;
  if (reloadHandler !== null) {
    reloadHandler();
    return;
  }
  window.location.reload();
}

function onControllerChange(): void {
  if (!hadController) {
    // First install: `clients.claim()` just took control of an uncontrolled
    // page. Mark it controlled for the NEXT update; never reload here.
    hadController = true;
    return;
  }
  if (!isStreamActive()) {
    reloadNow();
    return;
  }
  if (pendingReload) return;
  pendingReload = true;
  const unsubscribe = subscribeStreamActivity(() => {
    if (isStreamActive()) return;
    pendingReload = false;
    unsubscribe();
    reloadNow();
  });
}

/**
 * `updatefound` fires while the new worker is still INSTALLING, so
 * `registration.waiting` is still null. Announce only once that worker reaches
 * `"installed"` with a waiting registration — otherwise the banner would offer
 * an Apply action with nothing to apply. The first install (no controller) never
 * announces.
 */
function onUpdateFound(reg: ServiceWorkerRegistration): void {
  const worker = reg.installing;
  if (worker === null) return;
  if (navigator.serviceWorker.controller === null) return;

  const announce = (): void => {
    if (worker.state === "installed" && reg.waiting !== null) publish(true);
  };

  if (worker.state === "installed") {
    announce();
    return;
  }
  worker.addEventListener("statechange", announce);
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

  // Capture the pre-registration control state once: `controllerchange` on a
  // first install must not reload (CR-02), while every later update must.
  hadController = navigator.serviceWorker.controller !== null;

  let reg: ServiceWorkerRegistration;
  try {
    reg = await navigator.serviceWorker.register(shellWorkerUrl(base), {
      scope: shellWorkerScope(base),
      // T-262-01: never consult the HTTP cache for the worker script, so an
      // old worker cannot survive behind a cached response.
      updateViaCache: "none",
    });
  } catch {
    return;
  }

  registration = reg;

  // An update may already be waiting (a previous page load activated it), and
  // only a controlled page can offer to apply it — never the first install.
  if (navigator.serviceWorker.controller !== null && reg.waiting !== null) {
    publish(true);
  }

  if (!listenersBound) {
    reg.addEventListener("updatefound", () => {
      onUpdateFound(reg);
    });
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    listenersBound = true;
  }
}

/**
 * Posts `SKIP_WAITING` to the waiting worker. Returns `false` without posting
 * when no waiting worker exists — the banner uses that to refuse entering its
 * applying state over a target that has disappeared.
 */
export function applyShellUpdate(): boolean {
  if (registration === null || registration.waiting === null) return false;
  registration.waiting.postMessage({ type: "SKIP_WAITING" });
  return true;
}

/** Hides the banner for the current waiting worker. */
export function dismissShellUpdate(): void {
  if (!snapshot.updateReady && dismissed) return;
  dismissed = true;
  publish(false);
}
