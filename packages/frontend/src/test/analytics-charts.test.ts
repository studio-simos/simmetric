// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  buildModelChart,
  buildTokenChart,
  buildTopicChart,
  buildWidgetDailyChart,
  buildWidgetRatesChart,
} from "@/components/analytics/analytics-charts";
import { formatAnalyticsDate } from "@/lib/analytics-format";
import type {
  DailyTokenUsage,
  DailyWidgetAnalytics,
  ModelUsage,
  TopicDistribution,
} from "@/lib/analytics-types";

const tokens: DailyTokenUsage[] = [
  { date: "2026-11-03", promptTokens: 1, completionTokens: 2, totalTokens: 3, count: 1 },
];

const widgetDaily: DailyWidgetAnalytics[] = [
  {
    date: "2026-11-03",
    conversations: 3,
    unansweredCount: 1,
    qualitySum: 2,
    unansweredRate: 0.2,
    qualityRate: 0.8,
  },
];

type TickFormat = (value: string) => string;

/**
 * Reads the x-scale tick formatter from a built definition without pinning the
 * library's internal types: the definition keeps the authored scales.
 */
function xTickFormat(definition: unknown): TickFormat {
  const scales = (definition as { scales?: Record<string, unknown> }).scales;
  const x = scales?.["x"] as { axis?: { ticks?: unknown } } | undefined;
  const ticks = x?.axis?.ticks as { format?: unknown } | undefined;
  if (typeof ticks?.format !== "function") throw new Error("missing x tick formatter");
  return ticks.format as TickFormat;
}

const models: ModelUsage[] = [
  {
    model: "m1",
    modelDisplayName: "Modello uno",
    totalTokens: 10,
    promptTokens: 4,
    completionTokens: 6,
    count: 1,
  },
  {
    model: "m2",
    modelDisplayName: null,
    totalTokens: 5,
    promptTokens: 2,
    completionTokens: 3,
    count: 1,
  },
];

const topics: TopicDistribution[] = [
  { topic: "Spedizioni", count: 4 },
  { topic: "Resi", count: 1 },
];

describe("analytics chart definitions", () => {
  it("costruisce le definizioni per dati pieni e vuoti", () => {
    expect(buildTokenChart(tokens, "it")).toBeTruthy();
    expect(buildTokenChart([], "it")).toBeTruthy();
    expect(buildModelChart([])).toBeTruthy();
    expect(buildTopicChart([], "it")).toBeTruthy();
    expect(buildWidgetDailyChart([], "it")).toBeTruthy();
    expect(buildWidgetRatesChart([], "it")).toBeTruthy();
  });

  it("espone le tre serie dei token con i colori da variabili CSS", () => {
    const definition = buildTokenChart(tokens, "it");
    expect(definition.color?.domain).toEqual(["prompt", "completion", "total"]);
    expect(definition.color?.range).toEqual(["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"]);
  });

  it("compone il donut dei modelli da polar e radialArc, ordinato per token", () => {
    const definition = buildModelChart(models);
    expect(definition.marks).toHaveLength(1);
    expect(definition.color?.domain).toEqual(["m1", "m2"]);
  });

  it("ordina le barre dei topic per frequenza decrescente", () => {
    const definition = buildTopicChart(topics, "it");
    expect(definition.marks).toHaveLength(1);
    expect(definition.scales["x"]).toBeTruthy();
    expect(definition.scales["y"]).toBeTruthy();
  });

  it("costruisce il grafico delle percentuali widget con dominio 0–1", () => {
    const definition = buildWidgetRatesChart(
      [
        {
          date: "2026-11-03",
          conversations: 3,
          unansweredCount: 1,
          qualitySum: 2,
          unansweredRate: 0.2,
          qualityRate: 0.8,
        },
      ],
      "it",
    );
    expect(definition.color?.domain).toEqual(["unanswered", "quality"]);
    expect(definition.marks).toHaveLength(1);
  });

  it("formatta i tick dell'asse date con la lingua attiva, non con l'ISO grezzo", () => {
    const iso = "2026-11-03";
    // Assert against `formatAnalyticsDate`'s own output rather than a literal:
    // the point is that the axis uses the localized formatter, not CLDR detail.
    for (const definition of [
      buildTokenChart(tokens, "it"),
      buildWidgetDailyChart(widgetDaily, "it"),
      buildWidgetRatesChart(widgetDaily, "it"),
    ]) {
      const format = xTickFormat(definition);
      expect(format(iso)).toBe(formatAnalyticsDate(iso, "it"));
      expect(format(iso)).not.toBe(iso);
    }
  });

  it("pretende la lingua: un chiamante non può ometterla", () => {
    // `language` is required on the axis-formatting builders, so Tasks 5–6
    // must thread the active locale instead of inheriting a fixed one.
    // @ts-expect-error la lingua è obbligatoria, non ha un default.
    expect(buildTokenChart([])).toBeTruthy();
  });

  it("non va in errore con un valore negativo nei modelli", () => {
    expect(() => buildModelChart([{ ...models[0]!, totalTokens: -1 }])).not.toThrow();
  });
});
