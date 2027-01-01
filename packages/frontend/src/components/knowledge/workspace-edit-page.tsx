// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormPage } from "@/components/layout/form-page";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { ApiError } from "@/lib/api";
import { isSelectableModel } from "@/lib/available-models";
import {
  breadcrumbLink,
  breadcrumbTargets,
  useBreadcrumbReachability,
} from "@/lib/breadcrumbs";
import {
  buildAgentConfigBody,
  buildWorkspaceUpdateBody,
  formFromWorkspace,
  type WorkspaceFormState,
} from "@/lib/workspace-form";
import { useAgentSkills } from "@/queries/use-agent-skills";
import { useAvailableModels } from "@/queries/use-available-models";
import { useMe } from "@/queries/use-auth";
import { useDlpEvalResult } from "@/queries/use-dlp-docs";
import { useProviders } from "@/queries/use-providers";
import { useTemplates } from "@/queries/use-templates";
import {
  useAdminWorkspaceList,
  useUpdateAgentConfig,
  useUpdateWorkspace,
} from "@/queries/use-workspaces";
import { WorkspaceAgentTab } from "./workspace-tabs/agent-tab";
import { WorkspaceChatDataTab } from "./workspace-tabs/chat-data-tab";
import { WorkspaceConstraintsTab } from "./workspace-tabs/constraints-tab";
import { WorkspaceGeneralTab } from "./workspace-tabs/general-tab";
import { WorkspaceKnowledgeTab } from "./workspace-tabs/knowledge-tab";
import { WorkspaceSharingTab } from "./workspace-tabs/sharing-tab";

const TABS = ["generale", "conoscenza", "agente", "vincoli", "condivisione", "chat"] as const;
type Tab = (typeof TABS)[number];

/**
 * Edit an existing workspace. The agent configuration arrives as JSON strings:
 * when one of them could not be read, the skills and constraints are disabled
 * and **not sent**, because saving an empty list over values we could not see
 * would erase them.
 *
 * The list read distinguishes four states: loading, a failed request, a reply
 * that is not a list (`null`, unreadable), and an id the list does not contain.
 */
