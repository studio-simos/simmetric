// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 268 (SPEND-VERIFY-01/04, D-01/D-03/D-18) — the PURE five-source spend
 * comparator behind `scripts/diag-cost-sources.cjs`.
 *
 * The diagnostic gathers seven per-currency maps (ledger/chip/panel/rollup on
 * the conversation-linked population, ledger/panel/rollup on every priced row)
 * plus the widget/connector subset. This module owns only the comparison, so a
 * fixture can falsify the gate without a database:
 *
 *   - Group A (D-18a): `ledger = chip = panel = rollup` per currency on the
 *     conversation-linked priced subset.
 *   - Group B (D-18b): `ledger = panel = rollup` per currency on every priced
 *     row, chat-linked or not.
 *   - Containment (D-01/D-18): the widget/connector per-currency total is a
 *     subset of the conversation-linked ledger total.
 *
 * Money discipline: every input decimal (a `pg` numeric string, e.g.
 * "10.010001") is parsed into INTEGER MICROS by splitting the decimal string —
 * never by folding a binary float. Comparisons and the one-cent tolerance are
 * integer math; currencies are never summed across each other.
 *
 * The only runtime import is the shared spend vocabulary; it is a pure module
 * with no `pg`, no application code and no side effects.
 */

"use strict";

const {
  SPEND_CONVERSATION_LINKED_GROUP,
  SPEND_ALL_PRICED_GROUP,
  SPEND_TOLERANCE_CENTS,
} = require("@simmetric-chat/shared");

/** One cent is 10,000 micros (the ledger columns carry six decimal places). */
const MICROS_PER_CENT = 10000;

/**
 * The totals object keys that back each shared source name, per group. The
 * shared constant names the SURFACE; the diagnostic stores two populations of
 * the same surface, so the suffix selects them.
 */
const GROUP_A_TOTAL_KEYS = {
  ledger: "ledgerA",
  chip: "chipA",
  panel: "panelA",
  rollup: "rollupA",
};

const GROUP_B_TOTAL_KEYS = {
  ledger: "ledgerB",
  panel: "panelB",
  rollup: "rollupB",
};

/** Expand exponential notation so the micros split sees plain digits. */
function numberToPlainString(value) {
  const serialized = String(value);
  if (!/e/i.test(serialized)) return serialized;
  // Money magnitudes are well inside the toFixed range; six digits recover
  // every value a Decimal(18,6) column can hold.
  return value
    .toFixed(6)
    .replace(/0+$/, "")
    .replace(/\.$/, "");
}

/**
 * Parse a decimal amount (numeric string or number) into integer micros.
 * Splitting the string and padding/truncating to six fraction digits keeps the
 * one-cent boundary honest at six decimal places; no binary-float arithmetic
 * ever touches the amount. Returns `null` for absent/empty input.
 *
 * @param {string|number|null|undefined} value
 * @returns {number|null} integer micros
 */
function toMicros(value) {
  if (value === null || value === undefined) return null;
  let text =
    typeof value === "number" ? numberToPlainString(value) : String(value).trim();
  if (text === "") return null;

  let sign = 1;
  if (text[0] === "-") {
    sign = -1;
    text = text.slice(1);
  } else if (text[0] === "+") {
    text = text.slice(1);
  }

  if (!/^\d*\.?\d*$/.test(text) || text === "" || text === ".") {
    // Not a plain decimal (defensive): normalize through the same path.
    const numeric = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(numeric)) {
      throw new TypeError(`toMicros: not a finite amount: ${String(value)}`);
    }
    return toMicros(numberToPlainString(numeric));
  }

  const [whole = "", fraction = ""] = text.split(".");
  const wholeMicros = (whole === "" ? 0 : Number(whole)) * 1000000;
  // Pad to six digits, truncate anything beyond the column's precision.
  const fractionMicros = Number((fraction + "000000").slice(0, 6));
  return sign * (wholeMicros + fractionMicros);
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6;
}

