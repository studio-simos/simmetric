// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useSyncExternalStore } from "react";

import {
  getTokenHydrated,
  getTokenSnapshot,
  subscribeToken,
  subscribeTokenHydrated,
} from "@/lib/auth-token";

/** Reactive JWT token; `null` during SSR and on the first client render. */
export function useToken(): string | null {
  return useSyncExternalStore(subscribeToken, getTokenSnapshot, () => null);
}

/**
 * Whether the desktop keyring restore has resolved (G-265-1). `true` on the
 * server and outside the desktop shell, so the web build renders immediately;
 * in the shell it stays `false` until `hydrateToken()` settles, which keeps the
 * auth gate on its loading surface instead of flashing `/login`.
 */
export function useTokenHydrated(): boolean {
  return useSyncExternalStore(
    subscribeTokenHydrated,
    getTokenHydrated,
    () => true,
  );
}
