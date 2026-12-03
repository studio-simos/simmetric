// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SidebarTrigger } from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Skeleton } from "@/components/ui/skeleton";
import { useAutoLoadOnVisible } from "@/hooks/use-auto-load-on-visible";
import { useChats } from "@/queries/use-chats";
import { useProjects } from "@/queries/use-projects";
import { useWorkspaces } from "@/queries/use-workspaces";
import type { WorkspaceSummary } from "@/lib/workspace-types";

function WorkspaceChats({ workspace }: { workspace: WorkspaceSummary }) {
  const { t } = useTranslation();
  const chats = useChats(workspace.id);
  // The section grows under a fixed page, so the sentinel sits after the list
  // and pulls the next page as it scrolls into view. The button stays for
  // keyboards and as the progress label.
  const loadMoreRef = useAutoLoadOnVisible(
    () => void chats.fetchNextPage(),
    chats.hasNextPage && !chats.isFetchingNextPage,
  );

  return (
    <div className="space-y-2 pl-4">
      <h3 className="text-sm font-medium">{workspace.name}</h3>
      {chats.isLoading ? (
        <Skeleton className="h-10 w-full" />
      ) : chats.isError ? (
        <p className="text-xs text-muted-foreground">{t("chat.overview.loadError")}</p>
      ) : (chats.data ?? []).length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("chat.overview.emptyWorkspace")}</p>
      ) : (
        <ul className="divide-y overflow-hidden rounded-xl border">
          {(chats.data ?? []).map((chat) => (
            <li key={chat.id}>
              <Link
                to="/chat/$threadId"
                params={{ threadId: chat.id }}
                className="flex items-center gap-2 px-3 py-2 text-sm transition-colors hover:bg-accent"
              >
                <MessageSquare className="h-3.5 w-3.5 text-muted-foreground" />
                <span className="truncate">{chat.name}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {chats.hasNextPage ? (
        <Button
          ref={loadMoreRef}
          variant="ghost"
          size="sm"
          className="w-full"
          disabled={chats.isFetchingNextPage}
          onClick={() => void chats.fetchNextPage()}
        >
          {chats.isFetchingNextPage ? t("chat.loadingMoreChats") : t("chat.loadMoreChats")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Every conversation, grouped by project and then by workspace. The sidebar
 * shows one workspace at a time; this page is the cross-workspace view the
 * tools menu offers.
 */
export function ChatsOverviewPage() {
  const { t } = useTranslation();
  const projects = useProjects();
  const workspaces = useWorkspaces();

  const projectList = projects.data ?? [];
  const workspaceList = workspaces.data ?? [];
  const loading = projects.isLoading || workspaces.isLoading;
  const failed = projects.isError || workspaces.isError;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("chat.overview.title") }]} />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-4xl space-y-8 px-4 pb-12">
        <p className="text-sm text-muted-foreground">{t("chat.overview.subtitle")}</p>

        {loading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : failed ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("chat.overview.loadError")}</p>
            <button
              type="button"
              className="text-sm underline"
              onClick={() => {
                void projects.refetch();
                void workspaces.refetch();
              }}
            >
              {t("common.retry")}
            </button>
          </div>
        ) : projectList.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("chat.overview.empty")}</p>
        ) : (
          projectList.map((project) => {
            const projectWorkspaces = workspaceList.filter(
              (workspace) => workspace.projectId === project.id,
            );
            if (projectWorkspaces.length === 0) return null;
            return (
              <section key={project.id} className="space-y-3">
                <h2 className="text-sm font-medium tracking-wider text-muted-foreground uppercase">
                  {project.name}
                </h2>
                {projectWorkspaces.map((workspace) => (
                  <WorkspaceChats key={workspace.id} workspace={workspace} />
                ))}
              </section>
            );
          })
        )}
      </main>
    </div>
  );
}
