-- Phase 248 (CORE-02 / UNMASK-01): the DLP unmask history table — one row per
-- successful unmask (preview or chat arm). ADDITIVE ONLY.
--
-- Deliberately NO foreign key and NO cascade: the audit rows must outlive the
-- user, workspace and document they name (D-01), so every identifier is a plain
-- TEXT column. The row never carries a resolved value or `originalEncrypted`
-- (D-02); `actorUserId` is the only identity persisted (D-12).
--
-- Statements: CREATE TABLE ×1, CREATE INDEX ×2. No INSERT/UPDATE/DROP/TRUNCATE.

CREATE TABLE "dlp_unmask_events" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "actorUserId" TEXT NOT NULL,
    "chatId" TEXT,
    "surface" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "documentIds" TEXT[],
    "placeholders" TEXT[],
    "entityClasses" TEXT[],
    "distinctCount" INTEGER NOT NULL DEFAULT 0,
    "occurrences" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dlp_unmask_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "dlp_unmask_events_organizationId_createdAt_idx" ON "dlp_unmask_events"("organizationId", "createdAt");
CREATE INDEX "dlp_unmask_events_workspaceId_createdAt_idx" ON "dlp_unmask_events"("workspaceId", "createdAt");
