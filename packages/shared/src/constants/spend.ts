// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later OR LicenseRef-Simmetric-Commercial
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 268 (SPEND-VERIFY-02, D-05/D-18) — the machine-readable spend metric
 * contract.
 *
 * This module is the single typed source of truth for the five spend surfaces
 * the phase cross-checks and for the vocabulary every comparison is phrased
 * in: the equality groups, the containment relation, the tolerance, the
 * null-is-N/A rule, the Decision C display policy and the report buckets. Its
 * human mirror is `docs/SPEND_METRICS.md`; the parity test in
 * `__tests__/spendMetricsContract.test.ts` reads that doc and fails if either
 * side drifts (D-05). The server diagnostic (plan 268-02) imports the same
 * vocabulary from the built barrel at runtime.
 *
 * D-18 is the governing population decision: the five surfaces do NOT cover
 * the same rows. The ledger contains chat-less rows by design (image/OCR/
 * ingest settles write a null chat id), the chip only exists on assistant
 * messages, the panel and rollup aggregate every priced workspace row, and the
 * widget/connector slice is a subset of the chat-linked rows. The two equality
 * groups below express that split explicitly instead of pretending one arm
 * covers the whole ledger.
 */

/**
 * D-01/D-18 — the five spend surfaces this phase cross-checks, in their fixed
 * report order. `ledger` is the anchor; `chip` is the frozen stream-end
 * snapshot; `panel` is a ledger-derived aggregate; `rollup` is the quota read
 * seam; `widget-connector` is the chat-linked subset under containment.
 */
export const SPEND_SOURCES = ["ledger", "chip", "panel", "rollup", "widget-connector"] as const;
export type SpendSource = (typeof SPEND_SOURCES)[number];

/**
 * D-18 (a) — full equality on the conversation-linked priced subset, the only
 * population where a chip can exist: `ledger = chip = panel = rollup` per
 * currency within `SPEND_TOLERANCE_CENTS`.
 */
export const SPEND_CONVERSATION_LINKED_GROUP = ["ledger", "chip", "panel", "rollup"] as const;
export type SpendConversationLinkedSource = (typeof SPEND_CONVERSATION_LINKED_GROUP)[number];

/**
 * D-18 (b) — equality on every priced row, chat-linked or not: `ledger =
 * panel = rollup` per currency. There is no chip arm here because chat-less
 * rows have no message to carry one.
 */
export const SPEND_ALL_PRICED_GROUP = ["ledger", "panel", "rollup"] as const;
export type SpendAllPricedSource = (typeof SPEND_ALL_PRICED_GROUP)[number];

/**
 * D-01/D-18 — widget/connector is not an equality arm. Every widget/connector
 * priced row exists in the ledger and its per-currency total is a subset of
 * the conversation-linked ledger total (containment, one-cent tolerance).
 */
export const SPEND_CONTAINMENT_SOURCE = "widget-connector" as const;
export type SpendContainmentSource = typeof SPEND_CONTAINMENT_SOURCE;

/**
 * D-18 — the population the conversation-linked gate applies to. Rows outside
 * it (chat-less, dangling chat, soft-deleted chat) are explicit report
 * buckets, never silently dropped from one side of a comparison.
 */
export const SPEND_COMPARISON_POPULATION = "conversation-linked" as const;
export type SpendComparisonPopulation = typeof SPEND_COMPARISON_POPULATION;

/** D-03 — per-pair, per-currency tolerance in integer cents. */
export const SPEND_TOLERANCE_CENTS = 1;

/**
 * D-05/D-17 — null-cost semantics shared by every surface. A null cost is
 * N/A: it is excluded from totals, reported in its own bucket, never coerced
 * to zero and never FX-converted.
 */
export const SPEND_NULL_RULE =
  "null = N/A: excluded from totals, reported in buckets, never converted to zero and never FX-converted";

/**
 * D-08/D-12/D-19 — Decision C display policy (owner, 2026-12-13): "2 decimali
 * di default, 4 sotto 1 centesimo, N/D per costo nullo, nessuna conversione
 * FX".
 *
 * Render rules pinned by the policy:
 * - Exact zero renders as an ordinary amount at `defaultFractionDigits`
 *   (e.g. 0,00 €), never as N/A: zero is data, not absence.
 * - Negative values (refunds/corrections) render at the same precision rule
 *   as their absolute value. No refund or credit semantics are invented on
 *   top of the number; the contract makes no claim about why it is negative.
 * - Only a POSITIVE value that is non-zero but rounds to zero at
 *   `subCentFractionDigits` gets the honesty floor `<0,0001` (rendered in the
 *   current locale/currency) instead of a false zero (D-19). Zero and
 *   negative values never receive the floor.
 * - A null or currency-less cost renders the i18n key `common.notAvailable`
 *   (the caller resolves it; `packages/shared` stays i18n-free).
 */
export const SPEND_DISPLAY_POLICY = {
  defaultFractionDigits: 2,
  subCentFractionDigits: 4,
  subCentThreshold: 0.01,
  notAvailableKey: "common.notAvailable",
} as const;
export type SpendDisplayPolicy = typeof SPEND_DISPLAY_POLICY;

/**
 * D-17/SPEND-VERIFY-04 — the JSON report bucket names the diagnostic must
 * always emit. Buckets are honest rows, not silenced ones: an unpriced row,
 * a null/empty-currency priced row and an orphan row are counted and printed.
 */
export const SPEND_REPORT_BUCKETS = ["unpricedRows", "nullCurrencyRows", "orphanRows"] as const;
export type SpendReportBucket = (typeof SPEND_REPORT_BUCKETS)[number];

/**
 * D-18 — the orphan bucket keys inside `orphanRows`. `chatless` and
 * `danglingChat`/`softDeletedChat` rows are excluded from every
 * conversation-linked arm and from widget/connector; `softDeletedChat` rows
 * stay included in the all-priced group. `softDeletedMessage` rows have no
 * ledger-side link, so they remain on both sides of the conversation-linked
 * equality and are counted here for visibility only.
 */
export const SPEND_ORPHAN_BUCKETS = [
  "chatless",
  "danglingChat",
  "softDeletedChat",
  "softDeletedMessage",
] as const;
export type SpendOrphanBucket = (typeof SPEND_ORPHAN_BUCKETS)[number];

/**
 * D-07/D-18 — image/OCR/ingest usage rows share the ledger table but are
 * non-conversation spend, not a sixth surface: they receive no contract row
 * and no regression pin in this phase. Their chat-less rows are still counted
 * by Group B on the three ledger-derived arms and reported in the
 * `orphanRows.chatless` bucket, never attributed to a chat. The sentence is
 * exported so the human doc and this module cannot drift.
 */
export const SPEND_NON_CONVERSATION_NOTE =
  "image/OCR/ingest rows are non-conversation spend, not a sixth surface: they share the ledger table, so their chat-less rows are counted by Group B on the three ledger-derived arms and reported in the orphanRows.chatless bucket (and unpricedRows when unpriced), never attributed to a chat";
