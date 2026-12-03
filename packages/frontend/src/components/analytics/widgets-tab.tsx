// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState, type ReactNode } from "react";
import { Chart } from "@tanstack/charts/react";
import { useTranslation } from "react-i18next";

import {
  buildTopicChart,
  buildWidgetDailyChart,
  buildWidgetRatesChart,
} from "@/components/analytics/analytics-charts";
import { ChartCard, type ChartCardState } from "@/components/analytics/chart-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { formatRate, formatTokens } from "@/lib/analytics-format";
import { AnalyticsResponseError } from "@/lib/analytics-normalize";
import type { PeriodDays } from "@/queries/use-analytics";
import {
  useAnalyticsWidgets,
  useWidgetAnalyticsDaily,
  useWidgetAnalyticsSummary,
  useWidgetAnalyticsTopics,
} from "@/queries/use-widget-analytics";

const CHART_HEIGHT = 260;

/**
 * Radix Select refuses an empty item value, so "every widget" needs a reserved
 * sentinel; the state itself stays `undefined`, which the hooks omit from the
 * query string.
 */
const ALL_WIDGETS = "__all_widgets__";

/** The rates chart uses the same colours as its definition. */
const RATE_COLORS = ["var(--chart-2)", "var(--chart-3)"] as const;

/** The subset of a rows query this tab branches on. */
interface RowsQuery<T> {
  isError: boolean;
  isLoading: boolean;
  error: unknown;
  data: T[] | undefined;
}

type CardDescriptor =
  { state: Exclude<ChartCardState, "error"> } | { state: "error"; errorMessage: string };

interface CardMessages {
  unreadable: string;
  loadError: string;
}

/**
 * A `null` body normalizer throws `AnalyticsResponseError`; every other failure
 * is an HTTP one. An unreadable 200 must never read as "no data".
 */
function describeError(error: unknown, messages: CardMessages): string {
  return error instanceof AnalyticsResponseError ? messages.unreadable : messages.loadError;
}

function describeRows<T>(query: RowsQuery<T>, messages: CardMessages): CardDescriptor {
  if (query.isError) {
    return { state: "error", errorMessage: describeError(query.error, messages) };
  }
  if (query.isLoading) return { state: "loading" };
  if (!query.data || query.data.length === 0) return { state: "empty" };
  return { state: "ready" };
}

function toPeriodDays(value: string): PeriodDays {
  if (value === "30") return 30;
  if (value === "90") return 90;
  return 7;
}

/**
 * `ChartCard` is a discriminated union, so the error variant (which requires
 * `errorMessage`) is built here rather than spread into a single call site.
 */
function AnalyticsCard({
  title,
  descriptor,
  onRetry,
  children,
}: {
  title: string;
  descriptor: CardDescriptor;
  onRetry: () => void;
  children?: ReactNode;
}) {
  if (descriptor.state === "error") {
    return (
      <ChartCard
        title={title}
        state="error"
        errorMessage={descriptor.errorMessage}
        onRetry={onRetry}
      />
    );
  }

  return (
    <ChartCard title={title} state={descriptor.state} onRetry={onRetry}>
      {children}
    </ChartCard>
  );
}

