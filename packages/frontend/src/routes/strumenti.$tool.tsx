// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { createFileRoute, Link, notFound, redirect } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SidebarTrigger } from "@/components/ui/sidebar";
import { PageActions } from "@/components/layout/page-actions";
import { Button } from "@/components/ui/button";
import { appName } from "@/lib/app-name";
import { requestT } from "@/lib/request-i18n";
import { findTool } from "@/lib/tools";

export const Route = createFileRoute("/strumenti/$tool")({
  loader: ({ params }) => {
    const found = findTool(params.tool);
    if (!found) throw notFound();
    // A tool that already has its own surface sends the visitor there: a
    // stale card or an old bookmark must not land on a "coming soon" page
    // while the real area exists.
    if (found.item.externalHref) throw redirect({ href: found.item.externalHref });
    if (found.item.href) throw redirect({ to: found.item.href });
    return {
      slug: found.item.slug,
      labelKey: found.item.labelKey,
      descriptionKey: found.item.descriptionKey,
      sectionKey: found.sectionKey,
    };
  },
  head: ({ loaderData }) => {
    const app = appName();
    const title = loaderData
      ? requestT("tools.itemTitle", { label: requestT(loaderData.labelKey), app })
      : requestT("tools.unavailable.title", { app });
    const description = loaderData
      ? requestT(loaderData.descriptionKey, { app })
      : requestT("tools.unavailable.description");
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary" },
      ],
    };
  },
  component: ToolPage,
});

function ToolPage() {
  const { t } = useTranslation();
  const { slug, labelKey, descriptionKey, sectionKey } = Route.useLoaderData();
  const found = findTool(slug);
  if (!found) return null;
  const Icon = found.item.icon;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 items-center gap-2 px-3">
        <SidebarTrigger />
        <Button asChild variant="ghost" size="sm" className="gap-1">
          <Link to="/strumenti">
            <ArrowLeft className="h-4 w-4" /> {t("strumenti.breadcrumb.root")}
          </Link>
        </Button>
        <PageActions />
      </header>
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center px-4 pb-24 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-secondary">
          <Icon className="h-6 w-6" />
        </div>
        <p className="mt-4 text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t(sectionKey)}
        </p>
        <h1 className="mt-1 text-2xl font-semibold">{t(labelKey)}</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {t(descriptionKey, { app: appName() })}
        </p>
        <p className="mt-6 rounded-xl border border-border px-4 py-3 text-sm text-muted-foreground">
          {t("tools.comingSoon")}
        </p>
      </main>
    </div>
  );
}
