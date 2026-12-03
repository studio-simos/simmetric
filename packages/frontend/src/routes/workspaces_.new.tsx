// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";
import { WorkspaceCreatePage } from "@/components/knowledge/workspace-create-page";

export const Route = createFileRoute("/workspaces_/new")({
  head: () => pageMeta("routeMeta.workspaceNew.title", "routeMeta.workspaceNew.description"),
  component: WorkspaceNewRoute,
});

function WorkspaceNewRoute() {
  return (
    <KnowledgeGate section="workspaces">
      <WorkspaceCreatePage />
    </KnowledgeGate>
  );
}
