-- Phase 293 (MCP-01 D-01, MCP-03 D-11): additive per-connection OAuth client
-- secret and honest catalog availability columns. Additive-only: three
-- ADD COLUMN statements, no backfill, no destructive DROP/TRUNCATE/DELETE.
-- Existing rows keep NULL for the secret and note columns and the
-- 'available' default for availabilityStatus.

-- AlterTable
ALTER TABLE "mcp_connections" ADD COLUMN "oauthClientSecretEncrypted" TEXT;

-- AlterTable
ALTER TABLE "mcp_catalog_entries" ADD COLUMN "availabilityStatus" TEXT NOT NULL DEFAULT 'available';

-- AlterTable
ALTER TABLE "mcp_catalog_entries" ADD COLUMN "availabilityNote" TEXT;
