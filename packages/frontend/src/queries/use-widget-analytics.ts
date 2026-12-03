// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import {
  AnalyticsResponseError,
  normalizeAnalyticsWidgets,
  normalizeTopics,
  normalizeWidgetAnalytics,
  normalizeWidgetSummary,
  requireRows,
} from "@/lib/analytics-normalize";
import type {
  AnalyticsWidget,
  DailyWidgetAnalytics,
  TopicDistribution,
  WidgetAnalyticsSummary,
} from "@/lib/analytics-types";
import { apiGet, type ApiError } from "@/lib/api";
import { hasToken } from "@/lib/auth-token";
import { queryKeys } from "@/lib/query-keys";
import type { PeriodDays } from "@/queries/use-analytics";

/**
 * `?days=` plus `widgetId` only when one is selected: `undefined` means every
 * widget, and the server then scopes the read itself.
 */
function analyticsSearch(days: PeriodDays, widgetId?: string): string {
  const search = new URLSearchParams({ days: String(days) });
  if (widgetId !== undefined) search.set("widgetId", widgetId);
  return `?${search.toString()}`;
}

/** `GET /widgets/analytics/widgets` — the picker's `{ id, name }` rows. */
export function useAnalyticsWidgets() {
  return useQuery<AnalyticsWidget[], ApiError>({
    queryKey: queryKeys.widgets.analyticsWidgets,
    queryFn: async () =>
      requireRows(normalizeAnalyticsWidgets(await apiGet<unknown>("/widgets/analytics/widgets"))),
    enabled: hasToken(),
    staleTime: 30_000,
  });
}

/** `GET /widgets/analytics/daily?days=&widgetId=` — the conversation series. */
export function useWidgetAnalyticsDaily(days: PeriodDays, widgetId?: string) {
  return useQuery<DailyWidgetAnalytics[], ApiError>({
    queryKey: [...queryKeys.widgets.analytics(widgetId), "daily", days],
    queryFn: async () =>
      requireRows(
        normalizeWidgetAnalytics(
          await apiGet<unknown>(`/widgets/analytics/daily${analyticsSearch(days, widgetId)}`),
        ),
      ),
    enabled: hasToken(),
    staleTime: 30_000,
  });
}

/** `GET /widgets/analytics/topics?days=&widgetId=` — the topic distribution. */
export function useWidgetAnalyticsTopics(days: PeriodDays, widgetId?: string) {
  return useQuery<TopicDistribution[], ApiError>({
    queryKey: [...queryKeys.widgets.analytics(widgetId), "topics", days],
    queryFn: async () =>
      requireRows(
        normalizeTopics(
          await apiGet<unknown>(`/widgets/analytics/topics${analyticsSearch(days, widgetId)}`),
        ),
      ),
    enabled: hasToken(),
    staleTime: 30_000,
  });
}

/**
 * `GET /widgets/analytics/summary?days=&widgetId=` — the KPI totals. There is
 * no partial form: a body missing one of the three numbers is an error, not a
 * zero card the server never sent.
 */
export function useWidgetAnalyticsSummary(days: PeriodDays, widgetId?: string) {
  return useQuery<WidgetAnalyticsSummary, ApiError>({
    queryKey: [...queryKeys.widgets.analytics(widgetId), "summary", days],
    queryFn: async () => {
      const summary = normalizeWidgetSummary(
        await apiGet<unknown>(`/widgets/analytics/summary${analyticsSearch(days, widgetId)}`),
      );
      if (summary === null) throw new AnalyticsResponseError();
      return summary;
    },
    enabled: hasToken(),
    staleTime: 30_000,
  });
}
