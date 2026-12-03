// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, type ReactNode } from "react";
import { Chart } from "@tanstack/charts/react";
import { useTranslation } from "react-i18next";

import { buildModelChart, buildTokenChart } from "@/components/analytics/analytics-charts";
import { ChartCard, type ChartCardState } from "@/components/analytics/chart-card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatTokens } from "@/lib/analytics-format";
import { AnalyticsResponseError } from "@/lib/analytics-normalize";
import type { TopUser } from "@/lib/analytics-types";
import {
  useAnalyticsModels,
  useAnalyticsTokens,
  useAnalyticsTopUsers,
} from "@/queries/use-analytics";

/** The System tab reads a fixed 30-day window, like the legacy page. */
const DAYS = 30;
const CHART_HEIGHT = 260;

const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"] as const;
const MODEL_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;

/** The subset of a query result this tab branches on. */
interface QuerySnapshot<T> {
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
 * is an HTTP one. The two are different facts and get different wording — an
 * unreadable 200 must never read as "no data".
 */
function describeQuery<T>(query: QuerySnapshot<T>, messages: CardMessages): CardDescriptor {
  if (query.isError) {
    return {
      state: "error",
      errorMessage:
        query.error instanceof AnalyticsResponseError ? messages.unreadable : messages.loadError,
    };
  }
  if (query.isLoading) return { state: "loading" };
  if (!query.data || query.data.length === 0) return { state: "empty" };
  return { state: "ready" };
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

/** The card's own legend: TanStack leaves series identity to the consumer. */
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

/** The busiest users, as a table: the identity pair, tokens and requests. */
function TopUsersTable({ rows, language }: { rows: readonly TopUser[]; language: string }) {
  const { t } = useTranslation();

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("analytics.system.user")}</TableHead>
          <TableHead className="text-right">{t("analytics.system.tokens")}</TableHead>
          <TableHead className="text-right">{t("analytics.system.requests")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.userId}>
            <TableCell>
              <div className="font-medium">{row.username}</div>
              {row.email ? <div className="text-xs text-muted-foreground">{row.email}</div> : null}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatTokens(row.totalTokens, language)}
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {formatTokens(row.count, language)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function SystemTab() {
  const { t, i18n } = useTranslation();
  // `resolvedLanguage` is the post-fallback locale; keying the definitions on it
  // rebuilds the formatted axes when the language changes.
  const language = i18n.resolvedLanguage ?? i18n.language;

  const tokensQuery = useAnalyticsTokens(DAYS);
  const modelsQuery = useAnalyticsModels(DAYS);
  const topUsersQuery = useAnalyticsTopUsers(DAYS);

  const tokens = tokensQuery.data;
  const models = modelsQuery.data;
  const topUsers = topUsersQuery.data;

  const tokenDefinition = useMemo(
    () => (tokens && tokens.length > 0 ? buildTokenChart(tokens, language) : null),
    [tokens, language],
  );

  // The donut drops non-positive slices; mirror that filter so the legend and
  // the card's ready/empty state describe the same rows the chart draws.
  const measuredModels = useMemo(
    () =>
      (models ?? [])
        .filter((row) => row.totalTokens > 0)
        .sort((left, right) => right.totalTokens - left.totalTokens),
    [models],
  );
  const modelDefinition = useMemo(
    () => (measuredModels.length > 0 ? buildModelChart(measuredModels) : null),
    [measuredModels],
  );

  const messages: CardMessages = {
    unreadable: t("analytics.unreadable"),
    loadError: t("analytics.loadError"),
  };

  if (tokensQuery.isLoading || modelsQuery.isLoading || topUsersQuery.isLoading) {
    return (
      <div className="space-y-3" aria-busy="true">
        <ChartCard title={t("analytics.system.dailyTokens")} state="loading" />
        <ChartCard title={t("analytics.system.modelBreakdown")} state="loading" />
        <ChartCard title={t("analytics.system.topUsers")} state="loading" />
      </div>
    );
  }

  const noErrors = !tokensQuery.isError && !modelsQuery.isError && !topUsersQuery.isError;
  const allEmpty =
    (tokens?.length ?? 0) === 0 && (models?.length ?? 0) === 0 && (topUsers?.length ?? 0) === 0;

  // Three successful, empty answers are one "no data" fact, not three cards.
  if (noErrors && allEmpty) {
    return (
      <p className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">
        {t("analytics.empty")}
      </p>
    );
  }

  const modelDescriptor = describeQuery(modelsQuery, messages);
  const modelsReadyButUnmeasured = modelDescriptor.state === "ready" && measuredModels.length === 0;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        <AnalyticsCard
          title={t("analytics.system.dailyTokens")}
          descriptor={describeQuery(tokensQuery, messages)}
          onRetry={() => void tokensQuery.refetch()}
        >
          {tokenDefinition ? (
            <div className="space-y-3">
              <Chart
                definition={tokenDefinition}
                height={CHART_HEIGHT}
                ariaLabel={t("analytics.system.dailyTokens")}
              />
              <SeriesLegend
                items={[
                  { label: t("analytics.series.prompt"), color: SERIES_COLORS[0] },
                  { label: t("analytics.series.completion"), color: SERIES_COLORS[1] },
                  { label: t("analytics.series.total"), color: SERIES_COLORS[2] },
                ]}
              />
            </div>
          ) : null}
        </AnalyticsCard>

        <AnalyticsCard
          title={t("analytics.system.modelBreakdown")}
          descriptor={modelsReadyButUnmeasured ? { state: "empty" } : modelDescriptor}
          onRetry={() => void modelsQuery.refetch()}
        >
          {modelDefinition ? (
            <div className="space-y-3">
              <Chart
                definition={modelDefinition}
                height={CHART_HEIGHT}
                ariaLabel={t("analytics.system.modelBreakdown")}
              />
              <SeriesLegend
                items={measuredModels.map((row, index) => ({
                  label: `${row.modelDisplayName ?? row.model} · ${formatTokens(row.totalTokens, language)}`,
                  color: MODEL_COLORS[index % MODEL_COLORS.length] ?? MODEL_COLORS[0],
                }))}
              />
            </div>
          ) : null}
        </AnalyticsCard>
      </div>

      <AnalyticsCard
        title={t("analytics.system.topUsers")}
        descriptor={describeQuery(topUsersQuery, messages)}
        onRetry={() => void topUsersQuery.refetch()}
      >
        {topUsers && topUsers.length > 0 ? (
          <TopUsersTable rows={topUsers} language={language} />
        ) : null}
      </AnalyticsCard>
    </div>
  );
}
