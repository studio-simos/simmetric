// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { UseQueryResult } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import type { ApiError } from "@/lib/api";
import type { McpConnectionListRead } from "@/lib/mcp-normalize";
import type { McpLiveStatus } from "@/lib/mcp-types";
import { cn } from "@/lib/utils";

/** The UI-SPEC section-title recipe: 11px/600 uppercase muted. */
const HEADING_CLASS = "text-[11px] font-semibold uppercase tracking-wide text-muted-foreground";

/** The UI-SPEC status-dot table — accent is reserved for `connected`. */
const DOT_CLASS: Record<McpLiveStatus, string> = {
  connected: "bg-brand",
  connecting: "bg-brand/50 animate-pulse motion-reduce:animate-none",
  disconnected: "bg-muted-foreground/50",
  error: "bg-destructive",
};

interface ConsoleSkillsMcpSectionProps {
  /** `admin:settings` — the client mirror of the server's `isAdmin`. */
  canManageMcp: boolean;
  mcp: UseQueryResult<McpConnectionListRead | null, ApiError>;
  workspaceId: string | null;
  projectId: string | null;
}

/**
 * The Console's Skill & MCP body. The five built-in skills are a static
 * reference (D-04) — the server registry knows seven, but `memory_search` and
 * `web_search` stay out for parity with the historical list. Nothing here
 * invokes a skill: the `/` palette stays the only invocation point.
 *
 * The MCP block is **absent** for a caller without `admin:settings` (D-12) —
 * not disabled, not a placeholder — and renders nothing while `useMe()` is
 * unresolved, so there is no skeleton flash. Rows are built from `name`,
 * `liveStatus` and `toolCount` only; `url`, `headers`, `transportType` and
 * `authType` never reach the DOM (T-246-02).
 */
export function ConsoleSkillsMcpSection({
  canManageMcp,
  mcp,
  workspaceId,
  projectId,
}: ConsoleSkillsMcpSectionProps) {
  const { t } = useTranslation();

  // Every key is a literal at the call site: a template built from the slug
  // would be invisible to the i18n usage gate.
  const builtInSkills = [
    {
      slug: "rag_search",
      name: t("chat.console.skills.rag_search.name"),
      description: t("chat.console.skills.rag_search.description"),
    },
    {
      slug: "workspace_memory",
      name: t("chat.console.skills.workspace_memory.name"),
      description: t("chat.console.skills.workspace_memory.description"),
    },
    {
      slug: "wiki_query",
      name: t("chat.console.skills.wiki_query.name"),
      description: t("chat.console.skills.wiki_query.description"),
    },
    {
      slug: "wiki_write",
      name: t("chat.console.skills.wiki_write.name"),
      description: t("chat.console.skills.wiki_write.description"),
    },
    {
      slug: "document_temp_process",
      name: t("chat.console.skills.document_temp_process.name"),
      description: t("chat.console.skills.document_temp_process.description"),
    },
  ];

  const body = (() => {
    // The MCP read is enabled only with a workspace; when it is disabled
    // (`data` undefined, `isLoading` false) a skeleton would never settle.
    if (workspaceId === null) {
      return <p className="text-sm text-muted-foreground">{t("chat.console.noWorkspace")}</p>;
    }

    if (mcp.isLoading) {
      return (
        <div role="status" aria-busy="true" className="space-y-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      );
    }

    if (mcp.isError) {
      return (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">{t("chat.console.mcp.loadError")}</p>
          <Button type="button" size="sm" variant="ghost" onClick={() => void mcp.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    // `null` is "I could not read the reply", never "there are none".
    if (mcp.data === null) {
      return (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-muted-foreground">{t("chat.console.mcp.unreadable")}</p>
          <Button type="button" size="sm" variant="ghost" onClick={() => void mcp.refetch()}>
            {t("common.retry")}
          </Button>
        </div>
      );
    }

    if (mcp.data === undefined) {
      return (
        <div role="status" aria-busy="true" className="space-y-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      );
    }

    // Old-console parity: a connection is in scope by workspace or by project;
    // a global one (both null) belongs to no scope and is excluded.
    const connections = mcp.data.connections.filter(
      (connection) =>
        (connection.workspaceId !== null && connection.workspaceId === workspaceId) ||
        (connection.projectId !== null && connection.projectId === projectId),
    );

    if (connections.length === 0) {
      // A non-zero `skipped` means the reply named connections but every one
      // failed normalization: "unreadable" is not "there are none in scope".
      if (mcp.data.skipped > 0) {
        return (
          <div className="flex flex-col items-start gap-2">
            <p className="text-sm text-muted-foreground">{t("chat.console.mcp.unreadable")}</p>
            <Button type="button" size="sm" variant="ghost" onClick={() => void mcp.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        );
      }
      return <p className="text-sm text-muted-foreground">{t("chat.console.mcp.empty")}</p>;
    }

    return (
      <ul>
        {connections.map((connection) => (
          <li
            key={connection.id}
            title={connection.lastError ?? connection.name}
            className="flex items-center gap-2 py-1.5"
          >
            <span
              aria-hidden="true"
              className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASS[connection.liveStatus])}
            />
            <span className="sr-only">{t(`settings.mcp.status.${connection.liveStatus}`)}</span>
            <span className="min-w-0 flex-1 truncate text-xs font-semibold">
              {connection.name}
            </span>
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {t("settings.mcp.toolCount", { count: connection.toolCount })}
            </span>
          </li>
        ))}
      </ul>
    );
  })();

  return (
    <div>
      <p className={cn(HEADING_CLASS, "pt-3 mb-1")}>{t("chat.console.skills.title")}</p>
      <ul>
        {builtInSkills.map((skill) => (
          <li key={skill.slug} className="flex items-start gap-2 py-1.5">
            <span
              aria-hidden="true"
              className="mt-1 size-1 shrink-0 rounded-full bg-muted-foreground/40"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-xs font-semibold" title={skill.name}>
                {skill.name}
              </span>
              <span
                className="block truncate text-[11px] text-muted-foreground"
                title={skill.description}
              >
                {skill.description}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {canManageMcp ? (
        <>
          <Separator className="my-2" />
          <p className={cn(HEADING_CLASS, "mb-1")}>{t("chat.console.mcp.title")}</p>
          {body}
        </>
      ) : null}
    </div>
  );
}
