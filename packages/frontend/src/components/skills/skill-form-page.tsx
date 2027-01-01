// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormPage } from "@/components/layout/form-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { useKeyedReset } from "@/hooks/use-keyed-reset";
import { ApiError } from "@/lib/api";
import { breadcrumbLink, breadcrumbTargets, useBreadcrumbReachability } from "@/lib/breadcrumbs";
import type { CustomSkillRow, SkillScope } from "@/lib/skill-row-normalize";
import { useMe } from "@/queries/use-auth";
import { useCreateSkill, useSkillCatalog, useUpdateSkill } from "@/queries/use-skills";
import { useWorkspaces } from "@/queries/use-workspaces";

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g;

/** The `{{param}}` names a template references, deduped and in order. */
function placeholdersOf(template: string): string[] {
  const names: string[] = [];
  for (const match of template.matchAll(PLACEHOLDER)) {
    const name = match[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

interface SkillFormState {
  slug: string;
  name: string;
  description: string;
  scope: SkillScope;
  workspaceId: string;
  template: string;
  params: Record<string, string>;
  schemaText: string;
}

function stateFromSkill(skill: CustomSkillRow | null, fallbackWorkspaceId: string): SkillFormState {
  return {
    slug: skill?.slug ?? "",
    name: skill?.name ?? "",
    description: skill?.description ?? "",
    scope: skill?.scope ?? "personal",
    workspaceId: skill?.workspaceId ?? fallbackWorkspaceId,
    template: skill?.template ?? "",
    params: skill?.defaultParams ?? {},
    schemaText: JSON.stringify(skill?.inputSchema ?? { properties: {}, required: [] }, null, 2),
  };
}

/**
 * Create and edit a skill. This used to be a dialog owned by the list page; the
 * fields, validation and submit bodies are unchanged, only the frame is a page.
 *
 * Edit reads the catalog and selects the row from `custom`: a skill the user
 * can merely see (or a missing `skill:write`) is not editable, so it lands on
 * the not-found state exactly as the list refuses to offer Edit there. A reply
 * that cannot be read (`null`) stays a separate state from a missing row.
 */
export function SkillFormPage({ skillId }: { skillId?: string }): ReactNode {
  const { t } = useTranslation();
  const reach = useBreadcrumbReachability();
  const navigate = useNavigate();
  const me = useMe();
  const isEdit = skillId !== undefined;
  const catalog = useSkillCatalog(isEdit);
  const workspacesQuery = useWorkspaces();
  const createSkill = useCreateSkill();
  const updateSkill = useUpdateSkill();

  const permissions = me.data?.permissions ?? [];
  const canCreate = permissions.includes("skill:create");
  const canWrite = permissions.includes("skill:write");

  const workspaces = workspacesQuery.data ?? [];
  const firstWorkspaceId = workspaces[0]?.id ?? "";
  const skill =
    isEdit && catalog.data !== undefined && catalog.data !== null
      ? (catalog.data.custom.find((entry) => entry.id === skillId) ?? null)
      : null;

  const [form, setForm] = useState<SkillFormState>(() => stateFromSkill(null, ""));
  const [error, setError] = useState<string | null>(null);
  const [limitReached, setLimitReached] = useState(false);

  // The entity key reseeds the form on the render that first has the row, never
  // a frame later from an effect. The workspace default follows the same rule
  // without overwriting a value the operator already chose.
  useKeyedReset(
    skill?.id ?? "",
    () => {
      setForm(stateFromSkill(skill, firstWorkspaceId));
      setError(null);
      setLimitReached(false);
    },
    { runOnMount: true },
  );
  useKeyedReset(
    firstWorkspaceId,
    () => {
      if (!firstWorkspaceId) return;
      setForm((current) =>
        current.workspaceId === "" ? { ...current, workspaceId: firstWorkspaceId } : current,
      );
    },
    { runOnMount: true },
  );

  const placeholders = useMemo(() => placeholdersOf(form.template), [form.template]);
  const pending = createSkill.isPending || updateSkill.isPending;

  const submit = async () => {
    setError(null);
    const trimmedSlug = form.slug.trim();
    if (!isEdit && !/^[a-z0-9-]+$/.test(trimmedSlug)) {
      setError(t("skills.form.slugInvalid"));
      return;
    }
    if (!form.name.trim() || !form.description.trim() || !form.template.trim()) {
      setError(t("skills.form.required"));
      return;
    }
    if (form.scope === "workspace" && !form.workspaceId) {
      setError(t("skills.form.workspaceRequired"));
      return;
    }
    let inputSchema: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(form.schemaText);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("not an object");
      }
      inputSchema = parsed as Record<string, unknown>;
    } catch {
      setError(t("skills.form.schemaInvalid"));
      return;
    }

    const draft = {
      slug: trimmedSlug,
      name: form.name.trim(),
      description: form.description.trim(),
      scope: form.scope,
      ...(form.scope === "workspace" ? { workspaceId: form.workspaceId } : {}),
      template: form.template,
      defaultParams: Object.fromEntries(
        Object.entries(form.params).filter(([key]) => placeholders.includes(key)),
      ),
      inputSchema,
    };

    try {
      if (skill) await updateSkill.mutateAsync({ id: skill.id, draft });
      else await createSkill.mutateAsync(draft);
      toast.success(t(skill ? "skills.form.saved" : "skills.form.created"));
      void navigate({ to: "/skills" });
    } catch (err) {
      if (err instanceof ApiError && err.status === 402) {
        setLimitReached(true);
        setError(t("skills.form.limit"));
        return;
      }
      setError(err instanceof ApiError ? err.message : t("common.error"));
    }
  };

  const loading = me.isLoading || (isEdit && catalog.isLoading);

  let content: ReactNode;
  let footer: ReactNode = null;

  if (loading) {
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
  } else if (isEdit && catalog.isError) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("skills.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void catalog.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (isEdit && catalog.data === null) {
    content = (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("skills.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void catalog.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (!isEdit && !canCreate) {
    content = <p className="text-sm text-muted-foreground">{t("common.forbidden")}</p>;
  } else if (isEdit && (!canWrite || !skill)) {
    content = (
      <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed p-6 text-center">
        <p className="text-sm text-muted-foreground">{t("skills.notFound")}</p>
        <Link to="/skills" className="text-sm font-medium text-primary hover:underline">
          {t("skills.backToList")}
        </Link>
      </div>
    );
  } else {
    content = (
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="skill-slug">{t("skills.form.slug")}</Label>
            <Input
              id="skill-slug"
              value={form.slug}
              disabled={isEdit}
              onChange={(event) => {
                const slug = event.target.value;
                setForm((current) => ({ ...current, slug }));
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="skill-name">{t("skills.form.name")}</Label>
            <Input
              id="skill-name"
              value={form.name}
              onChange={(event) => {
                const name = event.target.value;
                setForm((current) => ({ ...current, name }));
              }}
            />
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="skill-description">{t("skills.form.description")}</Label>
          <Input
            id="skill-description"
            value={form.description}
            onChange={(event) => {
              const description = event.target.value;
              setForm((current) => ({ ...current, description }));
            }}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="skill-scope">{t("skills.form.scope")}</Label>
            <NativeSelect
              id="skill-scope"
              value={form.scope}
              onChange={(event) => {
                const scope = event.target.value as SkillScope;
                setForm((current) => ({ ...current, scope }));
              }}
              className="h-9 w-full rounded-md border px-2 text-sm"
            >
              <option value="personal">{t("skills.scope.personal")}</option>
              <option value="workspace">{t("skills.scope.workspace")}</option>
              <option value="global">{t("skills.scope.global")}</option>
            </NativeSelect>
          </div>
          {form.scope === "workspace" ? (
            <div className="space-y-2">
              <Label htmlFor="skill-workspace">{t("skills.form.workspace")}</Label>
              <NativeSelect
                id="skill-workspace"
                value={form.workspaceId}
                onChange={(event) => {
                  const workspaceId = event.target.value;
                  setForm((current) => ({ ...current, workspaceId }));
                }}
                className="h-9 w-full rounded-md border px-2 text-sm"
              >
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
        </div>

        <div className="space-y-2">
          <Label htmlFor="skill-template">{t("skills.form.template")}</Label>
          <textarea
            id="skill-template"
            rows={6}
            value={form.template}
            onChange={(event) => {
              const template = event.target.value;
              setForm((current) => ({ ...current, template }));
            }}
            placeholder={t("skills.form.templatePlaceholder")}
            className="w-full rounded-xl border px-3 py-2 font-mono text-sm outline-none placeholder:text-muted-foreground focus:border-ring/60"
          />
        </div>

        {placeholders.length > 0 ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">{t("skills.form.params")}</legend>
            {placeholders.map((key) => (
              <div key={key} className="flex items-center gap-2">
                <span className="w-32 shrink-0 font-mono text-xs text-muted-foreground">{`{{${key}}}`}</span>
                <Input
                  aria-label={key}
                  value={form.params[key] ?? ""}
                  onChange={(event) => {
                    const value = event.target.value;
                    setForm((current) => ({
                      ...current,
                      params: { ...current.params, [key]: value },
                    }));
                  }}
                />
              </div>
            ))}
          </fieldset>
        ) : null}

        <div className="space-y-2">
          <Label htmlFor="skill-schema">{t("skills.form.schema")}</Label>
          <textarea
            id="skill-schema"
            rows={5}
            value={form.schemaText}
            onChange={(event) => {
              const schemaText = event.target.value;
              setForm((current) => ({ ...current, schemaText }));
            }}
            className="w-full rounded-xl border px-3 py-2 font-mono text-xs outline-none focus:border-ring/60"
          />
        </div>

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    );

    footer = (
      <>
        <Button type="button" variant="secondary" onClick={() => void navigate({ to: "/skills" })}>
          {t("common.cancel")}
        </Button>
        <Button type="button" onClick={() => void submit()} disabled={pending || limitReached}>
          {t(isEdit ? "skills.form.save" : "skills.form.create")}
        </Button>
      </>
    );
  }

  return (
    <FormPage
      items={[
        breadcrumbLink(breadcrumbTargets.skills, t, reach),
        {
          label: isEdit
            ? (skill?.name ?? t("skills.form.editTitle"))
            : t("skills.form.createTitle"),
        },
      ]}
      title={t(isEdit ? "skills.form.editTitle" : "skills.form.createTitle")}
      description={t("skills.form.subtitle")}
      footer={footer}
    >
      {content}
    </FormPage>
  );
}
