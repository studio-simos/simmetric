// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { SPEND_DISPLAY_POLICY } from "../constants/spend";

/**
 * Phase 268 (SPEND-VERIFY-03, D-08/D-10/D-19) — the single spend formatter
 * shared by the frontend and the widget.
 *
 * Decision C (owner, 2026-12-13): "2 decimali di default, 4 sotto 1
 * centesimo, N/D per costo nullo, nessuna conversione FX".
 *
 * Display rules:
 * - The digit counts and the sub-cent threshold come from
 *   {@link SPEND_DISPLAY_POLICY}; this module hardcodes none of them.
 * - A non-zero value whose absolute value is below the sub-cent threshold
 *   renders at `subCentFractionDigits`; every other amount renders at
 *   `defaultFractionDigits`.
 * - Zero is an ordinary amount: it renders at `defaultFractionDigits` (e.g.
 *   0,00 €) and is never treated as N/A — zero is data, not absence.
 * - A negative value (refund/correction) follows the same precision rule as
 *   its absolute value and never receives the honesty floor; the formatter
 *   makes no claim about why the amount is negative.
 * - Only a POSITIVE value that is non-zero but rounds to zero at
 *   `subCentFractionDigits` gets the honesty floor: the floor amount
 *   (10 ** -subCentFractionDigits) is formatted and prefixed with `<`, so a
 *   real sub-cent charge never renders as a false zero (D-19).
 * - A null/undefined/NaN amount, or a missing/empty currency, returns `null`.
 *   `packages/shared` is i18n-free, so the caller resolves
 *   `SPEND_DISPLAY_POLICY.notAvailableKey` (D-10).
 * - No FX conversion and no cross-currency arithmetic: the amount is
 *   formatted in its own currency. An unknown currency falls back to the
 *   fixed-decimal number plus the currency code, still preserving the floor.
 *
 * Pure Intl helper — no browser, no i18n import, no dependency.
 */

/** Options accepted by {@link formatSpendAmount}. */
export interface FormatSpendOptions {
  /**
   * Interface language supplied by the caller. Undefined formats with the
   * runtime default, which is the machine's locale; UI callers should pass
   * `i18n.language` so the amount matches the language the user is reading.
   */
  locale?: string;
}

/**
 * Format a spend amount under Decision C (see the module comment).
 *
 * @param value    Amount in its own currency, or null/undefined when absent.
 * @param currency ISO 4217 code; missing or empty means N/A.
 * @param opts     Display options ({@link FormatSpendOptions}).
 * @returns The localized amount, or `null` when the caller must render the
 *          translated not-available label.
 */
export function formatSpendAmount(
  value: number | null | undefined,
  currency: string | null | undefined,
  opts: FormatSpendOptions = {},
): string | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  if (typeof currency !== "string" || currency.trim() === "") return null;

  const { defaultFractionDigits, subCentFractionDigits, subCentThreshold } =
    SPEND_DISPLAY_POLICY;

  const absolute = Math.abs(value);
  const belowSubCent = value !== 0 && absolute < subCentThreshold;

  // Test the rounded scaled integer rather than comparing floats: a positive
  // amount that vanishes at sub-cent precision gets the honesty floor.
  const roundsToZeroAtSubCent =
    value > 0 && belowSubCent && Math.round(absolute * 10 ** subCentFractionDigits) === 0;
  const honestyFloor = roundsToZeroAtSubCent;

  const fractionDigits = belowSubCent ? subCentFractionDigits : defaultFractionDigits;
  const amount = honestyFloor ? 10 ** -subCentFractionDigits : value;
  const prefix = honestyFloor ? "<" : "";

  try {
    const formatted = new Intl.NumberFormat(opts.locale, {
      style: "currency",
      currency,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(amount);
    return `${prefix}${formatted}`;
  } catch {
    // Unknown/invalid currency code: keep the amount readable, no FX.
    return `${prefix}${amount.toFixed(fractionDigits)} ${currency}`;
  }
}
