-- 2026-11-19 security review — per-invitation delivery provenance.
-- Additive only: one nullable column, no backfill, no data rewrite. Existing
-- rows stay NULL (their delivery channel is unknown), and the accept path only
-- marks a newly created account verified when this column is non-null.
ALTER TABLE "invitations" ADD COLUMN "deliveredAt" TIMESTAMP(3);
