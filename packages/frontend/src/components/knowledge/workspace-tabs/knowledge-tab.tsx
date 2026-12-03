// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { Label } from "@/components/ui/label";
import type { WorkspaceFormState } from "@/lib/workspace-form";
import type { SectorTemplate } from "@/lib/templates-normalize";
import { NativeSelect } from "@/components/ui/native-select";

/**
 * Which template the workspace starts from and which embedding model it uses.
 * The template only prefills the other tabs — the operator still sees and can
 * change every value it wrote.
 */
export function WorkspaceKnowledgeTab({
  form,
  patch,
  templates,
  templatesNote,
  embeddingModels,
  embeddingNote,
}: {
  form: WorkspaceFormState;
  patch: (partial: Partial<WorkspaceFormState>) => void;
  templates: SectorTemplate[];
  templatesNote: string | null;
  embeddingModels: Array<{ id: string; name: string }>;
  embeddingNote: string | null;
}) {
  const { t } = useTranslation();
  const selected = templates.find((template) => template.id === form.templateId) ?? null;

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="workspace-template">{t("knowledge.workspaces.config.template")}</Label>
        <NativeSelect
          id="workspace-template"
          value={form.templateId}
          onChange={(event) => patch({ templateId: event.target.value })}
          className="h-9 w-full rounded-md border px-2 text-sm"
        >
          <option value="">{t("knowledge.workspaces.config.templateNone")}</option>
          {templates.map((template) => (
            <option key={template.id} value={template.id}>
              {template.name}
              {template.constraints?.localLLMOnly
                ? ` — ${t("knowledge.workspaces.config.constraintLocalLLM")}`
                : ""}
              {template.constraints?.citationRequired
                ? ` — ${t("knowledge.workspaces.config.constraintCitations")}`
                : ""}
            </option>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">
          {templatesNote ?? t("knowledge.workspaces.config.templateHint")}
        </p>
        {selected ? (
          <p className="text-xs text-muted-foreground">
            {t("knowledge.workspaces.form.templateApplied")}
            {selected.embeddingModel
              ? ` ${t("knowledge.workspaces.form.recommendedModel", {
                  model: selected.embeddingModel,
                })}`
              : ""}
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <Label htmlFor="workspace-embedding">
          {t("knowledge.workspaces.config.embeddingModel")}
        </Label>
        <NativeSelect
          id="workspace-embedding"
          value={form.embeddingModel}
          onChange={(event) => patch({ embeddingModel: event.target.value })}
          className="h-9 w-full rounded-md border px-2 text-sm"
        >
          <option value="">{t("knowledge.workspaces.config.embeddingDefault")}</option>
          {embeddingModels.map((model) => (
            <option key={model.id} value={model.id}>
              {model.name}
            </option>
          ))}
        </NativeSelect>
        <p className="text-xs text-muted-foreground">
          {embeddingNote ?? t("knowledge.workspaces.form.embeddingHint")}
        </p>
      </div>
    </div>
  );
}
