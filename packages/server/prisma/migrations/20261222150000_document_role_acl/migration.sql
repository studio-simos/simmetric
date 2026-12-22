-- Phase 278 (RBAC-04, D-01/D-02, 2026-12-22) — ADDITIVE: per-role document ACL
-- table + Document.aclMode marker. No backfill: existing documents keep the
-- default "workspace" mode and zero ACL rows. Statements: CREATE TABLE x1,
-- CREATE UNIQUE INDEX x1, CREATE INDEX x1, ALTER TABLE ADD COLUMN x1,
-- ALTER TABLE ADD CONSTRAINT x1. No DROP/TRUNCATE/DELETE.
CREATE TABLE "document_role_access" (
    "documentId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "document_role_access_documentId_role_key" ON "document_role_access"("documentId", "role");
CREATE INDEX "document_role_access_documentId_idx" ON "document_role_access"("documentId");

ALTER TABLE "documents" ADD COLUMN "aclMode" TEXT NOT NULL DEFAULT 'workspace';

ALTER TABLE "document_role_access" ADD CONSTRAINT "document_role_access_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
