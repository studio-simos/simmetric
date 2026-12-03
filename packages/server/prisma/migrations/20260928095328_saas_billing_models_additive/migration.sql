-- =============================================================================
-- Phase 1 Parte II / Milestone v0.1 (FOUND-01 — D-01, D-04)
-- SaaS billing models — additive-only.
--
-- The four NEW org-scoped tables of the @simmetric-chat/saas plugin:
--   subscriptions / billing_events / overage_rows / usage_snapshots
-- (schema-saas.prisma, Plan 01-01). Zero existing tables altered; zero
-- DROP statements (docs/MIGRATION_AUDIT.md all-additive invariant).
--
-- Provenance (D-04 — generated, never hand-rolled): the SQL body is the
-- VERBATIM output of Prisma's own engine — `prisma migrate diff
-- --from-config-datasource --to-schema prisma --script` against the live
-- up-to-date dev DB and the merged directory-mode schema. `prisma migrate
-- dev` was attempted FIRST and is structurally blocked in this repo since
-- the 2026-09-04 release sync resurrected the 10 pre-squash migration
-- directories duplicating content already baked into 00000000000000_init
-- (fresh shadow replay fails P3006 at 20260819160000_add_search_vector_multi,
-- "column searchVectorMulti already exists" — reproduced twice, incl. on a
-- freshly recreated prisma_shadow). The Phase 206-01 precedent (2026-09-25)
-- resolved this same class with migrate-diff + `migrate resolve --applied`
-- after refusing the reset. The only manual edit to the engine output is
-- the REMOVAL of two out-of-scope `ALTER INDEX ... RENAME` statements on
-- quota_resets (pre-existing Phase 207 cosmetic index-name drift — not
-- this migration's business; recorded in the simmetric-saas phase
-- deferred-items ledger).
-- =============================================================================

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "externalSubscriptionId" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'lemonsqueezy',
    "externalCustomerId" TEXT,
    "variantId" TEXT,
    "status" TEXT NOT NULL,
    "renewsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "revocationEpoch" INTEGER NOT NULL DEFAULT 0,
    "externalUpdatedAt" TIMESTAMP(3),
    "testMode" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_events" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'lemonsqueezy',
    "externalEventId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "organizationId" TEXT,
    "deadLetterReason" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "overage_rows" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "overage_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_snapshots" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "dimension" TEXT NOT NULL,
    "value" BIGINT NOT NULL,
    "measuredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "usage_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_externalSubscriptionId_key" ON "subscriptions"("externalSubscriptionId");

-- CreateIndex
CREATE INDEX "subscriptions_organizationId_idx" ON "subscriptions"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "billing_events_externalEventId_key" ON "billing_events"("externalEventId");

-- CreateIndex
CREATE INDEX "billing_events_organizationId_idx" ON "billing_events"("organizationId");

-- CreateIndex
CREATE INDEX "overage_rows_organizationId_idx" ON "overage_rows"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "overage_rows_organizationId_dimension_periodStart_key" ON "overage_rows"("organizationId", "dimension", "periodStart");

-- CreateIndex
CREATE INDEX "usage_snapshots_organizationId_idx" ON "usage_snapshots"("organizationId");

-- CreateIndex
CREATE UNIQUE INDEX "usage_snapshots_organizationId_dimension_key" ON "usage_snapshots"("organizationId", "dimension");

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;