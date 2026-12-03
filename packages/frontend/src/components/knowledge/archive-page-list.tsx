// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { FileText } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { ArchivePage } from "@/lib/archive-types";

function formatDate(value: string): string {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) return "";
  return new Date(timestamp).toLocaleDateString("it-IT");
}

export function ArchivePageList({ archiveId, pages }: { archiveId: string; pages: ArchivePage[] }) {
  const { t } = useTranslation();

  return (
    <ul className="divide-y overflow-hidden rounded-xl border">
      {pages.map((page) => (
        <li key={page.id}>
          <Link
            to="/archives/$archiveId/pages/$slug"
            params={{ archiveId, slug: page.slug }}
            className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-accent"
          >
            <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{page.title}</span>
              <span className="block text-xs text-muted-foreground">
                {t(`knowledge.wiki.category.${page.category}`)}
                {formatDate(page.updatedAt) ? ` · ${formatDate(page.updatedAt)}` : ""}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
