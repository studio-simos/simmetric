// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { normalizeOcrModels, type OcrModelCatalogEntry } from "@/lib/ocr-models";
import { queryKeys } from "@/lib/query-keys";

/**
 * The OCR catalog: which installed model can perform which mode. It is the
 * only honest source for filtering the default-mode picker — the available
 * models list carries no modes at all.
 */
export function useOcrModels(enabled = true) {
  return useQuery<OcrModelCatalogEntry[], ApiError>({
    queryKey: queryKeys.ocr.catalog,
    queryFn: async () => normalizeOcrModels(await apiGet<unknown>("/ocr/models")),
    enabled,
    staleTime: 60_000,
  });
}
