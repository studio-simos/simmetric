// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormPage } from "@/components/layout/form-page";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { ApiError } from "@/lib/api";
import {
  breadcrumbLink,
  breadcrumbTargets,
  useBreadcrumbReachability,
} from "@/lib/breadcrumbs";
import {
  EMPTY_WORKSPACE_FORM,
  buildTemplateBody,
  buildWorkspaceCreateBody,
  workspaceFormProblem,
  type WorkspaceFormState,
} from "@/lib/workspace-form";
import type { SectorTemplate } from "@/lib/templates-normalize";
import { useMe } from "@/queries/use-auth";
import { useAgentSkills } from "@/queries/use-agent-skills";
import { useProjects } from "@/queries/use-projects";
import { useProviders } from "@/queries/use-providers";
import { useCreateTemplate, useTemplates } from "@/queries/use-templates";
import { useCreateWorkspace } from "@/queries/use-workspaces";
import { WorkspaceAgentTab } from "./workspace-tabs/agent-tab";
import { WorkspaceConstraintsTab } from "./workspace-tabs/constraints-tab";
import { WorkspaceGeneralTab } from "./workspace-tabs/general-tab";
import { WorkspaceKnowledgeTab } from "./workspace-tabs/knowledge-tab";
import { WorkspaceSharingTab } from "./workspace-tabs/sharing-tab";
import { WorkspaceTemplateTab } from "./workspace-tabs/template-tab";

const TABS = ["generale", "conoscenza", "agente", "vincoli", "condivisione", "template"] as const;
type Tab = (typeof TABS)[number];

/**
 * Create a workspace. The form is split the way the configuration is: the
 * project and identity, what the workspace knows, what its agent may do, the
 * answer constraints, sharing, and the optional template.
 *
 * This used to be a dialog owned by the list page; the form state, validation
 * and submit logic are unchanged, only the frame is a page of its own.
 */
