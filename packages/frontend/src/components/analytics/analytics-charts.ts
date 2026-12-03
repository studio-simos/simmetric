// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { barY, defineChart, lineY } from "@tanstack/charts";
import { pie, polar, radialArc } from "@tanstack/charts/polar";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";

import { formatAnalyticsDate, formatRate, formatTokens } from "@/lib/analytics-format";
import type {
  DailyTokenUsage,
  DailyWidgetAnalytics,
  ModelUsage,
  TopicDistribution,
} from "@/lib/analytics-types";

/**
 * Chart-building functions for the analytics tabs. They only transform data and
 * build definitions: no `window`, no container measurement, no translation
 * lookup, so the same definition renders during SSR and on hydration.
 *
 * Colours are design tokens (`var(--chart-*)`), never literals, so the chart
 * follows the light and dark palettes.
 *
 * Series keys are semantic (`prompt`, `unanswered`, …) rather than translated
 * labels: the consuming card owns the localized legend. `language` feeds the
 * axis tick formatters and is required, so a caller cannot silently fall back
 * to a fixed locale.
 */

const SERIES_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"] as const;
const CATEGORY_COLORS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
] as const;

/** Rows arrive in server order; charts that read time need them chronological. */
function sortedByDate<T extends { date: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) => left.date.localeCompare(right.date));
}

type TokenSeries = "prompt" | "completion" | "total";

interface TokenSeriesRow {
  date: string;
  series: TokenSeries;
  tokens: number;
}

/** Daily token consumption as three lines: prompt, completion and total. */
export function buildTokenChart(rows: readonly DailyTokenUsage[], language: string) {
  const folded: TokenSeriesRow[] = sortedByDate(rows).flatMap((row) => [
    { date: row.date, series: "prompt" as const, tokens: row.promptTokens },
    { date: row.date, series: "completion" as const, tokens: row.completionTokens },
    { date: row.date, series: "total" as const, tokens: row.totalTokens },
  ]);

  return defineChart({
    marks: [
      lineY(folded, {
        x: "date",
        y: "tokens",
        z: "series",
        color: "series",
        key: (row) => `${row.date}:${row.series}`,
      }),
    ],
    scales: {
      // Bands are keyed by ISO date; the tick shows a localized day/month.
      x: {
        scale: scaleBand,
        axis: { ticks: { format: (value: string) => formatAnalyticsDate(value, language) } },
      },
      y: {
        scale: scaleLinear,
        nice: true,
        grid: true,
        axis: { ticks: { format: (value: number) => formatTokens(value, language) } },
      },
    },
    color: { domain: ["prompt", "completion", "total"], range: [...SERIES_COLORS] },
  });
}

/**
 * Model share as a donut. `pie` allocates the angular intervals and `radialArc`
 * paints them; the inner radius turns the pie into a donut.
 *
 * Non-positive totals are dropped before `pie`: a negative value makes the
 * transform throw, and a zero slice carries no information anyway.
 *
 * The donut has no formatted axis, so it takes no language: there is no
 * locale-sensitive text to fall back from.
 */
export function buildModelChart(rows: readonly ModelUsage[]) {
  const measured = rows
    .filter((row) => row.totalTokens > 0)
    .sort((left, right) => right.totalTokens - left.totalTokens);

  const slices = pie(measured, {
    value: "totalTokens",
    orderBy: "totalTokens",
    order: "descending",
    gapAngle: 0.015,
  });

  return defineChart({
    marks: [
      polar({
        inset: 8,
        radiusRatio: 0.86,
        marks: [
          radialArc(slices, {
            innerRadius: ({ radius }) => radius * 0.58,
            cornerRadius: 3,
            color: "model",
            key: "model",
          }),
        ],
        scales: { angle: null, radius: null },
      }),
    ],
    scales: { x: null, y: null },
    color: {
      domain: measured.map((row) => row.model),
      range: [...CATEGORY_COLORS],
    },
  });
}

/** Topic frequency as vertical bars, most frequent first. */
export function buildTopicChart(rows: readonly TopicDistribution[], language: string) {
  const sorted = [...rows].sort((left, right) => right.count - left.count);

  return defineChart({
    marks: [
      barY(sorted, {
        x: "topic",
        y: "count",
        key: "topic",
        fill: "var(--chart-1)",
        radius: 4,
      }),
    ],
    scales: {
      x: { scale: () => scaleBand<string>().padding(0.25) },
      y: {
        scale: scaleLinear,
        nice: true,
        grid: true,
        axis: { ticks: { format: (value: number) => formatTokens(value, language) } },
      },
    },
  });
}

/** Widget conversations per day. */
export function buildWidgetDailyChart(rows: readonly DailyWidgetAnalytics[], language: string) {
  return defineChart({
    marks: [
      lineY(sortedByDate(rows), {
        x: "date",
        y: "conversations",
        key: "date",
        stroke: "var(--chart-1)",
      }),
    ],
    scales: {
      // Bands are keyed by ISO date; the tick shows a localized day/month.
      x: {
        scale: scaleBand,
        axis: { ticks: { format: (value: string) => formatAnalyticsDate(value, language) } },
      },
      y: {
        scale: scaleLinear,
        nice: true,
        grid: true,
        axis: { ticks: { format: (value: number) => formatTokens(value, language) } },
      },
    },
  });
}

type RateSeries = "unanswered" | "quality";

interface RateSeriesRow {
  date: string;
  series: RateSeries;
  rate: number;
}

/** Unanswered and quality rates over the same days, as two percentage lines. */
export function buildWidgetRatesChart(rows: readonly DailyWidgetAnalytics[], language: string) {
  const folded: RateSeriesRow[] = sortedByDate(rows).flatMap((row) => [
    { date: row.date, series: "unanswered" as const, rate: row.unansweredRate },
    { date: row.date, series: "quality" as const, rate: row.qualityRate },
  ]);

  return defineChart({
    marks: [
      lineY(folded, {
        x: "date",
        y: "rate",
        z: "series",
        color: "series",
        key: (row) => `${row.date}:${row.series}`,
      }),
    ],
    scales: {
      // Bands are keyed by ISO date; the tick shows a localized day/month.
      x: {
        scale: scaleBand,
        axis: { ticks: { format: (value: string) => formatAnalyticsDate(value, language) } },
      },
      y: {
        scale: scaleLinear().domain([0, 1]),
        grid: true,
        axis: { ticks: { format: (value: number) => formatRate(value, language) } },
      },
    },
    color: { domain: ["unanswered", "quality"], range: ["var(--chart-2)", "var(--chart-3)"] },
  });
}
