// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { ArchiveDetailPage } from "@/components/knowledge/archive-detail-page";

export const Route = createFileRoute("/archives/$archiveId/")({
  head: () => pageMeta("routeMeta.archive.title", "routeMeta.archive.description"),
  component: ArchiveDetailIndexRoute,
});

function ArchiveDetailIndexRoute() {
  const { archiveId } = Route.useParams();
  return <ArchiveDetailPage archiveId={archiveId} />;
}