export function WorkspaceEditPage({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const listQuery = useAdminWorkspaceList();
  const update = useUpdateWorkspace();
  const templatesQuery = useTemplates();
  const skillsQuery = useAgentSkills();
  const providersQuery = useProviders();
  const dlpQuery = useDlpEvalResult();
  const availableModelsQuery = useAvailableModels();
  const updateAgentConfig = useUpdateAgentConfig();
  // Workspace rows carry no per-caller role, so the only client-side write
  // signal is the permission. An unresolved profile is NOT a denial — the
  // server's `requireWorkspaceWriteAccess` stays the authority (T-261116-KMY-05).
  const me = useMe();
  const reach = useBreadcrumbReachability();
  const canImport = me.isSuccess
    ? (me.data?.permissions ?? []).includes("workspace:write")
    : true;

  const workspace = listQuery.data?.workspaces.find((entry) => entry.id === workspaceId) ?? null;
  // A row the reply named but could not be read is not a missing workspace.
  const skipped = listQuery.data?.skipped ?? 0;
  const [form, setForm] = useState<WorkspaceFormState | null>(null);
  const [tab, setTab] = useState<Tab>("generale");
  const [error, setError] = useState<string | null>(null);

  // Seed the form once the row arrives; the entity key makes the reset happen
  // on the render that first has it, never a frame later from an effect.
  useKeyedReset(
    workspace?.id ?? "",
    () => {
      if (!workspace) return;
      setForm(formFromWorkspace(workspace));
      setTab("generale");
      setError(null);
    },
    { runOnMount: true },
  );

  const unreadable = workspace?.agentConfig?.unreadable === true;
  const skills = unreadable ? null : (skillsQuery.data ?? null);
  const skillsNote = unreadable
    ? t("knowledge.workspaces.config.skillsUnreadableSaved")
    : skillsQuery.isLoading
      ? t("knowledge.workspaces.config.skillsLoading")
      : skillsQuery.isError
        ? t("knowledge.workspaces.config.skillsError")
        : skillsQuery.data === null
          ? t("knowledge.workspaces.config.skillsUnreadable")
          : null;

  const selectableModels = useMemo(
    () => (availableModelsQuery.data ?? []).filter(isSelectableModel),
    [availableModelsQuery.data],
  );
  // A value that could not be read must not be written back: an unreadable
  // agent config or a failed models read disables both controls and skips the
  // agent-config PUT.
  const agentDefaultsDisabled =
    unreadable || (!availableModelsQuery.isSuccess && availableModelsQuery.data === undefined);
  const agentDefaultsNote = availableModelsQuery.isLoading
    ? t("knowledge.workspaces.config.defaultModelLoading")
    : availableModelsQuery.isError && availableModelsQuery.data === undefined
      ? t("knowledge.workspaces.config.defaultModelError")
      : null;
  const agentDefaultsEmptyNote = unreadable
    ? t("knowledge.workspaces.config.agentDefaultsUnreadable")
    : availableModelsQuery.data !== undefined && selectableModels.length === 0
      ? t("knowledge.workspaces.config.agentDefaultsEmpty")
      : null;

  const templates = templatesQuery.data?.templates ?? [];
  const embeddingModels = useMemo(
    () =>
      (providersQuery.data ?? []).flatMap((provider) =>
        (provider.models ?? [])
          .filter((model) => model.isEmbedding && model.isEnabled && model.isAvailable)
          .map((model) => ({ id: model.id, name: model.name })),
      ),
    [providersQuery.data],
  );

  const dlpPassed = dlpQuery.data?.passed === true;
  // The eval read is admin-only: a 403 is not "unreadable", it is a reason the
  // operator can act on (ask an administrator to run and verify it).
  const dlpAdminOnly =
    dlpQuery.isError && dlpQuery.error instanceof ApiError && dlpQuery.error.status === 403;
  const dlpBlocked = dlpQuery.isLoading
    ? t("knowledge.workspaces.form.dlpChecking")
    : dlpAdminOnly
      ? t("knowledge.workspaces.form.dlpAdminOnly")
      : dlpQuery.isError || dlpQuery.data === null
        ? t("knowledge.workspaces.form.dlpUnreadable")
        : t("knowledge.workspaces.form.dlpNotRun");

  const patch = (partial: Partial<WorkspaceFormState>) => {
    if (partial.templateId !== undefined && partial.templateId !== form?.templateId) {
      const template = templates.find((entry) => entry.id === partial.templateId);
      if (template) {
        setForm((current) =>
          current
            ? {
                ...current,
                ...partial,
                icon: template.icon ?? current.icon,
                systemPrompt: template.systemPrompt,
                skills: template.skills,
                constraints: template.constraints ?? current.constraints,
                parsingConfig: template.parsingConfig ?? current.parsingConfig,
                embeddingModel: template.embeddingModel ?? current.embeddingModel,
              }
            : current,
        );
        return;
      }
    }
    setForm((current) => (current ? { ...current, ...partial } : current));
  };

  const submit = async () => {
    if (!workspace || !form) return;
    setError(null);
    try {
      // The workspace PUT upserts the agent-config row, so the agent-config
      // PUT that follows always takes the update arm.
      await update.mutateAsync({
        id: workspace.id,
        ...buildWorkspaceUpdateBody(form, { agentReadable: !unreadable, includeDlp: true }),
      });
      if (!unreadable && availableModelsQuery.data !== undefined) {
        try {
          await updateAgentConfig.mutateAsync({
            workspaceId: workspace.id,
            body: buildAgentConfigBody(form),
          });
        } catch (failure) {
          // A refused agent-config write is surfaced and the page stays: a
          // half-saved workspace must not look like a completed save.
          setError(
            failure instanceof ApiError && failure.message
              ? failure.message
              : t("knowledge.workspaces.config.agentDefaultsError"),
          );
          return;
        }
      }
      toast.success(t("knowledge.workspaces.config.saved"));
      void navigate({ to: "/workspaces" });
    } catch (failure) {
      setError(failure instanceof ApiError ? failure.message : t("common.error"));
    }
  };

  let content: ReactNode;
  let footer: ReactNode = null;
  if (listQuery.isLoading) {
    content = (
      <div role="status" aria-label={t("common.loading")} className="space-y-3">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  } else if (listQuery.isError) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void listQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (listQuery.data === null) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void listQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (!workspace && skipped > 0) {
    // The id is absent, but the reply named rows it could not read: one of
    // them may be this workspace, so "not found" would be a guess.
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void listQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (!workspace || !form) {
    content = <p className="text-sm text-muted-foreground">{t("knowledge.workspaces.notFound")}</p>;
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
              mode="edit"
              form={form}
              patch={patch}
              projects={[]}
              projectName={workspace.projectName}
            />
          </TabsContent>
          <TabsContent value="conoscenza">
            <WorkspaceKnowledgeTab
              form={form}
              patch={patch}
              templates={templates}
              templatesNote={
                templatesQuery.isError ? t("knowledge.workspaces.form.templatesError") : null
              }
              embeddingModels={embeddingModels}
              embeddingNote={
                providersQuery.isError ? t("knowledge.workspaces.form.modelsError") : null
              }
            />
          </TabsContent>
          <TabsContent value="agente">
            <WorkspaceAgentTab
              form={form}
              patch={patch}
              skills={skills}
              skillsNote={skillsNote}
              skillsDisabled={skills === null}
              models={selectableModels}
              modelsNote={agentDefaultsNote}
              modelsEmptyNote={agentDefaultsEmptyNote}
              agentDefaultsDisabled={agentDefaultsDisabled}
            />
          </TabsContent>
          <TabsContent value="vincoli">
            <WorkspaceConstraintsTab form={form} patch={patch} />
          </TabsContent>
          <TabsContent value="condivisione">
            <WorkspaceSharingTab
              mode="edit"
              form={form}
              patch={patch}
              dlpPassed={dlpPassed}
              dlpBlocked={dlpBlocked}
            />
          </TabsContent>
          <TabsContent value="chat">
            <WorkspaceChatDataTab workspaceId={workspace.id} canImport={canImport} />
          </TabsContent>
        </Tabs>

        {error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </>
    );

    // The actions only exist where the form does: after a later read fails,
    // the error body must not sit above a Save button still bound to stale
    // values.
    footer = (
      <>
        <Button
          type="button"
          variant="secondary"
          onClick={() => void navigate({ to: "/workspaces" })}
        >
          {t("common.cancel")}
        </Button>
        <Button
          type="button"
          onClick={() => void submit()}
          disabled={update.isPending || updateAgentConfig.isPending}
        >
          {t("knowledge.workspaces.config.submit")}
        </Button>
      </>
    );
  }

  return (
    <FormPage
      items={[
        breadcrumbLink(breadcrumbTargets.wiki, t, reach),
        breadcrumbLink(breadcrumbTargets.workspaces, t, reach),
        { label: workspace?.name ?? t("knowledge.workspaces.config.title") },
      ]}
      title={t("knowledge.workspaces.config.title")}
      description={t("knowledge.workspaces.subtitle")}
      footer={footer}
    >
      {content}
    </FormPage>
  );
}
