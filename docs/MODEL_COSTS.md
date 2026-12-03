# Model Costs

## Pricing setup

1. Open **Settings → Providers** → select a provider → click the model's **pricing** action.
2. Enter the **per-1M-token** cost for input and output (e.g. `1.50` and `6.00`).
3. Select the currency. Click **Save pricing**.

The dialog converts to per-token internally: `perToken = perMillion / 1_000_000`.

## Formula

`cost = tokens × rate` (computed server-side on every token-usage write, snapshot-frozen at run time — later rate edits never rewrite history).

## Currency support

Per-currency totals — no conversion in v1. Supported: USD, EUR, GBP, JPY, CNY, INR.

## N/A vs $0.00

- **N/A** = no pricing row at all, or a legacy pre-default-zero row with both rates null. Since migration `20261116120000_provider_model_price_default_zero`, every unconfigured provider model carries an explicit 0 / 0 / USD (discovery, PUT and RESET apply the same default), so N/A is only the legacy/defensive path. When no priced total or currency is available, the UI renders no cost badge rather than a fabricated zero.
- **$0.00** = explicit free (local/Ollama models are backfilled to 0 at migration time). The admin can override.

## v1 limitations

- Per-currency totals, no conversion
- Main-iteration cost only (tool/MCP/synthesis sub-pipeline costs excluded)
- Cost available at the `done` event (not mid-stream)

## Cost quota integration (Phase 216)

Since Phase 216 the cost data feeds the hold-and-settle **cost-quota engine** (`packages/server/src/services/costQuotaService.ts`): a hold is reserved BEFORE the LLM call and settled at this same usage seam. Pricing precedence per row: the frozen snapshot described above → the SC-4 fallback rates (`QUOTA_COST_FALLBACK_INPUT/OUTPUT_CENTS_PER_1M` — a model WITHOUT pricing NEVER bypasses the quota; non-zero built-in floor + warn-once). Full engine reference: [docs/QUOTAS.md](QUOTAS.md).
