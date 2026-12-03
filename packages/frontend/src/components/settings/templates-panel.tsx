// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";

import { TemplateForm, type TemplateFormValues } from "@/components/settings/template-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import type { SectorTemplate } from "@/lib/templates-normalize";
import { useMe } from "@/queries/use-auth";
import {
  useCreateTemplate,
  useDeleteTemplate,
  useTemplates,
  useUpdateTemplate,
  type CreateTemplateInput,
} from "@/queries/use-templates";

const ADMIN_PERMISSION = "admin:settings";
const PROMPT_PREVIEW = 80;

type FormTarget = SectorTemplate | "create" | null;

/**
 * The workspace-template catalog. Built-ins are the starting catalog and stay
 * read-only; custom rows can be created, edited and deleted. The server owns
 * the truth: every write invalidates the list and the page re-reads it, so an
 * unknown outcome is never told as a success or a failure.
 */
export function TemplatesPanel() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = (me.data?.permissions ?? []).includes(ADMIN_PERMISSION);
  const templatesQuery = useTemplates(isAdmin);
  const create = useCreateTemplate();
  const update = useUpdateTemplate();
  const remove = useDeleteTemplate();

  const [formTarget, setFormTarget] = useState<FormTarget>(null);
  const [formProblem, setFormProblem] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SectorTemplate | null>(null);
  const [deleteProblem, setDeleteProblem] = useState<string | null>(null);

  const entries = useMemo(() => templatesQuery.data, [templatesQuery.data]);

  const knownMessage = (error: unknown): string | null => {
    if (error instanceof ApiError) {
      if (error.status === 409) return t("settings.templates.slugTaken");
      if (error.status === 401 || error.status === 403) {
        return t("settings.templates.forbidden");
      }
      if (error.status === 404) return t("settings.templates.missing");
    }
    return null;
  };

  /**
   * The write may have landed before its reply was lost. Re-read the catalog
   * and await it: claiming "I re-read it" while the read is still failing is
   * exactly the lie this sentence exists to avoid.
   */
  const unknownOutcomeMessage = async (): Promise<string> => {
    const reread = await templatesQuery.refetch();
    return reread.isError
      ? t("settings.templates.unknownOutcomeNotReread")
      : t("settings.templates.unknownOutcome");
  };

  if (me.isLoading || (isAdmin && templatesQuery.isLoading)) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (me.isError) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.templates.sessionError")}</p>
        <Button type="button" size="sm" onClick={() => void me.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">{t("settings.adminOnly")}</p>;
  }

  if (templatesQuery.isError && entries === undefined) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.templates.loadError")}</p>
        <Button type="button" size="sm" onClick={() => void templatesQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  if (entries === undefined) {
    return (
      <div role="status" aria-label={t("common.loading")} className="space-y-2">
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  if (entries === null) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">{t("settings.templates.unreadable")}</p>
        <Button type="button" size="sm" onClick={() => void templatesQuery.refetch()}>
          {t("common.retry")}
        </Button>
      </div>
    );
  }

  const ordered = [...entries.templates].sort((a, b) => {
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const openForm = (target: FormTarget) => {
    setFormProblem(null);
    setFormTarget(target);
  };

  const closeForm = () => {
    setFormTarget(null);
    setFormProblem(null);
  };

  const submitForm = async (values: TemplateFormValues) => {
    setFormProblem(null);
    try {
      if (formTarget === "create") {
        const input: CreateTemplateInput = {
          slug: values.slug,
          name: values.name,
          systemPrompt: values.systemPrompt,
          skills: values.skills,
          persistToDisk: values.persistToDisk,
        };
        // Empty optional fields are omitted: the server stores them as null,
        // and inventing a value here would be ours, not its.
        if (values.description) input.description = values.description;
        if (values.icon) input.icon = values.icon;
        if (values.embeddingModel) input.embeddingModel = values.embeddingModel;
        await create.mutateAsync(input);
        toast.success(t("settings.templates.created"));
      } else if (formTarget) {
        // Empty optionals travel as null: that is how the server clears them.
        await update.mutateAsync({
          id: formTarget.id,
          data: {
            name: values.name,
            description: values.description || null,
            icon: values.icon || null,
            systemPrompt: values.systemPrompt,
            skills: values.skills,
            embeddingModel: values.embeddingModel || null,
          },
        });
        toast.success(t("settings.templates.updated"));
      }
      closeForm();
    } catch (error) {
      // The write may have landed; the hooks re-read the catalog. The form
      // stays open so the user can retry or cancel without losing the draft.
      const known = knownMessage(error);
      setFormProblem(known ?? (await unknownOutcomeMessage()));
    }
  };

  const pending = create.isPending || update.isPending;

  const confirmDelete = async () => {
    if (deleteTarget === null) return;
    setDeleteProblem(null);
    const id = deleteTarget.id;
    try {
      await remove.mutateAsync({ id });
      toast.success(t("settings.templates.deleted"));
      setDeleteTarget(null);
    } catch (error) {
      // The deletion may have landed before the reply was lost. Closing is
      // safe now: nothing is in flight. The sentence waits for the re-read.
      setDeleteTarget(null);
      const known = knownMessage(error);
      setDeleteProblem(known ?? (await unknownOutcomeMessage()));
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <p className="text-sm text-muted-foreground">{t("settings.templates.hint")}</p>
        <Button type="button" size="sm" onClick={() => openForm("create")}>
          <Plus className="mr-1 h-4 w-4" />
          {t("settings.templates.create")}
        </Button>
      </div>

      {ordered.length === 0 ? (
        entries.skipped > 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.templates.allUnreadable", { count: entries.skipped })}
          </p>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {t("settings.templates.empty")}
          </p>
        )
      ) : (
        <ul className="divide-y rounded-lg border">
          {ordered.map((template) => (
            <li key={template.id} className="flex items-start gap-3 px-4 py-3">
              <span aria-hidden className="text-lg">
                {template.icon ?? "📋"}
              </span>
              <div className="min-w-0 flex-1 space-y-1 break-words">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{template.name}</span>
                  <code className="break-all rounded bg-muted px-1.5 py-0.5 text-xs">
                    {template.slug}
                  </code>
                  <Badge>
                    {template.isBuiltIn
                      ? t("settings.templates.builtIn")
                      : t("settings.templates.custom")}
                  </Badge>
                </div>
                {template.description ? (
                  <p className="text-sm text-muted-foreground">{template.description}</p>
                ) : null}
                <p className="text-xs text-muted-foreground" title={template.systemPrompt}>
                  <span className="font-medium text-foreground/80">
                    {t("settings.templates.promptLabel")}:{" "}
                  </span>
                  {truncate(template.systemPrompt)}
                </p>
                {template.skills.length > 0 ? (
                  <SkillList
                    template={template}
                    moreLabel={(count) => t("settings.templates.moreSkills", { count })}
                  />
                ) : null}
              </div>
              <div className="ml-auto flex shrink-0 items-center gap-1">
                {template.isBuiltIn ? (
                  <span className="text-xs text-muted-foreground">
                    {t("settings.templates.readOnly")}
                  </span>
                ) : (
                  <>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("settings.templates.editAria", { name: template.name })}
                      onClick={() => openForm(template)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      aria-label={t("settings.templates.deleteAria", { name: template.name })}
                      onClick={() => {
                        setDeleteProblem(null);
                        setDeleteTarget(template);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {entries.skipped > 0 && ordered.length > 0 ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("settings.templates.skipped", { count: entries.skipped })}
        </p>
      ) : null}

      {deleteProblem ? (
        <p role="alert" className="text-sm text-destructive">
          {deleteProblem}
        </p>
      ) : null}

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          // An irreversible request in flight: Esc, the overlay and the X all
          // route here, and closing would read as a cancel.
          if (!next && remove.isPending) return;
          if (!next) setDeleteTarget(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="text-destructive">
              {t("settings.templates.deleteTitle")}
            </DialogTitle>
            <DialogDescription>
              {t("settings.templates.deleteBody", { name: deleteTarget?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={remove.isPending}
              onClick={() => setDeleteTarget(null)}
            >
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => void confirmDelete()}
            >
              {remove.isPending
                ? t("settings.templates.deleting")
                : t("settings.templates.deleteConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={formTarget !== null}
        onOpenChange={(next) => {
          if (!next && pending) return;
          if (!next) closeForm();
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-[720px] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {formTarget === "create"
                ? t("settings.templates.createTitle")
                : t("settings.templates.editTitle")}
            </DialogTitle>
            <DialogDescription>{t("settings.templates.hint")}</DialogDescription>
          </DialogHeader>
          {formTarget === null ? null : (
            <TemplateForm
              key={formTarget === "create" ? "create" : formTarget.id}
              initial={formTarget === "create" ? null : formTarget}
              pending={pending}
              problem={formProblem}
              onSubmit={(values) => void submitForm(values)}
              onCancel={closeForm}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function truncate(text: string): string {
  // Code points, not UTF-16 units: slicing a surrogate pair renders "".
  const characters = Array.from(text);
  return characters.length > PROMPT_PREVIEW
    ? `${characters.slice(0, PROMPT_PREVIEW).join("")}…`
    : text;
}

function SkillList({
  template,
  moreLabel,
}: {
  template: SectorTemplate;
  moreLabel: (count: number) => string;
}) {
  const visible = template.skills.slice(0, 3);
  const extra = template.skills.length - visible.length;
  return (
    <div className="flex flex-wrap gap-1">
      {visible.map((skill, index) => (
        <Badge key={`${skill}-${index}`}>{skill}</Badge>
      ))}
      {extra > 0 ? <Badge>{moreLabel(extra)}</Badge> : null}
    </div>
  );
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
      {children}
    </span>
  );
}
