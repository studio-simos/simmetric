// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useQuery } from "@tanstack/react-query";

import { apiGet, type ApiError } from "@/lib/api";
import { queryKeys } from "@/lib/query-keys";
import { normalizeAgentSkills, type AgentSkill } from "@/lib/skill-normalize";

/**
 * The skill catalog. It changes only when an MCP server is connected or
 * disconnected, so it is cached longer than the workspace list.
 */
export function useAgentSkills(enabled = true) {
  return useQuery<AgentSkill[] | null, ApiError>({
    queryKey: queryKeys.agentSkills.all,
    queryFn: async () => normalizeAgentSkills(await apiGet<unknown>("/agent/skills")),
    enabled,
    staleTime: 5 * 60_000,
  });
}
