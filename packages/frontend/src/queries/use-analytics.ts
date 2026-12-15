// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import {
  AnalyticsResponseError,
  normalizeDailyTokenUsage,
  normalizeModelUsage,
  normalizeSpendResponse,
  normalizeTopUsers,
  requireRows,
} from "@/lib/analytics-normalize";
import type {
  DailyTokenUsage,
  ModelUsage,
  SpendReport,
  TopUser,
} from "@/lib/analytics-types";
import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";

/** The periods the analytics tabs offer, shared with the widget hooks. */
export type PeriodDays = 7 | 30 | 90;

/**
 * `GET /system/analytics/tokens?days=` — the daily token series. The
 * normalizer keeps "unreadable" (`null`) apart from "no rows" (`[]`), and
 * `requireRows` turns the former into an error the tab can retry.
 */
export function useAnalyticsTokens(days: PeriodDays = 30) {
  return useQuery<DailyTokenUsage[], ApiError>({
    queryKey: queryKeys.analytics.tokens(days),
    queryFn: async () => {
      const search = new URLSearchParams({ days: String(days) });
      return requireRows(
        normalizeDailyTokenUsage(await apiGet<unknown>(`/system/analytics/tokens?${search}`)),
      );
    },
    enabled: hasToken(),
    staleTime: 30_000,
  });
}

/** `GET /system/analytics/models?days=` — token use per model. */
export function useAnalyticsModels(days: PeriodDays = 30) {
  return useQuery<ModelUsage[], ApiError>({
    queryKey: queryKeys.analytics.models(days),
    queryFn: async () => {
      const search = new URLSearchParams({ days: String(days) });
      return requireRows(
        normalizeModelUsage(await apiGet<unknown>(`/system/analytics/models?${search}`)),
      );
    },
    enabled: hasToken(),
    staleTime: 30_000,
  });
}

/** `GET /system/analytics/top-users?days=&limit=` — the busiest users. */
export function useAnalyticsTopUsers(days: PeriodDays = 30, limit = 10) {
  return useQuery<TopUser[], ApiError>({
    queryKey: queryKeys.analytics.topUsers(days, limit),
    queryFn: async () => {
      const search = new URLSearchParams({ days: String(days), limit: String(limit) });
      return requireRows(
        normalizeTopUsers(await apiGet<unknown>(`/system/analytics/top-users?${search}`)),
      );
    },
    enabled: hasToken(),
    staleTime: 30_000,
  });
}

/**
 * `GET /system/analytics/spend?days=` — unified per-currency spend report.
 * An unreadable 200 payload throws `AnalyticsResponseError` so the tab can
 * distinguish it from an HTTP failure; an empty period is a valid report.
 */
export function useAnalyticsSpend(days: PeriodDays = 30) {
  return useQuery<SpendReport, ApiError>({
    queryKey: queryKeys.analytics.spend(days),
    queryFn: async () => {
      const search = new URLSearchParams({ days: String(days) });
      const parsed = normalizeSpendResponse(
        await apiGet<unknown>(`/system/analytics/spend?${search}`),
      );
      if (parsed === null) throw new AnalyticsResponseError();
      return parsed;
    },
    enabled: hasToken(),
    staleTime: 30_000,
  });
}
