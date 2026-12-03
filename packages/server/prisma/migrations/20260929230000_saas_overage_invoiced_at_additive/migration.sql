-- Phase 208 v0.2 (POL-01/OVR-INV — the plugin's saas:overage-invoicing
-- consumer): the at-most-once invoicing marker on the OverageRow ledger.
-- Additive-only (engine-generated via `prisma migrate diff
-- --from-config-datasource --to-schema prisma --script`); applied through
-- the sanctioned engine-diff + db-execute + resolve idiom (v0.2 Phase-5 D-04
-- — the idiom works on already-recorded DBs and preserves the additive
-- audit trail).

-- AlterTable
ALTER TABLE "overage_rows" ADD COLUMN     "invoicedAt" TIMESTAMP(3);
