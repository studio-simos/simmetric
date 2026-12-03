// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { KnowledgeBasePage } from "@/components/knowledge/knowledge-base-page";
import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";

export const Route = createFileRoute("/knowledge-base")({
  head: () => pageMeta("routeMeta.wiki.title", "routeMeta.wiki.description"),
  component: KnowledgeBaseRoute,
});

function KnowledgeBaseRoute() {
  return (
    <KnowledgeGate section="knowledgeBase">
      <KnowledgeBasePage />
    </KnowledgeGate>
  );
}
