-- Phase 258 (PROV-04, D-08, 2026-11-28) — ADDITIVE
-- schema-integrity migration: Provider.endpointType nullable.

-- AlterTable
ALTER TABLE "providers" ADD COLUMN "endpointType" TEXT;
