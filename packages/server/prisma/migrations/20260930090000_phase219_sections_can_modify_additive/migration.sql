-- Phase 219 (SETP-01/02, D-02/D-03) — settings-section modify flag — ADDITIVE ONLY.
-- One new column on role_section_visibilities (the 206 visibility table, D-14):
-- `canModify` sits beside `visible` exactly as discussed (explicit row wins;
-- absent row = shared constants fallback, byte-identical — the 206 D-15
-- second-domain clause). No backfill: absent rows resolve from
-- SETTINGS_SECTION_MODIFY_PERMISSIONS (packages/shared/src/constants/permissions.ts).
-- Zero DROP/DELETE (docs/MIGRATION_AUDIT.md all-additive invariant).
--
-- Authored in the 216 hand-timestamped additive idiom (20260929120000 precedent).

-- AddColumn canModify (D-02): modify flag per (role, sectionKey).
ALTER TABLE "role_section_visibilities" ADD COLUMN "canModify" BOOLEAN NOT NULL DEFAULT false;