export function WorkspaceCreatePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const reach = useBreadcrumbReachability();
  const projectsQuery = useProjects();
  const createWorkspace = useCreateWorkspace();
  const createTemplate = useCreateTemplate();

  const canCreate = (me.data?.permissions ?? []).includes("workspace:create");
  const projects = projectsQuery.data ?? [];
  const firstProjectId = projects[0]?.id;
  const ready = canCreate && projects.length > 0;

  const templatesQuery = useTemplates(ready);
  const skillsQuery = useAgentSkills(ready);
  const providersQuery = useProviders(ready);

  const [form, setForm] = useState<WorkspaceFormState>(EMPTY_WORKSPACE_FORM);
  const [tab, setTab] = useState<Tab>("generale");
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<ReturnType<typeof workspaceFormProblem>>(null);

  // The dialog preselected the first project when it opened; the page arrives
  // before the projects did, so the same default lands when they are in. A
  // keyed reset seeds it during the render that first has a project, without a
  // cascading effect pass; a choice the operator already made is kept.
  useKeyedReset(
    firstProjectId ?? "",
    () => {
      if (!firstProjectId) return;
      setForm((current) =>
        current.projectId === "" ? { ...current, projectId: firstProjectId } : current,
      );
    },
    { runOnMount: true },
  );

  const templates: SectorTemplate[] = templatesQuery.data?.templates ?? [];
  const skills = skillsQuery.data ?? null;
  const skillsNote = skillsQuery.isLoading
    ? t("knowledge.workspaces.config.skillsLoading")
    : skillsQuery.isError
      ? t("knowledge.workspaces.config.skillsError")
      : skillsQuery.data === null
        ? t("knowledge.workspaces.config.skillsUnreadable")
        : null;
  const templatesNote = templatesQuery.isError
    ? t("knowledge.workspaces.form.templatesError")
    : null;
  const embeddingNote = providersQuery.isError ? t("knowledge.workspaces.form.modelsError") : null;

  const embeddingModels = useMemo(
    () =>
      (providersQuery.data ?? []).flatMap((provider) =>
        (provider.models ?? [])
          .filter((model) => model.isEmbedding && model.isEnabled && model.isAvailable)
          .map((model) => ({ id: model.id, name: model.name })),
      ),
    [providersQuery.data],
  );

  const patch = (partial: Partial<WorkspaceFormState>) => {
    // Selecting a template prefills the configuration it carries; the operator
    // can still change every value afterwards.
    if (partial.templateId !== undefined && partial.templateId !== form.templateId) {
      const template = templates.find((entry) => entry.id === partial.templateId);
      if (template) {
        setForm((current) => ({
          ...current,
          ...partial,
          icon: template.icon ?? current.icon,
          systemPrompt: template.systemPrompt,
          skills: template.skills,
          constraints: template.constraints ?? current.constraints,
          parsingConfig: template.parsingConfig ?? current.parsingConfig,
          embeddingModel: template.embeddingModel ?? current.embeddingModel,
        }));
        return;
      }
    }
    setForm((current) => ({ ...current, ...partial }));
  };

  const submit = async () => {
    const blocking = workspaceFormProblem(form, "create");
    setProblem(blocking);
    setError(null);
    if (blocking === "name") {
      setTab("generale");
      return;
    }
    if (blocking === "project") {
      setTab("generale");
      return;
    }
    if (blocking === "templateSlug") {
      setTab("template");
      return;
    }
    try {
      await createWorkspace.mutateAsync(
        buildWorkspaceCreateBody(form, { skillsReadable: skills !== null }),
      );
      toast.success(t("knowledge.workspaces.createWorkspace.success"));

      const templateBody = buildTemplateBody(form);
      if (templateBody) {
        try {
          await createTemplate.mutateAsync(templateBody);
        } catch {
          // The workspace exists; the template did not. Two different facts.
          toast.error(t("knowledge.workspaces.config.templateFailed"));
        }
      }
      void navigate({ to: "/workspaces" });
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : t("common.error"));
    }
  };

  const problemText =
    problem === "name"
      ? t("knowledge.workspaces.form.nameRequired")
      : problem === "project"
        ? t("knowledge.workspaces.form.projectRequired")
        : problem === "templateSlug"
          ? t("knowledge.workspaces.form.templateSlugRequired")
          : null;

  const footer = (
    <>
      <Button
        type="button"
        variant="secondary"
        onClick={() => void navigate({ to: "/workspaces" })}
      >
        {t("common.cancel")}
      </Button>
      {ready ? (
        <Button type="button" onClick={() => void submit()} disabled={createWorkspace.isPending}>
          <Plus className="mr-2 h-4 w-4" />
          {t("knowledge.workspaces.createWorkspace.submit")}
        </Button>
      ) : null}
    </>
  );

  let content: ReactNode;
  if (me.isLoading || projectsQuery.isLoading) {
    content = (
      <div role="status" aria-label={t("common.loading")} className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  } else if (me.isError) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("common.error")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (!canCreate) {
    content = <p className="text-sm text-muted-foreground">{t("common.forbidden")}</p>;
  } else if (projectsQuery.isError) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void projectsQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (projects.length === 0) {
    content = (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-6 text-center">
        <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.list.noProjects")}</p>
        <Link to="/workspaces" className="text-sm font-medium text-primary hover:underline">
          {t("knowledge.workspaces.projects.new")}
        </Link>
      </div>
    );
  } else {
    content = (
      <>
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
          <TabsList className="mb-3 flex h-auto flex-wrap justify-start">
            {TABS.map((entry) => (
              <TabsTrigger key={entry} value={entry}>
                {t(`knowledge.workspaces.form.tab.${entry}`)}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="generale">
            <WorkspaceGeneralTab
              mode="create"
              form={form}
              patch={patch}
              projects={projects}
              projectName={null}
            />
          </TabsContent>
          <TabsContent value="conoscenza">
            <WorkspaceKnowledgeTab
              form={form}
              patch={patch}
              templates={templates}
              templatesNote={templatesNote}
              embeddingModels={embeddingModels}
              embeddingNote={embeddingNote}
            />
          </TabsContent>
          <TabsContent value="agente">
            <WorkspaceAgentTab
              form={form}
              patch={patch}
              skills={skills}
              skillsNote={skillsNote}
              skillsDisabled={skills === null}
            />
          </TabsContent>
          <TabsContent value="vincoli">
            <WorkspaceConstraintsTab form={form} patch={patch} />
          </TabsContent>
          <TabsContent value="condivisione">
            <WorkspaceSharingTab
              mode="create"
              form={form}
              patch={patch}
              dlpPassed={false}
              dlpBlocked={null}
            />
          </TabsContent>
          <TabsContent value="template">
            <WorkspaceTemplateTab form={form} patch={patch} />
          </TabsContent>
        </Tabs>

        {problemText ? <p className="mt-2 text-sm text-destructive">{problemText}</p> : null}
        {error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </>
    );
  }

  return (
    <FormPage
      items={[
        breadcrumbLink(breadcrumbTargets.wiki, t, reach),
        breadcrumbLink(breadcrumbTargets.workspaces, t, reach),
        { label: t("knowledge.workspaces.createWorkspace.title") },
      ]}
      title={t("knowledge.workspaces.createWorkspace.title")}
      description={t("knowledge.workspaces.createWorkspace.description")}
      footer={footer}
    >
      {content}
    </FormPage>
  );
}
