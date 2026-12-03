// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { BookOpen, FlaskConical } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs } from "@/components/layout/page-breadcrumbs";
import { Skeleton } from "@/components/ui/skeleton";
import { useArchives } from "@/queries/use-archives";
import { useSynthesisPendingCount } from "@/queries/use-synthesis";
import { ArchiveCard } from "./archive-card";

const RECENT_LIMIT = 6;

/** Hub of the knowledge area: the entry point to the archives (the wiki). */
export function KnowledgeBasePage() {
  const { t } = useTranslation();
  const archivesQuery = useArchives();
  const pendingQuery = useSynthesisPendingCount();
  const archives = archivesQuery.data ?? [];
  const recent = archives.slice(0, RECENT_LIMIT);

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={[{ label: t("knowledge.wiki.title") }]} />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-5xl space-y-6 px-4 pb-12">
        <p className="text-sm text-muted-foreground">{t("knowledge.wiki.subtitle")}</p>

        <Link
          to="/archives"
          data-testid="archives-hub"
          className="flex items-center gap-4 rounded-xl border bg-card p-5 transition-colors hover:border-primary/50 hover:bg-accent"
        >
          <BookOpen className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{t("knowledge.wiki.archives")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("knowledge.wiki.archivesDesc")}
            </span>
            {archivesQuery.isSuccess ? (
              <span className="mt-1 block text-xs text-muted-foreground">
                {t("knowledge.wiki.archiveCount", { count: archives.length })}
              </span>
            ) : null}
          </span>
        </Link>

        <Link
          to="/synthesis"
          data-testid="synthesis-hub"
          className="flex items-center gap-4 rounded-xl border bg-card p-5 transition-colors hover:border-primary/50 hover:bg-accent"
        >
          <FlaskConical className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{t("knowledge.synthesis.title")}</span>
            <span className="block text-xs text-muted-foreground">
              {t("knowledge.synthesis.description")}
            </span>
            {pendingQuery.isSuccess ? (
              <span className="mt-1 block text-xs text-muted-foreground">
                {t("knowledge.synthesis.pendingCount", { count: pendingQuery.data.count })}
              </span>
            ) : null}
          </span>
        </Link>

        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium uppercase tracking-wider text-muted-foreground">
              {t("knowledge.wiki.recent")}
            </h2>
            <Link to="/archives" className="text-xs text-primary hover:underline">
              {t("knowledge.wiki.viewAll")}
            </Link>
          </div>

          {archivesQuery.isLoading ? (
            <div
              role="status"
              aria-label={t("common.loading")}
              className="grid gap-4 sm:grid-cols-2"
            >
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : archivesQuery.isError ? (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <p className="text-sm text-muted-foreground">{t("knowledge.wiki.loadError")}</p>
              <Button type="button" onClick={() => void archivesQuery.refetch()}>
                {t("common.retry")}
              </Button>
            </div>
          ) : recent.length === 0 ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center">
              <p className="text-sm text-muted-foreground">{t("knowledge.wiki.empty")}</p>
              <Link to="/archives" className="text-sm text-primary hover:underline">
                {t("knowledge.wiki.emptyCta")}
              </Link>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {recent.map((archive) => (
                <ArchiveCard key={archive.id} archive={archive} />
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
