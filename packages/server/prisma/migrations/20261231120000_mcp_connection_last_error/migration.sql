-- Phase 290 (DIAG-02, D-08): additive sanitized last-error diagnostics on
-- MCPConnection. Additive: nullable columns only; no backfill; no
-- DROP/TRUNCATE/DELETE. Existing rows keep NULL until the next connect/test/
-- reconnect failure or successful connect.

-- AlterTable
ALTER TABLE "mcp_connections" ADD COLUMN "lastError" TEXT;
ALTER TABLE "mcp_connections" ADD COLUMN "lastErrorCode" TEXT;
ALTER TABLE "mcp_connections" ADD COLUMN "lastErrorAt" TIMESTAMP(3);
