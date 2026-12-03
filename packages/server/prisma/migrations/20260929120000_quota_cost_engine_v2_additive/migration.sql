-- Phase 216 (COST-01/02/03, D-03/D-08) — cost-quota engine v2 — ADDITIVE ONLY.
-- Two NEW derived-state tables (QuotaBalance = atomic reserve counter,
-- QuotaHold = hold-and-settle reservation) + two user columns (€ limit in
-- integer cents + preset-exemption). The usage/cost truth stays inside
-- workspace_token_usage (207 D-01); these tables hold metering STATE only.
-- Zero existing tables altered destructively; zero DROP/DELETE (docs/
-- MIGRATION_AUDIT.md all-additive invariant).
--
-- Authored in the Prisma migrate-diff statement idiom (verbatim shape —
-- one CreateTable per model, ALTERs after; 207 quota_engine_additive
-- precedent 20260925174500).

-- CreateTable QuotaBalance (D-03): the atomic reserve counter per user/kind —
-- the row the conditional UPDATE serializes concurrent gates on.
CREATE TABLE "quota_balances" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'cost',
    "limitCents" INTEGER NOT NULL,
    "spentCents" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quota_balances_pkey" PRIMARY KEY ("id")
);

-- Phase 216 (D-03): one meter row per user per kind.
CREATE UNIQUE INDEX "quota_balances_user_id_kind_key" ON "quota_balances"("userId", "kind");
CREATE INDEX "quota_balances_user_id_kind_idx" ON "quota_balances"("userId", "kind");

-- CreateTable QuotaHold (D-03/D-04): the reservation rows — estimate held at
-- gate time, settled with the actual, voided when expired (sweep).
CREATE TABLE "quota_holds" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'cost',
    "estimateCents" INTEGER NOT NULL,
    "actualCents" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "documentId" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settledAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "quota_holds_pkey" PRIMARY KEY ("id")
);

-- Reaper arms (voidExpiredHolds): pending holds by expiry; sweep-scoped scan.
CREATE INDEX "quota_holds_user_id_status_expires_at_idx" ON "quota_holds"("userId", "status", "expiresAt");
CREATE INDEX "quota_holds_status_expires_at_idx" ON "quota_holds"("status", "expiresAt");

-- Phase 216 (COST-01/02, D-08): the € limit in INTEGER CENTS + preset
-- exemption (207 D-07 idiom) — additive nullable columns on users.
ALTER TABLE "users" ADD COLUMN "costQuotaLimitCents" INTEGER,
  ADD COLUMN "costQuotaUnlimited" BOOLEAN NOT NULL DEFAULT false;

-- Add foreign keys
ALTER TABLE "quota_balances" ADD CONSTRAINT "quota_balances_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "quota_holds" ADD CONSTRAINT "quota_holds_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;