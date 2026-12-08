// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { normalizeImageModels } from "@/lib/image-normalize";
import type { ImageModelOption } from "@/lib/image-types";
import { queryKeys } from "@/lib/query-keys";

/**
 * Phase 264 (IMG-04, D-03/D-28) — the image models this caller may pick.
 *
 * The server gates the catalog on `image:generate` + `image_generation`, so a
 * caller without the grant gets a 403 and the panel renders its error state
 * rather than an empty picker that looks like a configuration problem.
 */
export function useImageModels(enabled = true) {
  return useQuery<ImageModelOption[], ApiError>({
    queryKey: queryKeys.images.models,
    queryFn: async () =>
      normalizeImageModels(await apiGet<unknown>("/providers/models/image")),
    enabled: enabled && hasToken(),
    staleTime: 30_000,
  });
}
