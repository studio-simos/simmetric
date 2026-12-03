// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";

import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";
import { ProjectCreatePage } from "@/components/knowledge/project-create-page";
import { pageMeta } from "@/lib/page-meta";

export const Route = createFileRoute("/workspaces_/projects_/new")({
  head: () => pageMeta("routeMeta.projectNew.title", "routeMeta.projectNew.description"),
  component: () => (
    <KnowledgeGate section="workspaces">
      <ProjectCreatePage />
    </KnowledgeGate>
  ),
});
