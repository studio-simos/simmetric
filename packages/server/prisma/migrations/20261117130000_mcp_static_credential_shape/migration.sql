-- quick 261117-stu: non-secret injection shape for a static MCP credential.
-- Additive-only: four ADD COLUMN statements with defaults, no DROP/RENAME/type
-- change. The credential VALUE is never stored here — it lives encrypted in
-- mcp_connections."credentialsEncrypted"; these columns only record the header
-- name and value prefix used to inject it (and, on a catalog entry, how a
-- static entry's install credential is injected).

ALTER TABLE "mcp_catalog_entries" ADD COLUMN "authHeaderName" TEXT NOT NULL DEFAULT 'Authorization';
ALTER TABLE "mcp_catalog_entries" ADD COLUMN "authValuePrefix" TEXT NOT NULL DEFAULT 'Bearer ';
ALTER TABLE "mcp_connections" ADD COLUMN "authHeaderName" TEXT NOT NULL DEFAULT 'Authorization';
ALTER TABLE "mcp_connections" ADD COLUMN "authValuePrefix" TEXT NOT NULL DEFAULT 'Bearer ';
