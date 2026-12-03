-- quick 261112-osa: ProviderModel → parent Provider organizationId backfill.
-- Additive-only, data-only, idempotent.
--
-- Scope: every existing "provider_models" row inherits the organizationId of the
-- "providers" row it belongs to. ProviderModel.organizationId (and its
-- DEFAULT_ORG_ID default) already exist since Phase 182 (SAAS-01b), so this
-- migration introduces NO schema delta — only the data rewrite that the
-- write-side stamping fix (quick 261112-osa) could not retroactively apply.
--
-- Guard: "IS DISTINCT FROM" makes re-runs no-ops and also covers NULLs, so a
-- model row whose org is null or already equal to its provider's org is left
-- untouched. The UPDATE joins exclusively on "providerId" = "providers"."id",
-- so it can only ever copy a model's REAL parent org — it cannot widen a
-- tenant's scope.
--
-- Not attempted, by design: Provider rows created before the write-side fix
-- keep whatever organizationId they carry. Provider has no creator/owner
-- column (schema-verified), so creator attribution cannot be reconstructed
-- from the data — inventing one would be wrong. This migration enforces the
-- model→provider inheritance invariant ONLY.
--
-- Additive-only: this file contains exactly one guarded UPDATE; it issues no
-- row-removal, table-removal or truncation statement of any kind.

UPDATE "provider_models" pm
SET "organizationId" = p."organizationId"
FROM "providers" p
WHERE pm."providerId" = p."id"
  AND pm."organizationId" IS DISTINCT FROM p."organizationId";
