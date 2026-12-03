// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Formatting for the analytics views. The functions are pure and locale-driven:
 * the caller passes the active language, so the same value renders the same way
 * on the server and on the client.
 */

/** A token count (or any plain count) in the active language. */
export function formatTokens(value: number, language: string): string {
  return new Intl.NumberFormat(language).format(value);
}

/**
 * A 0–1 ratio as a percentage with at most one decimal. `Intl` owns the
 * locale-specific separator, so it and en disagree as expected.
 */
export function formatRate(value: number, language: string): string {
  return new Intl.NumberFormat(language, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(value);
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * An API `YYYY-MM-DD` date as a short local day/month label.
 *
 * The date is built from its numeric parts instead of `new Date(iso)`: the
 * latter parses a bare date as UTC midnight and would show the previous day in
 * negative-offset time zones. An unreadable or out-of-range date is returned
 * untouched rather than rendered as an invalid one.
 */
export function formatAnalyticsDate(iso: string, language: string): string {
  const match = ISO_DATE.exec(iso);
  if (!match) return iso;

  const [, yearPart, monthPart, dayPart] = match;
  if (yearPart === undefined || monthPart === undefined || dayPart === undefined) return iso;

  const year = Number(yearPart);
  const month = Number(monthPart);
  const day = Number(dayPart);
  const date = new Date(year, month - 1, day);

  // `new Date` rolls invalid components over (31 February becomes March), so
  // compare the parsed parts back instead of trusting the constructor.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return iso;
  }

  return new Intl.DateTimeFormat(language, { day: "2-digit", month: "short" }).format(date);
}
