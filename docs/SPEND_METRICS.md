# Spend Metrics

This document is the human contract for the spend numbers Simmetric Chat reports. It is mirrored by typed constants in `packages/shared/src/constants/spend.ts`; the shared test `spendMetricsContract.test.ts` reads this file and fails when a surface name, tolerance, bucket, display key or rule drifts on either side. The code is the machine truth, this page is the operator-facing explanation, and neither may be edited alone.

The five surfaces below are cross-checked pairwise by the read-only diagnostic (`packages/server/scripts/diag-cost-sources.cjs`), which exits non-zero on any mismatch. The metric contract exists so a mismatch means real drift, not a comparison of two different populations.

## Core invariants

- **One ledger, no second meter.** Every surface reads the same consumption rows; there is no counter table that can diverge from the ledger by construction.
- **Per currency, never a cross-currency sum.** Every total is a record of `currency → amount`. No conversion rate is applied anywhere in a comparison; a row in a foreign currency stays foreign.
- **Money math in `numeric` / `Decimal`, rounded once at the boundary.** Comparisons run on exact decimal values or integer cents/micros, never on a binary-float fold.
- **Null is N/A, never zero.** A row without a cost is excluded from every total, counted in its own bucket and reported. It is never coerced to `0` and never FX-converted.
- **The ledger is the anchor.** The other surfaces are derived views of the same rows; a surface that disagrees with the ledger is the one under suspicion.

## The five spend surfaces

| Surface | Relation to the ledger | What it reads |
|---|---|---|
| `ledger` | **Anchor** — the authoritative per-row consumption and original cost | `workspace_token_usage` priced rows |
| `chip` | **Frozen stream-end snapshot** — the cost stamped on an assistant message when the stream finished | `chat_messages` metadata `cost` object |
| `panel` | **Ledger-derived aggregate** — the `chatTokens` / `chatCost` panel projection | per-currency sum over the ledger |
| `rollup` | **Quota read seam** — the same ledger read through the quota projection | original-cost projection per currency |
| `widget-connector` | **Chat-linked subset** — widget and connector traffic only | ledger rows whose chat has a widget session or a connector session |

## Comparison populations (D-18)

The five surfaces do **not** cover the same rows, so one blanket equality would be permanently red on real data. The cross-check uses two explicit populations:

- **Group A — conversation-linked equality.** `ledger`, `chip`, `panel` and `rollup` must agree per currency within tolerance on the **conversation-linked priced subset**: rows whose chat id is set, whose chat row exists and whose chat is not soft-deleted. This is the only population where a chip can exist.
- **Group B — all-priced equality.** `ledger`, `panel` and `rollup` must agree per currency within tolerance on **every priced row**, chat-linked or not. Chat-less, dangling-chat and soft-deleted-chat rows stay in this group on all three arms.
- **Explicit report buckets.** Rows outside a comparison are named, counted and printed, never silenced: `unpricedRows`, `nullCurrencyRows` and `orphanRows`. The orphan keys are `chatless`, `danglingChat`, `softDeletedChat` and `softDeletedMessage`.
- **Null or empty currency.** A priced row whose currency is null or empty is excluded from **every** equality arm and from containment; it is reported only in `nullCurrencyRows`. No arm may `COALESCE` a null currency into a default currency, because that would compare a null group against a populated one.
- **Soft-deleted messages.** The ledger carries no message link, so a soft-deleted message's cost stays on both sides of Group A; `softDeletedMessage` is a visibility bucket, not an exclusion.

## Containment: widget and connector

`widget-connector` is not an equality arm. Every priced widget/connector row with a valid currency exists in the ledger and its per-currency total is a **subset** of the conversation-linked ledger total. Containment is checked per currency with the same one-cent tolerance; a widget/connector total above the ledger total is a breach.

## Tolerance

**1 cent per pair, per currency.** Values are compared in exact cents/micros, so the boundary is honest at six decimal places. A pair whose per-currency difference exceeds 1 cent is a mismatch; the diagnostic exits `1` after printing every mismatching row (the mismatches are the report payload, not an error to hide).

## Null is N/A

`null = N/A: excluded from totals, reported in buckets, never converted to zero and never FX-converted`

This rule is identical on every surface: the ledger keeps unpriced rows out of per-currency priced totals, the chip only exists where a cost object carries a total, the panel and rollup exclude unpriced rows from the priced projection, and the report lists them under `unpricedRows`.

## Display policy (Decision C)

The owner decision of 2026-12-13 (Decision C): **2 decimals by default, 4 below 1 cent, `N/D` for a null cost, no FX conversion.** It is implemented once in `packages/shared`: the frontend spend surfaces consume it today, and it is available to the widget through the package barrel / deep subpath, with the widget surfaces not yet migrated onto it. One implementation is what keeps the surfaces from drifting. `packages/shared` stays i18n-free: it returns a null result for the N/A case and the caller renders the localized key.

| Rule | Behaviour |
|---|---|
| Default precision | `2` fraction digits |
| Sub-cent precision | `4` fraction digits when a non-zero absolute value is below `0.01` (1 cent) |
| Null or currency-less cost | `N/D` — rendered through the i18n key `common.notAvailable`, never a fabricated zero |
| Currency conversion | None: an amount is always formatted in its own currency |
| Honesty floor | A **positive** value that rounds to zero at four decimals renders `<0,0001` in the current locale/currency instead of a false zero |
| Exact zero | Renders as an ordinary amount (`0,00`), never as N/A: zero is data, not absence |
| Negative values | Rendered at the same precision rule as their absolute value; the display invents no refund or credit semantics |

The honesty floor applies only to positive values. Zero and negative values never receive the `<` prefix, and no rule here reinterprets a negative amount as a refund. A negative amount below four decimals therefore renders `-0,0000` (the mirror of the positive floor), not `<0,0001`: the floor exists to stop a real positive charge from vanishing, and it has no negative counterpart.

## Report buckets

Every diagnostic report carries these bucket names, including when their counts are zero:

| Bucket | Contents |
|---|---|
| `unpricedRows` | Rows without a cost, per surface (ledger and chip counts) |
| `nullCurrencyRows` | Priced rows whose currency is null or empty, per surface; excluded from every equality arm and from containment |
| `orphanRows` | Rows outside the conversation-linked population, keyed `chatless`, `danglingChat`, `softDeletedChat` and `softDeletedMessage` |

The `--default-org` branch keeps its own dedicated report of the explicit default-org bucket, without retro-attribution.

## Non-conversation spend

image/OCR/ingest rows are non-conversation spend, not a sixth surface: they share the ledger table, so their chat-less rows are counted by Group B on the three ledger-derived arms and reported in the orphanRows.chatless bucket (and unpricedRows when unpriced), never attributed to a chat

Image generation, OCR and ingest settles write usage rows with no chat link by design. They are real spend: they stay in the ledger totals and Group B counts their chat-less rows on all three ledger-derived arms (`ledger`, `panel`, `rollup`), so an image row is reconciled against itself there. They are excluded from the conversation-linked equality (Group A) — the only population where a chip can exist — and receive no chip contract row and no regression pin in this phase. The report names them explicitly under `orphanRows.chatless` (and `unpricedRows` when unpriced) rather than attributing them to a chat.

## See also

- [QUOTAS.md](QUOTAS.md) — quota engine, reset anchors and the cost rollup seam
- [MODEL_COSTS.md](MODEL_COSTS.md) — pricing doctrine, Decimal snapshots and the explicit-zero rule
