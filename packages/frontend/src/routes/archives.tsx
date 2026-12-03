// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Outlet, createFileRoute } from "@tanstack/react-router";

import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";

/**
 * Layout of the archives area: the gate lives here, the list, the archive
 * detail and the page view render through the outlet.
 */
export const Route = createFileRoute("/archives")({
  component: ArchivesLayout,
});

function ArchivesLayout() {
  return (
    <KnowledgeGate section="knowledgeBase">
      <Outlet />
    </KnowledgeGate>
  );
}
