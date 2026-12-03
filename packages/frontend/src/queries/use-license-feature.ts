// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { readLicenseFeature, readLicenseTier } from "@/lib/license-feature-normalize";
import { queryKeys } from "@/lib/query-keys";

/**
 * One resolved licence flag, tri-state: `true`, `false`, or `null` when the
 * licence body could not be read. `null` is "I do not know", never "off": an
 * unreadable body must not make the UI refuse something the server allows.
 */
export function useLicenseFeature(flag: string, enabled = true) {
  return useQuery<boolean | null, ApiError>({
    queryKey: queryKeys.license.feature(flag),
    queryFn: async () => readLicenseFeature(await apiGet<unknown>("/license/info"), flag),
    enabled,
    staleTime: 30_000,
  });
}

/**
 * The installation tier, tri-state like the flags: `null` means the body was
 * unreadable, so callers must not treat it as Community.
 */
export function useLicenseTier() {
  return useQuery<"community" | "enterprise" | null, ApiError>({
    queryKey: queryKeys.license.info,
    queryFn: async () => readLicenseTier(await apiGet<unknown>("/license/info")),
    staleTime: 30_000,
  });
}
