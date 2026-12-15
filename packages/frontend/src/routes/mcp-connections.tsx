// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute } from "@tanstack/react-router";
import { pageMeta } from "@/lib/page-meta";
import type { OauthReturn } from "@/lib/settings-panel-props";
import { parseOauthReturn } from "@/lib/settings-panel-props";

import { McpConnectionsPage } from "@/components/mcp/mcp-connections-page";

export const Route = createFileRoute("/mcp-connections")({
  validateSearch: (search: Record<string, unknown>): { oauth?: OauthReturn | undefined } => ({
    oauth: parseOauthReturn(search["oauth"]),
  }),
  head: () => pageMeta("routeMeta.mcpConnections.title", "routeMeta.mcpConnections.description"),
  component: McpConnectionsRoute,
});

function McpConnectionsRoute() {
  const { oauth } = Route.useSearch();
  const navigate = Route.useNavigate();

  const consumeOauth = () => {
    void navigate({
      search: (prev: Record<string, unknown>) => ({ ...prev, oauth: undefined }),
      replace: true,
    });
  };

  return <McpConnectionsPage oauth={oauth} onOauthConsumed={consumeOauth} />;
}
