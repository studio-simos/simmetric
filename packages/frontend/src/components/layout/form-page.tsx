// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";

import { PageActions } from "@/components/layout/page-actions";
import { PageBreadcrumbs, type BreadcrumbItem } from "@/components/layout/page-breadcrumbs";
import { SidebarTrigger } from "@/components/ui/sidebar";

/**
 * The layout every create/edit form page shares: the same header as the list
 * pages, a centred reading column and a sticky footer for the submit actions.
 *
 * It owns no form state and no submit logic — only where the pieces sit — so
 * the page keeps every validation and API call it already had.
 */
export function FormPage(props: {
  items: BreadcrumbItem[];
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 px-3">
        <SidebarTrigger />
        <PageBreadcrumbs items={props.items} />
        <PageActions />
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 pb-12">
        {/* The breadcrumb already carries the page's <h1>; the title in the
            column is the fuller form name, so it must not compete with it. */}
        <div className="space-y-1">
          <p className="text-xl font-semibold">{props.title}</p>
          {props.description ? (
            <p className="text-sm text-muted-foreground">{props.description}</p>
          ) : null}
        </div>

        {props.children}
      </main>

      {props.footer != null ? (
        <footer className="sticky bottom-0 border-t bg-background py-3">
          <div className="mx-auto flex w-full max-w-3xl items-center justify-end gap-2 px-4">
            {props.footer}
          </div>
        </footer>
      ) : null}
    </div>
  );
}
