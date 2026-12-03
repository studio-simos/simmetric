-- quick 261116-ojl: every provider model without a configured price defaults to
-- 0 in USD.
-- Additive-only, data-only, idempotent.
--
-- Policy change: this supersedes the Phase 203 rule
-- (20260924151243_add_model_cost_columns) under which unset cloud models stayed
-- NULL and therefore read as N/A. From now on "no configured price" means an
-- explicit 0 / 0 / USD, both for existing rows (this migration) and for every
-- model created later (discovery, PUT and RESET carry the same default).
--
-- Preservation: each COALESCE fills ONLY the NULL arm, so every explicit rate
-- and every explicit currency already in the table survives byte-identically
-- (e.g. the local deepseek-v4.1-flash:1017-cloud row keeps 3e-7 / 1.2e-6 USD).
-- The WHERE clause ORs the three IS NULL predicates, so re-runs are no-ops.
--
-- Scope: only "provider_models" is touched. Historical "workspace_token_usage"
-- rows are deliberately left untouched — the cost snapshot contract forbids
-- retroactive recalculation, so a pre-existing NULL-cost run keeps its NULL
-- and the cost reader continues to estimate it at the fallback rate.
--
-- lastCostUpdated / lastCostUpdatedBy stay NULL: this is a policy backfill, not
-- an administrator write, and the audit columns must keep naming a real admin.
--
-- Additive-only: this file contains exactly one UPDATE; it issues no
-- row-removal, table-removal or truncation statement of any kind.

UPDATE "provider_models"
SET "inputCostPerToken" = COALESCE("inputCostPerToken", 0),
    "outputCostPerToken" = COALESCE("outputCostPerToken", 0),
    "currency" = COALESCE("currency", 'USD')
WHERE "inputCostPerToken" IS NULL
   OR "outputCostPerToken" IS NULL
   OR "currency" IS NULL;
