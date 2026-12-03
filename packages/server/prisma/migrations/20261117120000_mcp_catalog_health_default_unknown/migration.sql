-- quick 261117-mcp-catalog (debug marketplace-dead-mcp-entries):
-- McpCatalogEntry.healthStatus was born "healthy" before anything probed it.
-- The scheduled health-check job only measures installed+enabled
-- MCPConnection rows, so a catalog entry nobody installed kept its default
-- forever and the marketplace presented an unmeasured row as a working server.
--
-- New rows now start "unknown" (the explicit never-measured state). Existing
-- rows are NOT rewritten here: the marketplace API maps
-- "lastHealthCheck IS NULL" to "unknown" at read time, so old rows stop
-- claiming health without a data migration.
--
-- Additive-only: exactly one ALTER COLUMN ... SET DEFAULT statement. No data
-- rewrite, no row/table removal, no truncation.

ALTER TABLE "mcp_catalog_entries" ALTER COLUMN "healthStatus" SET DEFAULT 'unknown';
