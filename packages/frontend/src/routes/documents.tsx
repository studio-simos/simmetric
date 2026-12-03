// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";
import { DocumentsPage } from "@/components/knowledge/documents-page";

export const Route = createFileRoute("/documents")({
  head: () => pageMeta("routeMeta.documents.title", "routeMeta.documents.description"),
  component: DocumentsRoute,
});

function DocumentsRoute() {
  return (
    <KnowledgeGate section="documents">
      <DocumentsPage />
    </KnowledgeGate>
  );
}
