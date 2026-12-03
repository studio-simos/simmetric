// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Response shapes of the analytics endpoints. Every field is normalized in
 * `analytics-normalize.ts`: the server payloads are `unknown` at the boundary,
 * so these interfaces describe what the UI can actually render, not what the
 * wire happens to contain.
 */

/** One day of token consumption (`GET /system/analytics/tokens`). */
export interface DailyTokenUsage {
  date: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  count: number;
}

/**
 * Token use per model (`GET /system/analytics/models`). `modelDisplayName` is
 * the human label when the server knows it, `null` when it does not — the UI
 * falls back to the raw `model` id instead of inventing a name.
 */
export interface ModelUsage {
  model: string;
  modelDisplayName: string | null;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  count: number;
}

/** One row of the most active users table (`GET /system/analytics/top-users`). */
export interface TopUser {
  userId: string;
  username: string;
  email: string;
  totalTokens: number;
  promptTokens: number;
  completionTokens: number;
  count: number;
}

/** One day of widget conversations (`GET /widgets/analytics/daily`). */
export interface DailyWidgetAnalytics {
  date: string;
  conversations: number;
  unansweredCount: number;
  qualitySum: number;
  unansweredRate: number;
  qualityRate: number;
}

/** A topic and how often it appeared (`GET /widgets/analytics/topics`). */
export interface TopicDistribution {
  topic: string;
  count: number;
}

/**
 * Period totals for the widget KPI cards (`GET /widgets/analytics/summary`).
 * Unlike the list endpoints there is no "partially readable" form: all three
 * numbers are required, or the payload is unreadable.
 */
export interface WidgetAnalyticsSummary {
  totalConversations: number;
  unansweredRate: number;
  qualityRate: number;
}

/** The slice of a widget row the analytics selector needs. */
export interface AnalyticsWidget {
  id: string;
  name: string;
}
