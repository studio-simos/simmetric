-- Phase 212 (WIDGET-05/06, D-05/D-06): the HTML booking lane.
-- Additive-only: one NEW org-scoped table + two nullable Widget columns.
-- No existing-row rewrites (MIGRATION_AUDIT all-additive check, WINDOWS #43).
--
-- html_snippets: the admin-curated snippet library (D-06) — org-scoped per
-- the 182 org-column doctrine (same default org id as widgets/
-- widget_workspaces). The widget editor references by id; the library stays
-- authoritative (reference, never copy).
CREATE TABLE "html_snippets" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    "name" TEXT NOT NULL,
    "html" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "html_snippets_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "html_snippets_organizationId_idx" ON "html_snippets"("organizationId");

ALTER TABLE "html_snippets" ADD CONSTRAINT "html_snippets_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "html_snippets" ADD CONSTRAINT "html_snippets_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Widget additive nullable columns: contactHtml (free operator HTML, stored
-- sanitized through the FREE profile at write) and snippetId (D-06 reference
-- into html_snippets — deliberately NO FK, mirrors archiveId: dangling
-- references degrade gracefully to contactHtml: null at payload time).
ALTER TABLE "widgets" ADD COLUMN "contactHtml" TEXT;

ALTER TABLE "widgets" ADD COLUMN "snippetId" TEXT;
