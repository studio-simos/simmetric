-- Phase 11 (D-01, 2026-11-18) — additive tenant-selection table.
-- ONE row per user (unique userId). The private SaaS plugin's switch
-- replaces it via upsert only after re-reading a live OrganizationMember
-- (the plugin-side resolver contract, 11-02). The core tenant middleware
-- reads the selection through the additive registerTenantResolver seam and
-- trusts a non-null answer, falling through to the first-live-membership
-- default on null or error (D-03) — the core does NOT re-query the membership.
-- Mirrors the Phase 6 invitations additive precedent: a NEW physical table,
-- plain TEXT columns, no foreign key to organizations or users.

-- CreateTable
CREATE TABLE "tenant_selections" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_selections_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_selections_userId_key" ON "tenant_selections"("userId");

-- CreateIndex
CREATE INDEX "tenant_selections_organizationId_idx" ON "tenant_selections"("organizationId");
