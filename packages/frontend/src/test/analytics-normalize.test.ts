// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { describe, expect, it } from "vitest";

import {
  AnalyticsResponseError,
  normalizeDailyTokenUsage,
  normalizeModelUsage,
  normalizeTopics,
  normalizeTopUsers,
  normalizeWidgetAnalytics,
  normalizeWidgetSummary,
  requireRows,
} from "@/lib/analytics-normalize";

describe("normalizzatori analytics", () => {
  it("normalizza i token giornalieri", () => {
    expect(
      normalizeDailyTokenUsage([
        { date: "2026-11-03", promptTokens: 10, completionTokens: 5, totalTokens: 15, count: 2 },
      ]),
    ).toEqual([
      { date: "2026-11-03", promptTokens: 10, completionTokens: 5, totalTokens: 15, count: 2 },
    ]);
  });

  it("distingue illeggibile da vuoto", () => {
    expect(normalizeDailyTokenUsage({ nope: true })).toBeNull();
    expect(normalizeDailyTokenUsage([])).toEqual([]);
  });

  it("tiene il nome visualizzato del modello, o null", () => {
    expect(
      normalizeModelUsage([
        {
          model: "gpt-x",
          modelDisplayName: "GPT X",
          totalTokens: 10,
          promptTokens: 6,
          completionTokens: 4,
          count: 1,
        },
        { model: "local", totalTokens: 2, promptTokens: 2, completionTokens: 0, count: 1 },
      ])?.[1]?.modelDisplayName,
    ).toBeNull();
  });

  it("normalizza top users, widget daily, topic e summary", () => {
    expect(
      normalizeTopUsers([
        {
          userId: "u1",
          username: "anna",
          email: "a@b.it",
          totalTokens: 9,
          promptTokens: 9,
          completionTokens: 0,
          count: 1,
        },
      ])?.[0]?.username,
    ).toBe("anna");
    expect(
      normalizeWidgetAnalytics([
        {
          date: "2026-11-03",
          conversations: 3,
          unansweredCount: 1,
          qualitySum: 2,
          unansweredRate: 0.33,
          qualityRate: 0.67,
        },
      ])?.[0]?.conversations,
    ).toBe(3);
    expect(normalizeTopics([{ topic: "supporto", count: 4 }])).toEqual([
      { topic: "supporto", count: 4 },
    ]);
    expect(
      normalizeWidgetSummary({ totalConversations: 3, unansweredRate: 0.2, qualityRate: 0.8 }),
    ).toEqual({ totalConversations: 3, unansweredRate: 0.2, qualityRate: 0.8 });
    expect(normalizeWidgetSummary({ totalConversations: "x" })).toBeNull();
  });

  it("requireRows trasforma il null in errore esplicito", () => {
    expect(() => requireRows(null)).toThrow(AnalyticsResponseError);
    expect(requireRows([])).toEqual([]);
  });
});

describe("robustezza dei normalizzatori", () => {
  it("scarta le righe senza campo identità", () => {
    expect(normalizeTopics([{ topic: "  " }, { topic: "x", count: 2 }, null])).toEqual([
      { topic: "x", count: 2 },
    ]);
  });

  it("azzera i canali numerici non finiti invece di inventarli", () => {
    expect(
      normalizeDailyTokenUsage([
        { date: "2026-11-03", promptTokens: "10", totalTokens: Number.NaN },
      ]),
    ).toEqual([
      { date: "2026-11-03", promptTokens: 0, completionTokens: 0, totalTokens: 0, count: 0 },
    ]);
  });

  it("un payload non-array è illeggibile per ogni lista", () => {
    expect(normalizeModelUsage(null)).toBeNull();
    expect(normalizeTopUsers("x")).toBeNull();
    expect(normalizeWidgetAnalytics({ nope: true })).toBeNull();
    expect(normalizeTopics(undefined)).toBeNull();
  });

  it("lo summary vuole tutti e tre i numeri finiti", () => {
    expect(normalizeWidgetSummary(null)).toBeNull();
    expect(normalizeWidgetSummary({ totalConversations: 3, unansweredRate: 0.2 })).toBeNull();
  });
});
