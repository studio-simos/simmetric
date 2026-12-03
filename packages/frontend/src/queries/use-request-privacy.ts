// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import {
  normalizeRequestPrivacy,
  type RequestPrivacyVerdict,
} from "@/lib/privacy-request-normalize";
import { queryKeys } from "@/lib/query-keys";

/**
 * One document's own request log, the feed behind the draft's privacy chip.
 * Decorative surface: callers render nothing on `null`, error or zero rows.
 */
export function useDocumentPrivacy(documentId: string | null) {
  return useQuery<RequestPrivacyVerdict | null, ApiError>({
    queryKey: queryKeys.privacyLedger.request(documentId ?? ""),
    queryFn: async () => {
      if (!documentId) return null;
      return normalizeRequestPrivacy(
        await apiGet<unknown>(
          `/documents/${encodeURIComponent(documentId)}/privacy-ledger?limit=20`,
        ),
      );
    },
    enabled: Boolean(documentId) && hasToken(),
    staleTime: 30_000,
  });
}
