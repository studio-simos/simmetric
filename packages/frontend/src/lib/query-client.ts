// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import { clearToken } from "@/lib/auth-token";

/**
 * One retry for transient failures; never for auth or rate-limit responses.
 * Extracted so the policy is unit-testable without a live QueryClient.
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  // A WASM load failure is a page-session fact, not a transient HTTP error:
  // the loader makes exactly one attempt and the shared normalizer cache keeps
  // the failure, so replaying the query would only replay the rejection. The
  // literal is intentional — importing `wasm-normalizers` (where
  // `WASM_LOAD_FAILED` lives) would pull the wasm-bindgen glue into the SSR
  // query-client graph.
  if (error instanceof Error && error.message === "wasm-load-failed") return false;
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { status: number }).status;
    if (status === 401 || status === 403 || status === 429) return false;
  }
  return failureCount < 1;
}

/**
 * Per-router instance (never a module singleton): the SSR server shares the
 * process across requests, so a singleton would leak one user's cache into
 * another's render.
 */
export function createQueryClient(): QueryClient {
  const handleAuthError = (error: unknown): void => {
    if (error instanceof ApiError && error.status === 401) {
      // Centralized session expiry: drop the token and every cached query so
      // the next user in this tab cannot see the previous user's data.
      clearToken();
      client.clear();
    }
  };

  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: handleAuthError }),
    mutationCache: new MutationCache({ onError: handleAuthError }),
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        refetchOnWindowFocus: true,
        retry: shouldRetry,
      },
      mutations: {
        retry: false,
      },
    },
  });

  return client;
}
