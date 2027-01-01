-- Audit fix: OcrJob, ArchiveImportJob, SynthesisRun → parent Archive organizationId backfill.
-- Additive-only, data-only, idempotent (no schema delta: organizationId and its
-- DEFAULT_ORG_ID default exist since Phase 182 SAAS-01b).
--
-- Scope: every existing child row inherits the organizationId of the "archives"
-- row it belongs to. The write-side fix now stamps the org at creation; this
-- migration applies the same invariant retroactively. The UPDATE joins
-- exclusively on the parent FK, so it can only ever copy the row's REAL parent
-- org — it cannot widen a tenant's scope. "IS DISTINCT FROM" makes re-runs
-- no-ops and also covers any NULL.
--
-- Additive-only: this file contains exactly three guarded UPDATEs; it issues
-- no row-removal, table-removal or truncation statement of any kind.

UPDATE "ocr_jobs" child
SET "organizationId" = parent."organizationId"
FROM "archives" parent
WHERE child."archiveId" = parent."id"
  AND child."organizationId" IS DISTINCT FROM parent."organizationId";

UPDATE "archive_import_jobs" child
SET "organizationId" = parent."organizationId"
FROM "archives" parent
WHERE child."archiveId" = parent."id"
  AND child."organizationId" IS DISTINCT FROM parent."organizationId";

UPDATE "synthesis_runs" child
SET "organizationId" = parent."organizationId"
FROM "archives" parent
WHERE child."archiveId" = parent."id"
  AND child."organizationId" IS DISTINCT FROM parent."organizationId";
