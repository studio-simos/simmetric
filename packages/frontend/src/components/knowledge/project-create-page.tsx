// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { FormPage } from "@/components/layout/form-page";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import {
  breadcrumbLink,
  breadcrumbTargets,
  useBreadcrumbReachability,
} from "@/lib/breadcrumbs";
import { useMe } from "@/queries/use-auth";
import { useCreateProject } from "@/queries/use-projects";

/** Create a project. A page, so the form has its own URL and can be linked. */
export function ProjectCreatePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useMe();
  const reach = useBreadcrumbReachability();
  const createProject = useCreateProject();
  const canCreate = (me.data?.permissions ?? []).includes("project:create");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);

  const items = [
    breadcrumbLink(breadcrumbTargets.wiki, t, reach),
    breadcrumbLink(breadcrumbTargets.workspaces, t, reach),
    { label: t("knowledge.workspaces.createProject.title") },
  ];

  const cancel = (
    <Button type="button" variant="outline" onClick={() => void navigate({ to: "/workspaces" })}>
      {t("common.cancel")}
    </Button>
  );

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setError(null);
    try {
      const trimmedDescription = description.trim();
      await createProject.mutateAsync({
        name: trimmed,
        ...(trimmedDescription ? { description: trimmedDescription } : {}),
      });
      toast.success(t("knowledge.workspaces.createProject.success"));
      await navigate({ to: "/workspaces" });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("common.error"));
    }
  };

  if (!me.isLoading && !canCreate) {
    return (
      <FormPage items={items} title={t("knowledge.workspaces.createProject.title")} footer={cancel}>
        <p className="text-sm text-muted-foreground">{t("common.forbidden")}</p>
      </FormPage>
    );
  }

  return (
    <FormPage
      items={items}
      title={t("knowledge.workspaces.createProject.title")}
      description={t("knowledge.workspaces.createProject.intro")}
      footer={
        <>
          {cancel}
          <Button
            type="button"
            onClick={() => void submit()}
            disabled={!name.trim() || createProject.isPending}
          >
            {createProject.isPending
              ? t("common.loading")
              : t("knowledge.workspaces.createProject.submit")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="project-name">{t("knowledge.workspaces.createProject.name")}</Label>
          <Input
            id="project-name"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="project-description">
            {t("knowledge.workspaces.createProject.description")}
          </Label>
          <textarea
            id="project-description"
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            className="w-full rounded-xl border bg-transparent px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus:border-ring/60"
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </FormPage>
  );
}
