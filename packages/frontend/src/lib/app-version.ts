// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// The app version is a build-time constant inlined by `define` in both
// vite.config.ts and vitest.config.ts: in SSR there is no `index.html` to
// inject a script into, so a constant plus a client-side assignment is the
// only mechanism that reaches `window` without a round-trip.
export const APP_VERSION: string = __APP_VERSION__;

/** Expose the version to browser consumers. No-op during SSR. */
export function exposeAppVersion(): void {
  if (typeof window === "undefined") return;
  window.__APP_VERSION__ = APP_VERSION;
}
