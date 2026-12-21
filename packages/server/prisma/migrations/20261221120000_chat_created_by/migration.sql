-- Phase 274 (D-01, 2026-12-21) — ADDITIVE: nullable scalar creator id on chats.
-- Not a FK (consistent with Project.createdBy); legacy rows are filled by the
-- deterministic startup backfill (D-02) and unresolved rows stay NULL.
ALTER TABLE "chats" ADD COLUMN "createdBy" TEXT;
CREATE INDEX "chats_workspaceId_createdBy_idx" ON "chats"("workspaceId", "createdBy");
