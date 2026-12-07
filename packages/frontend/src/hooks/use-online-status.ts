// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useSyncExternalStore } from "react";

/**
 * The browser's connectivity bit is an external system: `online`/`offline`
 * events drive it, so `useSyncExternalStore` keeps the value in sync without an
 * effect that re-renders the tree on mount (PWA-03).
 *
 * `navigator.onLine` reports the network **interface**, not reachability: a
 * captive portal can read as online (RESEARCH Pitfall 10). The existing stream
 * error path is the functional backstop; no polling probe is added.
 */
function subscribe(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/**
 * `getServerSnapshot` is the constant `true` so the server render and hydration
 * agree — installation is connectivity-agnostic — and the client snapshot
 * corrects it after hydration.
 */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );
}
