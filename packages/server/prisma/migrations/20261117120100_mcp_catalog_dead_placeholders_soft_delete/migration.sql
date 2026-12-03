-- quick 261117-mcp-catalog (debug marketplace-dead-mcp-entries):
-- Retire the 12 hand-written placeholder catalog entries. Verified 2026-11-17:
-- 11 hostnames do not resolve (DNS NXDOMAIN) and mcp.postman.com/sse answers
-- HTTP 404. They shipped from BOTH seed paths (boot seedService +
-- prisma/seed.ts) and were the entries the marketplace presented as usable.
--
-- Soft delete (repo norm: McpCatalogEntry.deletedAt) so the listing/detail/
-- install routes stop surfacing them. The guarded UPDATE is idempotent
-- ("deletedAt" IS NULL) and additive-only: no row/table removal, no
-- truncation.
--
-- Keep an entry live when any installed connection still references it: the
-- NOT EXISTS guard leaves such rows visible so the admin can uninstall and
-- delete them explicitly (never hide a connection's catalog link).

UPDATE "mcp_catalog_entries" AS e
SET "deletedAt" = NOW()
WHERE e."id" IN (
  'b1e3f4a2-0001-4000-8000-000000000001',
  'b1e3f4a2-0002-4000-8000-000000000002',
  'b1e3f4a2-0003-4000-8000-000000000003',
  'b1e3f4a2-0004-4000-8000-000000000004',
  'b1e3f4a2-0005-4000-8000-000000000005',
  'b1e3f4a2-0006-4000-8000-000000000006',
  'b1e3f4a2-0007-4000-8000-000000000007',
  'b1e3f4a2-0008-4000-8000-000000000008',
  'b1e3f4a2-0009-4000-8000-000000000009',
  'b1e3f4a2-0010-4000-8000-000000000010',
  'b1e3f4a2-0011-4000-8000-000000000011',
  'b1e3f4a2-0012-4000-8000-000000000012'
)
  AND e."deletedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM "mcp_connections" AS c
    WHERE c."catalogEntryId" = e."id"
  );
