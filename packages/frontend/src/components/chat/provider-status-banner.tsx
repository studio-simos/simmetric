// Simmetric Chat — Copyright (C) 2026 Simone Foschi (Simmetric Chat)
// SPDX-License-Identifier: AGPL-3.0-or-later
// This file is part of the Simmetric Chat community build.
// See LICENSE and NOTICE at the repository root for full terms.

import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

/**
 * D-04: until a usable LLM model exists, point at the provider settings. The
 * caller owns the query state; this component only renders the call to action,
 * so it stays testable and never duplicates `useAvailableModels`.
 */
export function ProviderStatusBanner({ show }: { show: boolean }) {
  const { t } = useTranslation();
  if (!show) return null;
  return (
    <div className="mx-auto w-full max-w-3xl px-4">
      <div
        role="status"
        className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border bg-surface px-3 py-2 text-xs text-muted-foreground"
      >
        <span className="font-medium">{t("chat.providerBanner.title")}</span>
        <span>{t("chat.providerBanner.body")}</span>
        <Link
          to="/settings/$section"
          params={{ section: "provider" }}
          search={{}}
          className="font-medium text-brand underline underline-offset-2"
        >
          {t("chat.providerBanner.cta")}
        </Link>
      </div>
    </div>
  );
}
