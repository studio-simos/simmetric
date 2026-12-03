// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { ApiError, apiPost } from "@/lib/api";
import {
  normalizeMaintenanceResult,
  type MaintenanceEndpoint,
  type MaintenanceResult,
} from "@/lib/maintenance-result";
import { useMutation } from "@tanstack/react-query";

const PATHS: Record<MaintenanceEndpoint, string> = {
  reindex: "/system/reindex-documents",
  reembed: "/system/reembed-documents",
};

/**
 * The two long-running document passes. Nothing is invalidated: they rewrite
 * server-side indexes, not settings, and the answer carries the only result
 * the UI can truthfully show.
 *
 * An `ApiError` is the server saying the operation failed. Any other failure —
 * a dropped connection, a 2xx whose body is not JSON — leaves the outcome
 * unknown: the work may well have finished, so it is reported as unreadable,
 * never as a failure that invites a second run.
 */
export function useRunMaintenance() {
  return useMutation<MaintenanceResult, ApiError | Error, MaintenanceEndpoint>({
    mutationFn: async (endpoint) => {
      let raw: unknown;
      try {
        raw = await apiPost<unknown>(PATHS[endpoint], {});
      } catch (error) {
        // A non-2xx is the server saying the pass failed. Anything else — a
        // dropped connection, a 2xx body that is not JSON — leaves the outcome
        // unknown: the work may have finished, so it must not read as failure.
        if (error instanceof ApiError) throw error;
        throw new Error("maintenance_unreadable", { cause: error });
      }
      const result = normalizeMaintenanceResult(raw);
      if (!result) throw new Error("maintenance_unreadable");
      return result;
    },
  });
}
