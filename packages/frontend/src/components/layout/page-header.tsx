// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ReactNode } from "react";

import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

const BASE_CLASS =
  "flex h-14 shrink-0 items-center gap-2 border-b bg-background/95 px-3 backdrop-blur";

/**
 * The single header of the authenticated pages (D-03). Presentational and
 * hook-free: the caller supplies the breadcrumb/back-link content and the
 * right-hand actions cluster.
 *
 * `sticky` (default) renders `sticky top-0 z-[5]` so the bar anchors to the
 * `SidebarInset` scrollport, below the fixed sidebar (`z-10`) and Radix
 * portals. Pages that own an internal scroll (chat, settings) pass
 * `sticky={false}` and keep the same visual row as a flex sibling.
 *
 * It never renders a heading: `PageBreadcrumbs` owns the page `<h1>`.
 */
export function PageHeader({
  sticky = true,
  children,
  actions,
  triggerClassName,
}: {
  sticky?: boolean;
  children: ReactNode;
  actions?: ReactNode;
  triggerClassName?: string;
}): ReactNode {
  return (
    <header className={cn(BASE_CLASS, sticky && "sticky top-0 z-[5]")}>
      <SidebarTrigger
        {...(triggerClassName !== undefined ? { className: triggerClassName } : {})}
      />
      {children}
      {actions !== undefined ? (
        <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
      ) : null}
    </header>
  );
}
