// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useSyncExternalStore } from "react";

import { getTokenSnapshot, subscribeToken } from "@/lib/auth-token";

/** Reactive JWT token; `null` during SSR and on the first client render. */
export function useToken(): string | null {
  return useSyncExternalStore(subscribeToken, getTokenSnapshot, () => null);
}
