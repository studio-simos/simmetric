// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { Archive } from "@/lib/archive-types";

/** One archive card. `menu` renders the owner actions in the top-right corner. */
export function ArchiveCard({ archive, menu }: { archive: Archive; menu?: ReactNode }) {
  const { t } = useTranslation();

  return (
    <Card data-testid="archive-recent" className="relative transition-colors hover:bg-secondary/50">
      {menu ? <div className="absolute right-2 top-2 z-10">{menu}</div> : null}
      <Link
        to="/archives/$archiveId"
        params={{ archiveId: archive.id }}
        className="block h-full rounded-xl"
      >
        <CardHeader>
          <CardTitle className="text-base">{archive.name}</CardTitle>
          {archive.description ? (
            <CardDescription className="line-clamp-2">{archive.description}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>
          <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <FileText className="h-4 w-4" aria-hidden="true" />
            {t("knowledge.wiki.pageCount", { count: archive.pageCount })}
          </p>
        </CardContent>
      </Link>
    </Card>
  );
}
