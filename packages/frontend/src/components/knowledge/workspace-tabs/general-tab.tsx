// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TextAreaField, TextField } from "@/components/ui/form-field";
import { ApiError } from "@/lib/api";
import type { WorkspaceFormState } from "@/lib/workspace-form";
import type { Project } from "@/lib/workspace-types";
import { useCreateProject } from "@/queries/use-projects";
import { NativeSelect } from "@/components/ui/native-select";

const ICON_CHOICES = ["📋", "📚", "🗂️", "🧠", "🏗️", "⚖️", "🧪", "💼", "🛠️", "🌍", "🤖", "📊"];

/**
 * The icon field is parked, not rendered: create and edit show no icon
 * control, while the form state, the create/update payloads, the template
 * prefill and the i18n strings keep working unchanged. This flag is the single
 * place to flip to restore the field in its original position.
 */
const WORKSPACE_ICON_FIELD_ENABLED: boolean = false;

/** The parked workspace icon picker — restored by WORKSPACE_ICON_FIELD_ENABLED. */
function WorkspaceIconField({
  form,
  patch,
}: {
  form: WorkspaceFormState;
  patch: (partial: Partial<WorkspaceFormState>) => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="space-y-2">
      <Label htmlFor="workspace-icon">{t("knowledge.workspaces.config.icon")}</Label>
      <div className="flex flex-wrap gap-1.5">
        {ICON_CHOICES.map((icon) => (
          <button
            key={icon}
            type="button"
            aria-label={t("knowledge.workspaces.form.iconChoice", { icon })}
            aria-pressed={form.icon === icon}
            onClick={() => patch({ icon: form.icon === icon ? "" : icon })}
            className={`flex h-9 w-9 items-center justify-center rounded-lg border text-lg transition-colors ${
              form.icon === icon ? "border-ring bg-secondary" : "hover:bg-accent"
            }`}
          >
            {icon}
          </button>
        ))}
      </div>
      <Input
        id="workspace-icon"
        value={form.icon}
        maxLength={50}
        placeholder={t("knowledge.workspaces.form.iconPlaceholder")}
        onChange={(event) => patch({ icon: event.target.value })}
      />
    </div>
  );
}

/**
 * Project, name and instructions. In create mode the project can be created
 * inline — the old surface did the same, and sending the operator to another
 * screen mid-form is how half-filled workspaces get lost. The icon field is
 * parked behind WORKSPACE_ICON_FIELD_ENABLED.
 */
export function WorkspaceGeneralTab({
  mode,
  form,
  patch,
  projects,
  projectName,
}: {
  mode: "create" | "edit";
  form: WorkspaceFormState;
  patch: (partial: Partial<WorkspaceFormState>) => void;
  projects: Project[];
  /** The stored project name, shown read-only when editing. */
  projectName: string | null;
}) {
  const { t } = useTranslation();
  const createProject = useCreateProject();
  const [newProject, setNewProject] = useState(false);
  const [projectNameDraft, setProjectNameDraft] = useState("");
  const [projectDescription, setProjectDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  const submitProject = async () => {
    const name = projectNameDraft.trim();
    if (name.length === 0) return;
    setError(null);
    try {
      const created = await createProject.mutateAsync({
        name,
        description: projectDescription.trim(),
      });
      if (created) patch({ projectId: created.id });
      setNewProject(false);
      setProjectNameDraft("");
      setProjectDescription("");
      toast.success(t("knowledge.workspaces.form.projectCreated", { name }));
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? failure.message
          : t("knowledge.workspaces.form.projectFailed"),
      );
    }
  };

  return (
    <div className="space-y-4">
      {mode === "create" ? (
        <div className="space-y-2">
          <Label htmlFor="workspace-project">{t("knowledge.workspaces.list.project")}</Label>
          <div className="flex items-center gap-2">
            <NativeSelect
              id="workspace-project"
              value={form.projectId}
              onChange={(event) => patch({ projectId: event.target.value })}
              className="h-9 w-full rounded-md border px-2 text-sm"
            >
              {projects.length === 0 ? <option value="">—</option> : null}
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </NativeSelect>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setNewProject((open) => !open)}
            >
              <Plus className="h-4 w-4" /> {t("knowledge.workspaces.form.newProject")}
            </Button>
          </div>

          {newProject ? (
            <div className="space-y-2 rounded-xl border p-3">
              <Input
                aria-label={t("knowledge.workspaces.form.projectName")}
                placeholder={t("knowledge.workspaces.form.projectNamePlaceholder")}
                value={projectNameDraft}
                onChange={(event) => setProjectNameDraft(event.target.value)}
              />
              <Input
                aria-label={t("knowledge.workspaces.form.projectDescription")}
                placeholder={t("knowledge.workspaces.form.projectDescription")}
                value={projectDescription}
                onChange={(event) => setProjectDescription(event.target.value)}
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={projectNameDraft.trim().length === 0 || createProject.isPending}
                  onClick={() => void submitProject()}
                >
                  {createProject.isPending
                    ? t("common.loading")
                    : t("knowledge.workspaces.form.createProject")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setNewProject(false)}
                >
                  {t("common.cancel")}
                </Button>
              </div>
              {error ? <p className="text-xs text-destructive">{error}</p> : null}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="space-y-1">
          <Label>{t("knowledge.workspaces.list.project")}</Label>
          <p className="text-sm">{projectName ?? t("knowledge.workspaces.form.projectUnknown")}</p>
        </div>
      )}

      {mode === "create" ? (
        <TextField
          id="workspace-name"
          label={t("knowledge.workspaces.createWorkspace.name")}
          value={form.name}
          onChange={(value) => patch({ name: value })}
        />
      ) : (
        <div className="space-y-1">
          <Label>{t("knowledge.workspaces.createWorkspace.name")}</Label>
          <p className="text-sm">{form.name}</p>
          <p className="text-xs text-muted-foreground">
            {t("knowledge.workspaces.form.nameRenameHint")}
          </p>
        </div>
      )}

      {WORKSPACE_ICON_FIELD_ENABLED ? <WorkspaceIconField form={form} patch={patch} /> : null}

      <TextAreaField
        id="workspace-instructions"
        label={t("knowledge.workspaces.config.instructions")}
        value={form.instructions}
        onChange={(value) => patch({ instructions: value })}
        rows={3}
        hint={t("knowledge.workspaces.form.instructionsHint")}
      />
    </div>
  );
}
