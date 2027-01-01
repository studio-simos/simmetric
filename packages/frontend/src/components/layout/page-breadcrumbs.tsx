// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import type { ComponentProps, ReactNode } from "react";
import { Fragment } from "react";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { breadcrumbLink, breadcrumbTargets } from "@/lib/breadcrumbs";

/**
 * `params` is typed by hand: inside a union of `to` paths TanStack cannot
 * resolve the per-route param shape, and the breadcrumb stores the target and
 * its params separately.
 */
type LinkTarget = Pick<ComponentProps<typeof Link>, "to"> & {
  params?: Record<string, string>;
};

export interface BreadcrumbItem extends LinkTarget {
  label: string;
}

/**
 * The trail from Strumenti down to the current page. The root crumb is
 * implicit: it is always the way back to the tools menu, shown as a link when
 * the trail continues and as the page heading when the page *is* Strumenti.
 *
 * Intermediate segments are links only when they carry a target — a detail
 * page with no list route to return to renders the label as plain text — and
 * the last segment is always the current page.
 */
export function PageBreadcrumbs({ items }: { items: BreadcrumbItem[] }): ReactNode {
  const { t } = useTranslation();
  const trail: BreadcrumbItem[] = [
    breadcrumbLink(breadcrumbTargets.root, t, {}),
    ...items,
  ];

  return (
    <nav aria-label={t("common.breadcrumb")} className="flex min-w-0 items-center gap-1.5 text-sm">
      {trail.map((item, index) => {
        const current = index === trail.length - 1;
        return (
          <Fragment key={index}>
            {index > 0 ? (
              <span aria-hidden="true" className="shrink-0 text-muted-foreground">
                /
              </span>
            ) : null}
            {current ? (
              <h1 aria-current="page" className="min-w-0 truncate font-semibold">
                {item.label}
              </h1>
            ) : item.to ? (
              <Link
                to={item.to}
                {...(item.params === undefined ? {} : { params: item.params })}
                className="min-w-0 truncate rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {item.label}
              </Link>
            ) : (
              <span className="min-w-0 truncate text-muted-foreground">{item.label}</span>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}
