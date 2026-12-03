// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { DocumentViewerPage } from "@/components/knowledge/document-viewer-page";
import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";

export const Route = createFileRoute("/documents_/$documentId")({
  head: () => pageMeta("routeMeta.document.title", "routeMeta.document.description"),
  component: DocumentDetailRoute,
});

function DocumentDetailRoute() {
  const { documentId } = Route.useParams();
  return (
    <KnowledgeGate section="documents">
      <DocumentViewerPage documentId={documentId} />
    </KnowledgeGate>
  );
}