function unionOfCurrencies(maps) {
  const currencies = new Set();
  for (const map of maps) {
    for (const currency of Object.keys(map)) currencies.add(currency);
  }
  return [...currencies].sort();
}

/**
 * Compare the sources named in `sources` per currency. A currency absent from
 * one arm is zero on that arm — absence is a real disagreement, never a free
 * pass. The row verdict is MISMATCH when max-min exceeds the tolerance.
 */
function compareGroup(sources, totalKeys, totals, toleranceMicros) {
  const maps = sources.map((source) => totals[totalKeys[source]] || {});
  return unionOfCurrencies(maps).map((currency) => {
    const values = {};
    let min = Infinity;
    let max = -Infinity;

    sources.forEach((source, index) => {
      const raw = maps[index][currency];
      const micros = raw === null || raw === undefined ? 0 : toMicros(raw);
      values[source] = raw === null || raw === undefined ? 0 : Number(raw);
      if (micros < min) min = micros;
      if (micros > max) max = micros;
    });

    const deltaMicros = max - min;
    return {
      currency,
      values,
      deltaMicros,
      deltaCents: round6(deltaMicros / MICROS_PER_CENT),
      verdict: deltaMicros > toleranceMicros ? "MISMATCH" : "OK",
    };
  });
}

/**
 * Containment (D-01/D-18): every widget/connector per-currency total must not
 * exceed the conversation-linked ledger total beyond the one-cent tolerance.
 * A negative delta means the subset is smaller than the ledger — the normal
 * case and not a breach.
 */
function compareContainment(ledgerA, widgetConnector, toleranceMicros) {
  return unionOfCurrencies([ledgerA, widgetConnector]).map((currency) => {
    const widget = widgetConnector[currency];
    const ledger = ledgerA[currency];
    const widgetMicros = widget === null || widget === undefined ? 0 : toMicros(widget);
    const ledgerMicros = ledger === null || ledger === undefined ? 0 : toMicros(ledger);
    const deltaMicros = widgetMicros - ledgerMicros;
    return {
      currency,
      widgetConnector: widget === null || widget === undefined ? 0 : Number(widget),
      ledger: ledger === null || ledger === undefined ? 0 : Number(ledger),
      deltaMicros,
      deltaCents: round6(deltaMicros / MICROS_PER_CENT),
      verdict: deltaMicros > toleranceMicros ? "MISMATCH" : "OK",
    };
  });
}

/**
 * Compare the seven per-currency totals plus the widget/connector subset.
 *
 * @param {object} totals
 *   `{ ledgerA, chipA, panelA, rollupA, ledgerB, panelB, rollupB,
 *      widgetConnector }` — each a `{ [currency]: amount }` map where `amount`
 *   is a decimal string/number.
 * @param {{ toleranceCents?: number }} [options]
 * @returns {{ groupA: object[], groupB: object[], containment: object[],
 *            exitCode: 0|1 }}
 */
function compareSpendSources(totals, options = {}) {
  const toleranceCents = options.toleranceCents ?? SPEND_TOLERANCE_CENTS;
  const toleranceMicros = toleranceCents * MICROS_PER_CENT;

  const groupA = compareGroup(
    SPEND_CONVERSATION_LINKED_GROUP,
    GROUP_A_TOTAL_KEYS,
    totals,
    toleranceMicros,
  );
  const groupB = compareGroup(
    SPEND_ALL_PRICED_GROUP,
    GROUP_B_TOTAL_KEYS,
    totals,
    toleranceMicros,
  );
  const containment = compareContainment(
    totals.ledgerA || {},
    totals.widgetConnector || {},
    toleranceMicros,
  );

  const mismatch =
    groupA.some((row) => row.verdict === "MISMATCH") ||
    groupB.some((row) => row.verdict === "MISMATCH") ||
    containment.some((row) => row.verdict === "MISMATCH");

  return { groupA, groupB, containment, exitCode: mismatch ? 1 : 0 };
}

module.exports = { toMicros, compareSpendSources };
