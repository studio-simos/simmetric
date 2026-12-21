// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";

import { SwitchRow, TextAreaField } from "@/components/ui/form-field";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AvailableModel } from "@/lib/available-models";
import { modelLocalityI18nKey, ollamaLocality } from "@/lib/model-locality";
import type { AgentSkill } from "@/lib/skill-normalize";
import {
  formatModelSelection,
  parseModelSelection,
  type WorkspaceFormState,
} from "@/lib/workspace-form";

/**
 * The instructions the agent answers with, the workspace model defaults and
 * the skills it may call. Skills arrive grouped by type exactly as the catalog
 * returns them; when the catalog could not be read the whole section is
 * disabled, so an empty list is never saved over skills that exist.
 */
export function WorkspaceAgentTab({
  form,
  patch,
  skills,
  skillsNote,
  skillsDisabled,
  models,
  modelsNote = null,
  modelsEmptyNote = null,
  agentDefaultsDisabled = false,
}: {
  form: WorkspaceFormState;
  patch: (partial: Partial<WorkspaceFormState>) => void;
  skills: AgentSkill[] | null;
  skillsNote: string | null;
  skillsDisabled: boolean;
  /**
   * Omitted on the create page: agent defaults exist only for a saved
   * workspace, so the section renders where a concrete workspace owns them.
   */
  models?: AvailableModel[];
  modelsNote?: string | null;
  modelsEmptyNote?: string | null;
  agentDefaultsDisabled?: boolean;
}) {
  const { t } = useTranslation();
  const groups = new Map<string, AgentSkill[]>();
  for (const skill of skills ?? []) {
    const list = groups.get(skill.type) ?? [];
    list.push(skill);
    groups.set(skill.type, list);
  }

  const toggle = (name: string) => {
    patch({
      skills: form.skills.includes(name)
        ? form.skills.filter((item) => item !== name)
        : [...form.skills, name],
    });
  };

  // A stored pin the models list no longer offers stays visible (and, unless
  // the operator changes it, is preserved on save) instead of silently
  // collapsing to "server default".
  const storedSelection = formatModelSelection(form.providerId, form.model);
  const modelOptions = models ?? [];
  const storedModelMissing =
    form.providerId.length > 0 &&
    form.model.length > 0 &&
    !modelOptions.some(
      (model) => model.providerId === form.providerId && model.name === form.model,
    );

  return (
    <div className="space-y-4">
      <TextAreaField
        id="workspace-system-prompt"
        label={t("knowledge.workspaces.config.systemPrompt")}
        value={form.systemPrompt}
        onChange={(value) => patch({ systemPrompt: value })}
        rows={5}
        hint={t("knowledge.workspaces.form.systemPromptHint")}
      />

      {models === undefined ? null : (
        <div className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor="workspace-default-model">
              {t("knowledge.workspaces.config.defaultModel")}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t("knowledge.workspaces.config.defaultModelHint")}
            </p>
            <NativeSelect
              id="workspace-default-model"
              className="h-9 w-full rounded-md border px-2 text-sm"
              disabled={agentDefaultsDisabled}
              value={storedSelection}
              onChange={(event) => {
                const parsed = parseModelSelection(event.target.value);
                patch({ providerId: parsed?.providerId ?? "", model: parsed?.model ?? "" });
              }}
            >
              <option value="">{t("knowledge.workspaces.config.defaultModelServer")}</option>
              {storedModelMissing ? (
                <option value={storedSelection}>
                  {t("knowledge.workspaces.config.defaultModelUnavailable", {
                    model: form.model,
                  })}
                </option>
              ) : null}
              {modelOptions.map((model) => {
                const locality = ollamaLocality(model);
                return (
                  <option
                    key={`${model.providerId}::${model.name}`}
                    value={formatModelSelection(model.providerId, model.name)}
                  >
                    {`${model.providerName} — ${model.displayName ?? model.name}${
                      locality === null ? "" : ` · ${t(modelLocalityI18nKey(locality))}`
                    }`}
                  </option>
                );
              })}
            </NativeSelect>
            {modelsNote ? (
              <p className="text-xs text-muted-foreground">{modelsNote}</p>
            ) : null}
            {modelsEmptyNote ? (
              <p className="text-xs text-muted-foreground">{modelsEmptyNote}</p>
            ) : null}
          </div>

          <SwitchRow
            id="workspace-plan-mode"
            label={t("knowledge.workspaces.config.planMode")}
            hint={t("knowledge.workspaces.config.planModeHint")}
            checked={form.planMode}
            disabled={agentDefaultsDisabled}
            onCheckedChange={(checked) => patch({ planMode: checked })}
          />
        </div>
      )}

      <fieldset disabled={skillsDisabled} className="space-y-2">
        <legend className="text-sm font-medium">{t("knowledge.workspaces.config.skills")}</legend>
        {skillsNote ? <p className="text-xs text-muted-foreground">{skillsNote}</p> : null}
        {skills !== null && skills.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t("knowledge.workspaces.config.skillsEmpty")}
          </p>
        ) : null}
        {[...groups.entries()].map(([type, list]) => (
          <div key={type} className="space-y-1 rounded-xl border p-3">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              {t(`knowledge.workspaces.config.skillType.${type}`, { defaultValue: type })}
            </p>
            {list.map((skill) => (
              <label key={skill.name} className="flex items-start gap-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={form.skills.includes(skill.name)}
                  onChange={() => toggle(skill.name)}
                />
                <span>
                  <span className="font-medium">{skill.displayName}</span>
                  <span className="block text-xs text-muted-foreground">{skill.description}</span>
                </span>
              </label>
            ))}
          </div>
        ))}
      </fieldset>
    </div>
  );
}
