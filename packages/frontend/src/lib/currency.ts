// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Per-message amounts are routinely sub-cent, so the precision mirrors the
 * server's ledger columns: two to six decimals, never a client-side
 * recalculation. Unknown currency codes fall back to a plain number.
 *
 * `locale` is the interface language supplied by the caller. Leaving it
 * undefined formats with the runtime default, which is the machine's locale:
 * a runner in en-US would render an Italian UI as "€12.50" instead of
 * "12,50 €". UI callers pass `i18n.language` so the amount always matches
 * the language the user is reading.
 */
export function formatCurrencyAmount(value: number, currency: string, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    }).format(value);
  } catch {
    return `${value.toFixed(6)} ${currency}`;
  }
}
