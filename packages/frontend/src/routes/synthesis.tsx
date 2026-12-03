// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Outlet, createFileRoute } from "@tanstack/react-router";

import { KnowledgeGate } from "@/components/knowledge/knowledge-gate";

/**
 * Layout of the synthesis area: the gate lives here, the dashboard and the
 * run detail render through the outlet. A page route that forgot the outlet
 * would make its children unreachable.
 */
export const Route = createFileRoute("/synthesis")({
  component: SynthesisLayout,
});

function SynthesisLayout() {
  return (
    <KnowledgeGate section="knowledgeBase">
      <Outlet />
    </KnowledgeGate>
  );
}
