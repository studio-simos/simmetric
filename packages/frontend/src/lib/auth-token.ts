// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * SSR-safe access to the JWT stored under the key shared with the legacy UI.
 * The store is intentionally framework-free; `useToken` in `@/hooks/use-token`
 * subscribes React to it.
 *
 * In the desktop shell the JWT also has an origin-independent copy in the OS
 * keyring (G-265-1): `hydrateToken()` restores it before the auth gate settles,
 * and `setToken` / `clearToken` mirror every later transition back to the
 * keyring. Outside the shell the bridge is a no-op and the behaviour is
 * byte-identical to the web build.
 */

import {
  clearSessionToken,
  isDesktopShell,
  loadSessionToken,
  saveSessionToken,
} from "@/lib/desktop-bridge";

export const TOKEN_STORAGE_KEY = "token";

type Listener = () => void;

const listeners = new Set<Listener>();
/** Subscribers to the hydration snapshot consumed by `useTokenHydrated`. */
const hydrationListeners = new Set<Listener>();

/**
 * Whether the desktop restore has resolved. Started `done` outside the desktop
 * shell so the web build's first paint is unchanged; in the shell it starts
 * unresolved and only flips after `hydrateToken()` settles.
 */
let hydrated = !isDesktopShell();

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

export function getToken(): string | null {
  if (!isBrowser()) return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function hasToken(): boolean {
  return getToken() !== null;
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function setToken(token: string): void {
  if (!isBrowser()) return;
  window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  notify();
  void saveSessionToken(token);
}

export function clearToken(): void {
  if (!isBrowser()) return;
  window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  notify();
  void clearSessionToken();
}

export function subscribeToken(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Stable snapshot for `useSyncExternalStore` (strings compare by value). */
export function getTokenSnapshot(): string | null {
  return getToken();
}

function markHydrated(): void {
  hydrated = true;
  for (const listener of hydrationListeners) listener();
}

/**
 * Restore the desktop session from the OS keyring before the auth gate can
 * choose `/login` (G-265-1). The keyring is authoritative: a returned token
 * OVERWRITES any older per-origin localStorage value, so a reused ephemeral
 * port can never shadow a newer copy. A null or failed read leaves
 * localStorage untouched; either way the hydration state flips so the gate can
 * stop rendering its loading surface.
 *
 * The read is never gated behind an empty-localStorage check: on the desktop
 * path the keyring is always consulted.
 */
export async function hydrateToken(): Promise<void> {
  if (!isBrowser() || !isDesktopShell()) {
    markHydrated();
    return;
  }
  try {
    const restored = await loadSessionToken();
    if (restored !== null) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, restored);
      notify();
    }
  } catch {
    // A failed read leaves localStorage untouched; the gate still settles.
  } finally {
    markHydrated();
  }
}

export function subscribeTokenHydrated(listener: Listener): () => void {
  hydrationListeners.add(listener);
  return () => {
    hydrationListeners.delete(listener);
  };
}

export function getTokenHydrated(): boolean {
  return hydrated;
}

/** Test-only: re-arm the hydration state against the current shell detection. */
export function resetTokenHydrationForTests(): void {
  hydrated = !isDesktopShell();
}
