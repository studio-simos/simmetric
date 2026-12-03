// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

/**
 * Phase 241 (PLG-06) — the one 404 surface, in two wrappers.
 *
 * The markup was extracted verbatim from `routes/__root.tsx` so the catch-all
 * (`routes/$.tsx`) can render the SAME page inside the content area when no
 * manifest route matched. `fullPage` keeps the root `notFoundComponent`
 * byte-identical; the in-shell variant drops `min-h-screen`/`bg-background`
 * because the shell already paints them (UI-SPEC §3).
 */

import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

export function NotFound({ fullPage = true }: { fullPage?: boolean }): ReactNode {
  const { t } = useTranslation();
  const wrapper = fullPage
    ? "flex min-h-screen w-full items-center justify-center bg-background px-4"
    : "flex min-h-[60vh] w-full items-center justify-center px-4";

  return (
    <div className={wrapper}>
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">{t("common.notFound.title")}</h2>
        <p className="mt-2 text-sm text-muted-foreground">{t("common.notFound.description")}</p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-full bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            {t("common.notFound.action")}
          </Link>
        </div>
      </div>
    </div>
  );
}
