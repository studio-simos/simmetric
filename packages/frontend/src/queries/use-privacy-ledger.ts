// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { normalizePrivacyLedger, type PrivacyLedgerRead } from "@/lib/privacy-ledger-normalize";
import { queryKeys } from "@/lib/query-keys";

/** The admin ledger feed: one offset, one cached page. */
export function usePrivacyLedger(enabled: boolean, offset: number, pageSize = 20) {
  return useQuery<PrivacyLedgerRead | null, ApiError>({
    queryKey: queryKeys.privacyLedger.panel(offset),
    queryFn: async () =>
      normalizePrivacyLedger(
        await apiGet<unknown>(`/privacy-ledger?limit=${pageSize}&offset=${offset}`),
      ),
    enabled: enabled && hasToken(),
    staleTime: 30_000,
  });
}
