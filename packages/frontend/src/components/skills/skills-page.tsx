// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { ApiError } from "@/lib/api";
import type { CustomSkillRow } from "@/lib/skill-row-normalize";
import { useMe } from "@/queries/use-auth";
import { useSkillCatalog, useDeleteSkill } from "@/queries/use-skills";

function scopeLabel(scope: CustomSkillRow["scope"], t: (key: string) => string): string {
  if (scope === "workspace") return t("skills.scope.workspace");
  if (scope === "global") return t("skills.scope.global");
  return t("skills.scope.personal");
}

export function SkillsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const catalog = useSkillCatalog();
  const deleteSkill = useDeleteSkill();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const permissions = me.data?.permissions ?? [];
  const canCreate = permissions.includes("skill:create");
  const canWrite = permissions.includes("skill:write");
  const canDelete = permissions.includes("skill:delete");

  const openCreate = () => {
    setProblem(null);
    void navigate({ to: "/skills/new" });
  };
  const openEdit = (skill: CustomSkillRow) => {
    setProblem(null);
    void navigate({ to: "/skills/$skillId/edit", params: { skillId: skill.id } });
  };

  const remove = async (skill: CustomSkillRow) => {
    if (confirming !== skill.id) {
      setConfirming(skill.id);
      return;
    }
    setProblem(null);
    try {
      await deleteSkill.mutateAsync(skill.id);
      setConfirming(null);
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : t("common.error"));
    }
  };

  const renderRow = (skill: CustomSkillRow, own: boolean) => (
    <li key={skill.id} className="flex items-start gap-3 px-4 py-3">
      <Sparkles className="mt-0.5 h-4 w-4 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{skill.name}</p>
        <p className="text-xs text-muted-foreground">
          /{skill.slug} · {scopeLabel(skill.scope, t)}
          {skill.isEnabled ? "" : ` · ${t("skills.disabled")}`}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{skill.description}</p>
      </div>
      <div className="flex items-center gap-1">
        {own && canWrite ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => openEdit(skill)}>
            {t("skills.edit")}
          </Button>
        ) : null}
        {own && canDelete ? (
          <Button
            type="button"
            variant={confirming === skill.id ? "destructive" : "ghost"}
            size="sm"
            onClick={() => void remove(skill)}
          >
            <Trash2 className="mr-1 h-3.5 w-3.5" />
            {confirming === skill.id ? t("skills.confirmDelete") : t("skills.delete")}
          </Button>
        ) : null}
      </div>
    </li>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("skills.title") }]} />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-4xl space-y-8 px-4 pb-12">
        <p className="text-sm text-muted-foreground">{t("skills.subtitle")}</p>

        {catalog.isLoading ? (
          <div role="status" aria-label={t("common.loading")} className="space-y-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : catalog.isError ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("skills.loadError")}</p>
            <Button type="button" onClick={() => void catalog.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : catalog.data == null ? (
          <div className="flex flex-col items-center gap-3 py-10 text-center">
            <p className="text-sm text-muted-foreground">{t("skills.unreadable")}</p>
            <Button type="button" onClick={() => void catalog.refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : (
          <>
            <section className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-sm font-medium tracking-wider text-muted-foreground uppercase">
                  {t("skills.custom.title")}
                </h2>
                {canCreate ? (
                  <Button type="button" size="sm" onClick={openCreate}>
                    <Plus className="mr-2 h-4 w-4" />
                    {t("skills.custom.new")}
                  </Button>
                ) : null}
              </div>
              {problem ? (
                <p role="alert" className="text-sm text-destructive">
                  {problem}
                </p>
              ) : null}
              {catalog.data.custom.length === 0 ? (
                <div className="rounded-xl border border-dashed p-6 text-center">
                  <p className="text-sm text-muted-foreground">{t("skills.custom.empty")}</p>
                </div>
              ) : (
                <ul className="divide-y overflow-hidden rounded-xl border">
                  {catalog.data.custom.map((skill) => renderRow(skill, true))}
                </ul>
              )}
            </section>

            {catalog.data.accessible.length > 0 ? (
              <section className="space-y-3">
                <h2 className="text-sm font-medium tracking-wider text-muted-foreground uppercase">
                  {t("skills.shared.title")}
                </h2>
                <ul className="divide-y overflow-hidden rounded-xl border">
                  {catalog.data.accessible.map((skill) => renderRow(skill, false))}
                </ul>
              </section>
            ) : null}

            <section className="space-y-3">
              <h2 className="text-sm font-medium tracking-wider text-muted-foreground uppercase">
                {t("skills.builtin.title")}
              </h2>
              <ul className="divide-y overflow-hidden rounded-xl border">
                {catalog.data.builtin.map((skill) => (
                  <li key={skill.name} className="px-4 py-3">
                    <p className="text-sm font-medium">{skill.displayName}</p>
                    <p className="text-xs text-muted-foreground">{skill.description}</p>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
