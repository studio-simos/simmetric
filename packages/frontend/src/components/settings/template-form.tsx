// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { SectorTemplate } from "@/lib/templates-normalize";

/** What the form hands back: cleaned strings, skills already split. */
export interface TemplateFormValues {
  slug: string;
  name: string;
  description: string;
  icon: string;
  systemPrompt: string;
  skills: string[];
  embeddingModel: string;
  persistToDisk: boolean;
}

const DEFAULT_SKILLS = ["rag_search", "workspace_memory"];

/**
 * The editable half of a template — the fields both the reference UI and the
 * server's `PUT` agree on. `parsingConfig` and `constraints` are neither shown
 * nor sent, so an update cannot rewrite them. The slug exists only at
 * creation: the server has no route to change it.
 */
export function TemplateForm({
  initial,
  pending,
  problem,
  onSubmit,
  onCancel,
}: {
  initial: SectorTemplate | null;
  pending: boolean;
  problem: string | null;
  onSubmit: (values: TemplateFormValues) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const isEdit = initial !== null;

  const [slug, setSlug] = useState(initial?.slug ?? "");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [icon, setIcon] = useState(initial?.icon ?? "");
  const [systemPrompt, setSystemPrompt] = useState(initial?.systemPrompt ?? "");
  const [skillsText, setSkillsText] = useState((initial?.skills ?? DEFAULT_SKILLS).join(", "));
  const [embeddingModel, setEmbeddingModel] = useState(initial?.embeddingModel ?? "");
  const [persistToDisk, setPersistToDisk] = useState(false);

  const canSubmit =
    name.trim().length > 0 &&
    systemPrompt.trim().length > 0 &&
    (isEdit || slug.trim().length > 0) &&
    !pending;

  const submit = () => {
    if (!canSubmit) return;
    onSubmit({
      slug: slug.trim(),
      name: name.trim(),
      description: description.trim(),
      icon: icon.trim(),
      systemPrompt: systemPrompt.trim(),
      skills: skillsText
        .split(",")
        .map((skill) => skill.trim())
        .filter((skill) => skill.length > 0),
      embeddingModel: embeddingModel.trim(),
      persistToDisk,
    });
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="template-name">{t("settings.templates.form.name")}</Label>
          <Input
            id="template-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={pending}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="template-slug">{t("settings.templates.form.slug")}</Label>
          <Input
            id="template-slug"
            value={slug}
            onChange={(event) => setSlug(event.target.value)}
            disabled={isEdit || pending}
          />
          {isEdit ? null : (
            <p className="text-xs text-muted-foreground">{t("settings.templates.form.slugHint")}</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="template-icon">{t("settings.templates.form.icon")}</Label>
          <Input
            id="template-icon"
            value={icon}
            onChange={(event) => setIcon(event.target.value)}
            disabled={pending}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="template-embedding">{t("settings.templates.form.embeddingModel")}</Label>
          <Input
            id="template-embedding"
            value={embeddingModel}
            onChange={(event) => setEmbeddingModel(event.target.value)}
            disabled={pending}
          />
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="template-description">{t("settings.templates.form.description")}</Label>
        <Input
          id="template-description"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          disabled={pending}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="template-system-prompt">{t("settings.templates.form.systemPrompt")}</Label>
        <Textarea
          id="template-system-prompt"
          rows={6}
          value={systemPrompt}
          onChange={(event) => setSystemPrompt(event.target.value)}
          disabled={pending}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="template-skills">{t("settings.templates.form.skills")}</Label>
        <Input
          id="template-skills"
          value={skillsText}
          onChange={(event) => setSkillsText(event.target.value)}
          disabled={pending}
        />
        <p className="text-xs text-muted-foreground">{t("settings.templates.form.skillsHint")}</p>
      </div>

      {isEdit ? null : (
        <div className="flex items-start gap-2">
          <Checkbox
            id="template-persist"
            checked={persistToDisk}
            disabled={pending}
            onCheckedChange={(value) => setPersistToDisk(value === true)}
          />
          <div className="grid gap-1 leading-none">
            <Label htmlFor="template-persist" className="cursor-pointer">
              {t("settings.templates.form.persistToDisk")}
            </Label>
            <p className="text-xs text-muted-foreground">
              {t("settings.templates.form.persistToDiskHint")}
            </p>
          </div>
        </div>
      )}

      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button type="button" size="sm" disabled={!canSubmit} onClick={submit}>
          {pending
            ? t("settings.templates.saving")
            : isEdit
              ? t("common.save")
              : t("settings.templates.createConfirm")}
        </Button>
      </DialogFooter>
    </div>
  );
}
