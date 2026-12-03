// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { ArchivePageView } from "@/components/knowledge/archive-page-view";

export const Route = createFileRoute("/archives/$archiveId/pages/$slug")({
  head: () => pageMeta("routeMeta.wikiPage.title", "routeMeta.wikiPage.description"),
  component: ArchivePageRoute,
});

function ArchivePageRoute() {
  const { archiveId, slug } = Route.useParams();
  return <ArchivePageView archiveId={archiveId} slug={slug} />;
}
