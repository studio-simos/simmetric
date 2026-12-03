// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";
import { WorkspacesPage } from "@/components/knowledge/workspaces-page";

export const Route = createFileRoute("/workspaces")({
  head: () => pageMeta("routeMeta.workspaces.title", "routeMeta.workspaces.description"),
  component: WorkspacesRoute,
});

function WorkspacesRoute() {
  return (
    <KnowledgeGate section="workspaces">
      <WorkspacesPage />
    </KnowledgeGate>
  );
}
