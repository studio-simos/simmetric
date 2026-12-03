-- Phase 19 (HARDEN-04/HARDEN-05/HARDEN-06, 2026-11-26) — ADDITIVE
-- schema-integrity migration for the private @simmetric-chat/saas plugin.
--
-- Additive-only (engine-generated column DDL via `prisma migrate diff
-- --from-config-datasource --to-schema prisma --script`); applied through
-- the sanctioned engine-diff + db-execute + resolve idiom (v0.2 Phase-5 D-04
-- — the idiom works on already-recorded DBs and preserves the additive
-- audit trail).
--
-- The ONLY hand-authored statement is the functional unique index at the
-- tail: Prisma 7.10.1 cannot declare an expression index in PSL.
--
-- No backfill is performed: every added column is nullable, so NULL means
-- "never attempted" (attempt counters) or "no claim batch" (a row claimed
-- before this migration). No destructive or data statement appears here.
--
-- HARDEN-04: the plugin's `scripts/saas-email-duplicates.cjs` MUST be run
-- before deploy — the unique index fails loud if case-variant duplicate
-- accounts already exist, and no data is touched automatically.

-- AlterTable
ALTER TABLE "overage_rows" ADD COLUMN     "claimBatchId" TEXT;

-- AlterTable
ALTER TABLE "overage_rows" ADD COLUMN     "claimFailureClass" TEXT;

-- AlterTable
ALTER TABLE "overage_rows" ADD COLUMN     "claimAttempts" INTEGER;

-- AlterTable
ALTER TABLE "overage_rows" ADD COLUMN     "claimReleasedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "overage_rows" ADD COLUMN     "claimReleasedBy" TEXT;

-- AlterTable
ALTER TABLE "billing_events" ADD COLUMN     "redriveAttempts" INTEGER;

-- AlterTable
ALTER TABLE "billing_events" ADD COLUMN     "lastRedriveAt" TIMESTAMP(3);

-- HARDEN-04 (D-09/D-10/D-11): the case-insensitive account uniqueness the
-- plugin's parameterized lower(email) lookup already assumes. Fails loud if
-- duplicate accounts exist — run scripts/saas-email-duplicates.cjs before
-- deploying.
CREATE UNIQUE INDEX "users_email_lower_key" ON "users" (lower("email"));
