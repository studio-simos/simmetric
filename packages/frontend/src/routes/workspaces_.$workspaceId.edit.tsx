// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";
import { WorkspaceEditPage } from "@/components/knowledge/workspace-edit-page";

export const Route = createFileRoute("/workspaces_/$workspaceId/edit")({
  head: () => pageMeta("routeMeta.workspaceEdit.title", "routeMeta.workspaceEdit.description"),
  component: WorkspaceEditRoute,
});

function WorkspaceEditRoute() {
  const { workspaceId } = Route.useParams();
  return (
    <KnowledgeGate section="workspaces">
      <WorkspaceEditPage workspaceId={workspaceId} />
    </KnowledgeGate>
  );
}
