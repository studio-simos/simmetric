// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

/**
 * D-16: on a fresh instance there is no workspace, so `send()` returns in
 * silence. This non-blocking banner explains the state and points at creation;
 * the caller owns the query gate, so loading and error states never show it.
 */
export function NoWorkspaceBanner({ show }: { show: boolean }) {
  const { t } = useTranslation();
  if (!show) return null;
  return (
    <div className="mx-auto w-full max-w-3xl px-4">
      <div
        role="status"
        className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border bg-surface px-3 py-2 text-xs text-muted-foreground"
      >
        <span className="font-medium">{t("chat.noWorkspaceBanner.title")}</span>
        <span>{t("chat.noWorkspaceBanner.body")}</span>
        <Link
          to="/workspaces/new"
          search={{}}
          className="font-medium text-brand underline underline-offset-2"
        >
          {t("chat.noWorkspaceBanner.cta")}
        </Link>
      </div>
    </div>
  );
}
