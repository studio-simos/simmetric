-- Phase 13 (GDPR-02, D-04/D-07/D-09, 2026-11-19) — ADDITIVE tenant privacy
-- ledger for the private @simmetric-chat/saas plugin.
--
-- This migration is additive ONLY: one CREATE TABLE and its two indexes. It
-- ALTERs no existing table, declares no foreign key (plain-column EventLog
-- posture, matching the Phase 6 invitations, Phase 11 tenant_selections and
-- Phase 12 auth-lifecycle precedents), and it does NOT touch the core
-- "privacy_ledger" table (a different, LLM-call ledger owned by
-- schema.prisma — the plugin ledger is deliberately a separate physical
-- name). `id` is client-supplied TEXT: the Prisma model uses
-- `@default(uuid())`, generated client-side, so the database carries no
-- default for the primary key.
--
-- State invariants from this migration onward (mirrored in the model
-- comment in schema-saas.prisma — ONE vocabulary, no synonyms):
--   * "kind" is "export" | "erase".
--   * "status" is exactly one of: pending, cancelled, confirmed, running,
--     completed, failed, complete, incomplete.
--   * An export row goes pending -> completed (the stream reached its end
--     line) or pending -> failed (the stream aborted; headers were already
--     sent, so the failure lives only in this row).
--   * An erase row goes pending -> cancelled | confirmed, then
--     running -> complete (EVERY step ok) or running -> incomplete (at
--     least one step failed) — never a partial reported as complete.
--   * "manifest" is the pre-delete purge manifest (ids, workspace ids and
--     names, storage keys, avatar paths) captured BEFORE the first delete so
--     a crashed erase can resume; it is reduced to counts on completion and
--     is NEVER projected into an export.
--   * "counts"/"steps"/"manifest" are nullable JSONB; "errorCode" carries a
--     FIXED code, never an upstream message or a value.

-- CreateTable
CREATE TABLE "tenant_privacy_ledger" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "actorUserId" TEXT,
    "counts" JSONB,
    "steps" JSONB,
    "manifest" JSONB,
    "coolOffEndsAt" TIMESTAMP(3),
    "confirmedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tenant_privacy_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tenant_privacy_ledger_organizationId_status_idx" ON "tenant_privacy_ledger"("organizationId", "status");

-- CreateIndex
CREATE INDEX "tenant_privacy_ledger_organizationId_kind_createdAt_idx" ON "tenant_privacy_ledger"("organizationId", "kind", "createdAt");
