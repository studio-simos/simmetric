-- CORE-01 (Phase 244 D-07 handoff): composite index backing the plugin-owned DLP
-- history query, which filters (workspaceId, dlpScannedAt >= since) and orders by
-- (dlpScannedAt desc, id desc). Additive-only: CREATE INDEX, no DROP and no backfill.

-- CreateIndex
CREATE INDEX "documents_workspaceId_dlpScannedAt_idx" ON "documents"("workspaceId", "dlpScannedAt");
