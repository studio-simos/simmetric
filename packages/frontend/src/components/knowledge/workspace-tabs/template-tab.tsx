// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { TextField } from "@/components/ui/form-field";
import { Label } from "@/components/ui/label";
import type { WorkspaceFormState } from "@/lib/workspace-form";

/**
 * The optional second half of a create: save the configuration being built as
 * a reusable template. The workspace is created first — the template is a copy
 * of it, not a prerequisite.
 */
export function WorkspaceTemplateTab({
  form,
  patch,
}: {
  form: WorkspaceFormState;
  patch: (partial: Partial<WorkspaceFormState>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={form.saveAsTemplate}
          onChange={(event) => patch({ saveAsTemplate: event.target.checked })}
        />
        {t("knowledge.workspaces.config.saveAsTemplate")}
      </label>
      <p className="text-xs text-muted-foreground">
        {t("knowledge.workspaces.form.saveAsTemplateHint")}
      </p>

      {form.saveAsTemplate ? (
        <div className="space-y-2 rounded-xl border p-3">
          <TextField
            id="workspace-template-slug"
            label={t("knowledge.workspaces.config.templateSlug")}
            value={form.templateSlug}
            onChange={(value) => patch({ templateSlug: value })}
            placeholder={t("knowledge.workspaces.form.templateSlugPlaceholder")}
            hint={t("knowledge.workspaces.form.templateSlugHint")}
          />
          <TextField
            id="workspace-template-description"
            label={t("knowledge.workspaces.config.templateDescription")}
            value={form.templateDescription}
            onChange={(value) => patch({ templateDescription: value })}
          />
          <Label className="text-xs text-muted-foreground">
            {t("knowledge.workspaces.form.templateIncludes")}
          </Label>
        </div>
      ) : null}
    </div>
  );
}