/** TanStack leaves series identity to the consumer, so the card owns a legend. */
function SeriesLegend({ items }: { items: readonly { label: string; color: string }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((item, index) => (
        <li key={`${item.label}:${index}`} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-2 rounded-full"
            style={{ backgroundColor: item.color }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

function KpiCard({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="space-y-1 p-4">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold tabular-nums">{value}</p>
      </CardContent>
    </Card>
  );
}

function KpiSkeletons() {
  return (
    <div className="grid gap-3 sm:grid-cols-3" aria-busy="true">
      {[0, 1, 2].map((key) => (
        <Card key={key}>
          <CardContent className="space-y-2 p-4">
            <Skeleton className="h-3 w-24" aria-hidden="true" />
            <Skeleton className="h-7 w-16" aria-hidden="true" />
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/** All three KPI values come from one all-or-nothing summary response. */
function SummaryError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation();

  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
        <p role="alert" className="text-sm text-muted-foreground">
          {message}
        </p>
        <Button type="button" onClick={onRetry}>
          {t("common.retry")}
        </Button>
      </CardContent>
    </Card>
  );
}

/**
 * The conversation tab: a widget picker, a 7/30/90 period and the KPI/charts
 * that share those two inputs. The query key (period + widget) is the source of
 * truth: when either changes the new key has no data, so the previous period's
 * numbers are replaced by skeletons rather than shown as current.
 */
export function WidgetsTab() {
  const { t, i18n } = useTranslation();
  // `resolvedLanguage` is the post-fallback locale; keying the definitions on it
  // rebuilds the formatted axes when the language changes.
  const language = i18n.resolvedLanguage ?? i18n.language;

  const [days, setDays] = useState<PeriodDays>(7);
  const [widgetId, setWidgetId] = useState<string | undefined>(undefined);

  const widgetsQuery = useAnalyticsWidgets();
  const summaryQuery = useWidgetAnalyticsSummary(days, widgetId);
  const dailyQuery = useWidgetAnalyticsDaily(days, widgetId);
  const topicsQuery = useWidgetAnalyticsTopics(days, widgetId);

  const summary = summaryQuery.data;
  const daily = dailyQuery.data;
  const topics = topicsQuery.data;

  // Definitions are pure: no `window`, no measurement, so SSR and hydration
  // build the same chart from the same rows and language.
  const dailyDefinition = useMemo(
    () => (daily && daily.length > 0 ? buildWidgetDailyChart(daily, language) : null),
    [daily, language],
  );
  const topicDefinition = useMemo(
    () => (topics && topics.length > 0 ? buildTopicChart(topics, language) : null),
    [topics, language],
  );
  const ratesDefinition = useMemo(
    () => (daily && daily.length > 0 ? buildWidgetRatesChart(daily, language) : null),
    [daily, language],
  );

  const messages: CardMessages = {
    unreadable: t("analytics.unreadable"),
    loadError: t("analytics.loadError"),
  };
  const ratesTitle = `${t("analytics.widgets.unansweredRate")} · ${t("analytics.widgets.qualityRate")}`;

  const isLoading = summaryQuery.isLoading || dailyQuery.isLoading || topicsQuery.isLoading;
  const hasErrors = summaryQuery.isError || dailyQuery.isError || topicsQuery.isError;
  // A widget outside the caller's visibility answers with empty payloads: three
  // successful but empty answers are one "no data" fact, never an error.
  const allEmpty =
    !hasErrors &&
    !isLoading &&
    (daily?.length ?? 0) === 0 &&
    (topics?.length ?? 0) === 0 &&
    (summary?.totalConversations ?? 0) === 0;

  const widgets = widgetsQuery.data ?? [];
  const selectedWidget = widgets.find((widget) => widget.id === widgetId);
  // A failed picker read must not pass for "there are no widgets": report it
  // beside the select while the dashboard keeps using the selected scope.
  const widgetsError = widgetsQuery.isError
    ? describeError(widgetsQuery.error, messages)
    : undefined;

  const controls = (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="w-full space-y-1 sm:max-w-xs">
        <Label htmlFor="analytics-widget-select">{t("analytics.tabs.widgets")}</Label>
        <Select
          value={widgetId ?? ALL_WIDGETS}
          onValueChange={(value) => setWidgetId(value === ALL_WIDGETS ? undefined : value)}
        >
          <SelectTrigger id="analytics-widget-select">
            <SelectValue>
              {widgetId === undefined
                ? t("analytics.widgets.allWidgets")
                : (selectedWidget?.name ?? widgetId)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_WIDGETS}>{t("analytics.widgets.allWidgets")}</SelectItem>
            {widgets.map((widget) => (
              <SelectItem key={widget.id} value={widget.id}>
                {widget.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {widgetsError ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <p role="alert">{widgetsError}</p>
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={() => void widgetsQuery.refetch()}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : null}
      </div>

      {/*
        The period is a filter, not a tab set: a single-select ToggleGroup
        exposes a radiogroup with checked radio items and needs no tabpanels.
        Its name is "Period", distinct from the widget select's "Widget".
      */}
      <ToggleGroup
        type="single"
        variant="outline"
        value={String(days)}
        aria-label={t("analytics.widgets.period")}
        onValueChange={(value) => {
          // Clicking the active item emits "": keep the current period.
          if (value) setDays(toPeriodDays(value));
        }}
      >
        <ToggleGroupItem value="7">{t("analytics.widgets.last7Days")}</ToggleGroupItem>
        <ToggleGroupItem value="30">{t("analytics.widgets.last30Days")}</ToggleGroupItem>
        <ToggleGroupItem value="90">{t("analytics.widgets.last90Days")}</ToggleGroupItem>
      </ToggleGroup>
    </div>
  );

  // While any of the three reads is pending the tab shows skeletons only: the
  // previous period/widget numbers must not survive a key change as "current".
  if (isLoading) {
    return (
      <div className="space-y-3">
        {controls}
        <KpiSkeletons />
        <div className="grid gap-3 lg:grid-cols-2">
          <ChartCard title={t("analytics.widgets.conversations")} state="loading" />
          <ChartCard title={t("analytics.widgets.topicDistribution")} state="loading" />
        </div>
        <ChartCard title={ratesTitle} state="loading" />
      </div>
    );
  }

  if (allEmpty) {
    return (
      <div className="space-y-3">
        {controls}
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
          {t("analytics.empty")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {controls}

      {summaryQuery.isError ? (
        <SummaryError
          message={describeError(summaryQuery.error, messages)}
          onRetry={() => void summaryQuery.refetch()}
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-3">
          <KpiCard
            label={t("analytics.widgets.conversations")}
            value={formatTokens(summary?.totalConversations ?? 0, language)}
          />
          <KpiCard
            label={t("analytics.widgets.unansweredRate")}
            value={formatRate(summary?.unansweredRate ?? 0, language)}
          />
          <KpiCard
            label={t("analytics.widgets.qualityRate")}
            value={formatRate(summary?.qualityRate ?? 0, language)}
          />
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-2">
        <AnalyticsCard
          title={t("analytics.widgets.conversations")}
          descriptor={describeRows(dailyQuery, messages)}
          onRetry={() => void dailyQuery.refetch()}
        >
          {dailyDefinition ? (
            <Chart
              definition={dailyDefinition}
              height={CHART_HEIGHT}
              ariaLabel={t("analytics.widgets.conversations")}
            />
          ) : null}
        </AnalyticsCard>

        <AnalyticsCard
          title={t("analytics.widgets.topicDistribution")}
          descriptor={describeRows(topicsQuery, messages)}
          onRetry={() => void topicsQuery.refetch()}
        >
          {topicDefinition ? (
            <Chart
              definition={topicDefinition}
              height={CHART_HEIGHT}
              ariaLabel={t("analytics.widgets.topicDistribution")}
            />
          ) : null}
        </AnalyticsCard>
      </div>

      <AnalyticsCard
        title={ratesTitle}
        descriptor={describeRows(dailyQuery, messages)}
        onRetry={() => void dailyQuery.refetch()}
      >
        {ratesDefinition ? (
          <div className="space-y-3">
            <Chart definition={ratesDefinition} height={CHART_HEIGHT} ariaLabel={ratesTitle} />
            <SeriesLegend
              items={[
                { label: t("analytics.widgets.unansweredRate"), color: RATE_COLORS[0] },
                { label: t("analytics.widgets.qualityRate"), color: RATE_COLORS[1] },
              ]}
            />
          </div>
        ) : null}
      </AnalyticsCard>
    </div>
  );
}
