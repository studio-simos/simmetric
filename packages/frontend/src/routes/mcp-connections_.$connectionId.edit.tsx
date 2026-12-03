// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";

import { McpConnectionFormPage } from "@/components/mcp/mcp-connection-form-page";

export const Route = createFileRoute("/mcp-connections_/$connectionId/edit")({
  head: () =>
    pageMeta("routeMeta.mcpConnectionEdit.title", "routeMeta.mcpConnectionEdit.description"),
  component: McpConnectionEditRoute,
});

function McpConnectionEditRoute() {
  const { connectionId } = Route.useParams();
  return <McpConnectionFormPage connectionId={connectionId} />;
}
