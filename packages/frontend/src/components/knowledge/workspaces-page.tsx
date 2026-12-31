// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { FolderKanban, Pencil, Plus, Settings2, Trash2, Users } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { PageHeader } from "@/components/layout/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import {
  breadcrumbLink,
  breadcrumbTargets,
  useBreadcrumbReachability,
} from "@/lib/breadcrumbs";
import { useMe } from "@/queries/use-auth";
import { useProjects } from "@/queries/use-projects";
import { useWorkspaces } from "@/queries/use-workspaces";
import type { Project, WorkspaceSummary } from "@/lib/workspace-types";
import { ProjectDeleteDialog } from "./project-delete-dialog";
import { ProjectRenameDialog } from "./project-rename-dialog";
import { WorkspaceAccessDialog } from "./workspace-access-dialog";
import { WorkspaceDeleteDialog } from "./workspace-delete-dialog";
import { WorkspaceRenameDialog } from "./workspace-rename-dialog";

export function WorkspacesPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const projectsQuery = useProjects();
  const workspacesQuery = useWorkspaces();
  const me = useMe();
  const reach = useBreadcrumbReachability();
  const [projectRename, setProjectRename] = useState<Project | null>(null);
  const [projectDelete, setProjectDelete] = useState<Project | null>(null);
  const [workspaceRename, setWorkspaceRename] = useState<WorkspaceSummary | null>(null);
  const [workspaceDelete, setWorkspaceDelete] = useState<WorkspaceSummary | null>(null);
  const [workspaceAccess, setWorkspaceAccess] = useState<WorkspaceSummary | null>(null);

  const permissions = me.data?.permissions ?? [];
  const canCreateProject = permissions.includes("project:create");
  const canCreateWorkspace = permissions.includes("workspace:create");
  const projects = projectsQuery.data ?? [];
  const workspaces = workspacesQuery.data ?? [];

  const loading = projectsQuery.isLoading || workspacesQuery.isLoading;
  const failed = projectsQuery.isError || workspacesQuery.isError;

  const workspaceCountFor = (projectId: string) =>
    workspaces.filter((workspace) => workspace.projectId === projectId).length;

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader actions={<PageActions />}>
        <PageBreadcrumbs
          items={[
            breadcrumbLink(breadcrumbTargets.wiki, t, reach),
            { label: t("knowledge.workspaces.title") },
          ]}
        />
      </PageHeader>

      <div className="mx-auto w-full max-w-5xl space-y-8 px-4 pt-4 pb-12">
        <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.subtitle")}</p>

        {loading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : failed ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.loadError")}</p>
            <Button
              type="button"
              onClick={() => {
                void projectsQuery.refetch();
                void workspacesQuery.refetch();
              }}
            >
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <>
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
                  {t("knowledge.workspaces.projects.title")}
                </h2>
                {canCreateProject ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void navigate({ to: "/workspaces/projects/new" })}
                  >
                    <Plus className="mr-2 h-4 w-4" />
                    {t("knowledge.workspaces.projects.new")}
                  </Button>
                ) : null}
              </div>

              {projects.length === 0 ? (
                <div className="rounded-xl border border-dashed p-6 text-center">
                  <p className="text-sm text-muted-foreground">
                    {t("knowledge.workspaces.projects.empty")}
                  </p>
                </div>
              ) : (
                <ul className="divide-y overflow-hidden rounded-xl border">
                  {projects.map((project) => (
                    <li key={project.id} className="flex items-start gap-3 px-4 py-3">
                      <FolderKanban
                        className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium">{project.name}</p>
                        {project.description ? (
                          <p className="text-xs text-muted-foreground">{project.description}</p>
                        ) : null}
                        <p className="text-xs text-muted-foreground">
                          {t("knowledge.workspaces.projects.workspaceCount", {
                            count: workspaceCountFor(project.id),
                          })}
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={t("knowledge.workspaces.actions.renameProject")}
                          onClick={() => setProjectRename(project)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          aria-label={t("knowledge.workspaces.actions.deleteProject")}
                          onClick={() => setProjectDelete(project)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
                  {t("knowledge.workspaces.list.title")}
                </h2>
                {canCreateWorkspace && projects.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void navigate({ to: "/workspaces/new" })}
                  >
                    <Plus className="mr-2 h-4 w-4" />
                    {t("knowledge.workspaces.list.new")}
                  </Button>
                ) : null}
              </div>

              {projects.length === 0 ? (
                <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                  {t("knowledge.workspaces.list.noProjects")}
                </p>
              ) : workspaces.length === 0 ? (
                <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                  {t("knowledge.workspaces.list.empty")}
                </p>
              ) : (
                <ul className="divide-y overflow-hidden rounded-xl border">
                  {workspaces.map((workspace) => (
                    <li key={workspace.id} className="px-4 py-3">
                      <p className="truncate font-medium">{workspace.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {t("knowledge.workspaces.list.project")}: {workspace.projectName ?? "—"}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t("knowledge.workspaces.list.chats", { count: workspace.chatsCount })}
                        {" · "}
                        {t("knowledge.workspaces.list.documents", {
                          count: workspace.documentsCount,
                        })}
                      </p>
                      <div className="mt-1 flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={t("knowledge.workspaces.config.open")}
                          onClick={() =>
                            void navigate({
                              to: "/workspaces/$workspaceId/edit",
                              params: { workspaceId: workspace.id },
                            })
                          }
                        >
                          <Settings2 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={t("knowledge.workspaces.access.button")}
                          onClick={() => setWorkspaceAccess(workspace)}
                        >
                          <Users className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7"
                          aria-label={t("knowledge.workspaces.actions.renameWorkspace")}
                          onClick={() => setWorkspaceRename(workspace)}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          aria-label={t("knowledge.workspaces.actions.deleteWorkspace")}
                          onClick={() => setWorkspaceDelete(workspace)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>

      {projectRename ? (
        <ProjectRenameDialog
          key={projectRename.id}
          project={projectRename}
          onClose={() => setProjectRename(null)}
        />
      ) : null}
      {projectDelete ? (
        <ProjectDeleteDialog
          key={projectDelete.id}
          project={projectDelete}
          onClose={() => setProjectDelete(null)}
        />
      ) : null}
      {workspaceRename ? (
        <WorkspaceRenameDialog
          key={workspaceRename.id}
          workspace={workspaceRename}
          onClose={() => setWorkspaceRename(null)}
        />
      ) : null}
      {workspaceDelete ? (
        <WorkspaceDeleteDialog
          key={workspaceDelete.id}
          workspace={workspaceDelete}
          onClose={() => setWorkspaceDelete(null)}
        />
      ) : null}
      {workspaceAccess ? (
        <WorkspaceAccessDialog
          key={workspaceAccess.id}
          workspace={workspaceAccess}
          onClose={() => setWorkspaceAccess(null)}
        />
      ) : null}
    </div>
  );
}
