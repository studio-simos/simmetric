-- Phase 37 (MONEY-07, 2026-12-16) — ADDITIVE: opaque dispatch identity on quota_holds.
-- Nullable: pre-existing holds keep NULL and resolve via the legacy no-dispatchId lookup.
ALTER TABLE "quota_holds" ADD COLUMN "dispatchId" TEXT;
